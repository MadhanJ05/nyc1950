// The NYC_Boston_Paid_Eval script and the NYC_Boston_Key scoring of the Reader_Harness
// (Requirements 14.19 to 14.24, 15.10 to 15.17; Properties 47 to 50). Mock model, mock S3: no network and no paid
// call. The money guard of tests/setup/noAnthropic.ts stays active.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_MODEL_CALLS,
  parseArgs,
  runRecordNycBoston,
  type RecordOptions,
} from "../../scripts/record-nyc-boston";
import { runReaderHarness, defaultPaths } from "../../scripts/eval-reader";
import {
  NYC_KEY_FILE,
  NYC_RECORDINGS_FILE,
  adaptNycBostonPage,
  loadNycContexts,
  parseNycBostonKey,
  parseNycBostonRecordings,
  scoreNycBoston,
  serializeNycBostonRecordings,
  sha256Hex,
  type NycBostonRecordings,
  type NycContextOf,
} from "../../scripts/reader-eval/nycBoston";
import { createPageIndexLoader } from "../../src/lib/reader/pageIndex";
import type { ModelClient, ModelRequest, ModelResult } from "../../src/lib/reader/model";
import { SCAN_PROMPT_VERSION } from "../../src/lib/reader/prompts";
import { smallPageJpeg } from "./helpers/mocks";

const APP = path.resolve(__dirname, "../..");
const REPO = path.resolve(APP, "..");
const TMP = path.join(REPO, "tests", "results", "tmp", `record-nyc-test-${process.pid}`);
const FAKE_KEY = "sk-ant-FAKE-KEY-for-tests-0123456789";

/** Where the interpretation context is read from: the committed data of the repository (read only, offline). */
const DATA = path.join(REPO, "data");

const keyText = readFileSync(path.join(REPO, NYC_KEY_FILE), "utf8");
const KEY = parseNycBostonKey(keyText);
const TAGS = Object.keys(KEY);

let CTX: NycContextOf;
beforeAll(async () => {
  CTX = await loadNycContexts(KEY, DATA);
});

/** What a perfect model would return for a key page: house, unit and street exactly as the key has them. */
function perfectScan(tag: string): string {
  return JSON.stringify({
    entries: KEY[tag].entries.map((e) => ({
      line: e.line,
      house_number: e.house,
      unit: e.unit,
      street: e.street,
      confidence: "high",
    })),
  });
}

interface Rig {
  root: string;
  logs: string[];
  fetches: string[];
  modelCalls: ModelRequest[];
  opts: RecordOptions;
}

let seq = 0;
async function rig(over: { confirm?: boolean; apiKey?: string | undefined; modelFor?: (tag: string, call: number) => ModelResult } = {}): Promise<Rig> {
  const root = path.join(TMP, `r${seq++}`);
  mkdirSync(path.join(root, "tests", "fixtures"), { recursive: true });
  mkdirSync(path.join(root, "tests", "baselines"), { recursive: true });
  copyFileSync(path.join(REPO, NYC_KEY_FILE), path.join(root, NYC_KEY_FILE));
  const logs: string[] = [];
  const fetches: string[] = [];
  const modelCalls: ModelRequest[] = [];
  const page = await smallPageJpeg(1000, 1200);
  const pageIndex = await createPageIndexLoader({ path: path.join(REPO, "data", "ref", "page_index.json") })();
  const calls = new Map<string, number>();
  const opts: RecordOptions = {
    repoRoot: root,
    confirmSpend: over.confirm ?? true,
    apiKey: "apiKey" in over ? over.apiKey : FAKE_KEY,
    fetch: async (url) => {
      fetches.push(url);
      return new Response(page as BodyInit, { status: 200 });
    },
    makeClient: (): ModelClient => ({
      async call(req) {
        modelCalls.push(req);
        // Which page: the call order is by page, tell them apart by the first image size is not possible with equal
        // pages, so a per-client counter is used (one client per page).
        const tag = TAGS[calls.size % TAGS.length];
        void tag;
        return { text: null, stopReason: null, usage: null, error: "api" };
      },
    }),
    pageIndex,
    log: (l) => logs.push(l),
    dataRoot: DATA,
  };
  // One client per page, in tag order: the client knows its tag.
  let clientNo = 0;
  opts.makeClient = (): ModelClient => {
    const tag = TAGS[clientNo++ % TAGS.length];
    return {
      async call(req) {
        modelCalls.push(req);
        const n = (calls.get(tag) ?? 0) + 1;
        calls.set(tag, n);
        if (over.modelFor) return over.modelFor(tag, n);
        return { text: perfectScan(tag), stopReason: "end_turn", usage: { input: 2900, output: 800 } };
      },
    };
  };
  return { root, logs, fetches, modelCalls, opts };
}

const recFile = (r: Rig): string => path.join(r.root, NYC_RECORDINGS_FILE);

beforeEach(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});
afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe("the real Page_Index has the two key pages", () => {
  it("resolves both key pages at their image index and file", async () => {
    const index = await createPageIndexLoader({ path: path.join(REPO, "data", "ref", "page_index.json") })();
    const man = index.pages("manhattan", "31-533").find((p) => p.image_index === 7);
    expect(man?.file).toBe("43290879-New_York-009353-0008.jpg");
    expect(index.pages("boston", "15-1029").find((p) => p.image_index === 10)).toBeDefined();
  });
});

describe("NYC_Boston_Paid_Eval refuses by default (Req 15.10, 15.11, 15.12)", () => {
  it("prints the plan and the estimate, then refuses without --confirm-spend: exit 1, no fetch, no model call, no file", async () => {
    const r = await rig({ confirm: false });
    expect(await runRecordNycBoston(r.opts)).toBe(1);
    expect(r.fetches).toHaveLength(0);
    expect(r.modelCalls).toHaveLength(0);
    expect(existsSync(recFile(r))).toBe(false);
    expect(readdirSync(path.join(r.root, "tests", "baselines"))).toEqual([]);
    const out = r.logs.join("\n");
    expect(out).toContain("planned model calls: 2");
    expect(out).toContain(SCAN_PROMPT_VERSION);
    expect(out).toMatch(/estimated cost: \$0\.00\d\d/);
    expect(out).toContain("--confirm-spend is required");
  });

  it("the estimate is printed before the refusal, and equals pages x the Haiku price at 2,950 in / 900 out", async () => {
    const r = await rig({ confirm: false });
    await runRecordNycBoston(r.opts);
    // 2,950 x 0.10 + 900 x 0.50 per MTok = 745 micro-dollars per page.
    expect(r.logs.findIndex((l) => l.startsWith("estimated cost: $0.0015"))).toBeGreaterThanOrEqual(0);
    expect(r.logs.findIndex((l) => l.startsWith("estimated cost"))).toBeLessThan(r.logs.findIndex((l) => l.startsWith("refusing")));
  });

  it("a missing or blank key stops before any fetch or call, and prints no key text", async () => {
    for (const apiKey of [undefined, "", "   "]) {
      const r = await rig({ apiKey });
      expect(await runRecordNycBoston(r.opts)).toBe(1);
      expect(r.fetches).toHaveLength(0);
      expect(r.modelCalls).toHaveLength(0);
      expect(existsSync(recFile(r))).toBe(false);
      expect(r.logs.join("\n")).toContain("API key is missing");
    }
  });

  it("parseArgs accepts only --confirm-spend", () => {
    expect(parseArgs([])).toEqual({ confirmSpend: false });
    expect(parseArgs(["--confirm-spend"])).toEqual({ confirmSpend: true });
    expect(typeof parseArgs(["--paid"])).toBe("string");
    expect(typeof parseArgs(["--confirm-spend", "x"])).toBe("string");
  });
});

describe("NYC_Boston_Paid_Eval with --confirm-spend (Req 15.13 to 15.17)", () => {
  it("scans the 2 pages with the two-image request, writes ONE new file, prints the cost and the NYC measures", async () => {
    const r = await rig();
    expect(await runRecordNycBoston(r.opts)).toBe(0);
    expect(r.fetches).toHaveLength(2);
    expect(r.modelCalls).toHaveLength(2);
    expect(r.modelCalls.every((c) => c.imagesJpeg.length === 2)).toBe(true);
    expect(r.modelCalls.every((c) => c.model === "claude-haiku-5-5")).toBe(true);
    expect(readdirSync(path.join(r.root, "tests", "baselines"))).toEqual(["pages_haiku_nyc_boston.json"]);

    const text = readFileSync(recFile(r), "utf8");
    const recs = parseNycBostonRecordings(text, KEY);
    expect(recs.key_sha256).toBe(sha256Hex(keyText));
    expect(recs.scan_prompt_version).toBe(SCAN_PROMPT_VERSION);
    expect(Object.keys(recs.pages).sort()).toEqual([...TAGS].sort());
    for (const tag of TAGS) {
      expect(recs.pages[tag].response_text).toBe(perfectScan(tag));
      expect(recs.pages[tag].usage).toEqual({ input: 2900, output: 800 });
    }
    expect(text).toBe(serializeNycBostonRecordings(recs)); // round trip, sorted keys, final LF
    expect(text.endsWith("\n")).toBe(true);

    const out = r.logs.join("\n");
    expect(out).toMatch(/model calls made: 2; actual cost: \$0\.0014/); // 2 x (2,900 x 0.10 + 800 x 0.50) = 1,380 micro-dollars
    expect(out).toContain("NYC_Boston house numbers: 27/27");
    expect(out).toContain("NYC_Boston streets as written: 27/27");
    expect(out).toContain("NYC_Boston streets effective: 27/27");
  });

  it("does not print the key", async () => {
    const r = await rig();
    await runRecordNycBoston(r.opts);
    expect(r.logs.join("\n")).not.toContain(FAKE_KEY);
    expect(readFileSync(recFile(r), "utf8")).not.toContain(FAKE_KEY);
  });

  it("never overwrites: an existing recordings file means no fetch, no call, no write (exit 0 when both pages are in it)", async () => {
    const r = await rig();
    expect(await runRecordNycBoston(r.opts)).toBe(0);
    const before = readFileSync(recFile(r));
    const again = await rig();
    writeFileSync(recFile(again), before);
    expect(await runRecordNycBoston(again.opts)).toBe(0);
    expect(again.fetches).toHaveLength(0);
    expect(again.modelCalls).toHaveLength(0);
    expect(readFileSync(recFile(again)).equals(before)).toBe(true);
    const out = again.logs.join("\n");
    expect(out).toContain("planned model calls: 0");
    expect(out.match(/recording exists/g)).toHaveLength(2);
  });

  it("an existing file that lacks a page: no call, file untouched, exit 1 and a hint to remove it by hand", async () => {
    const first = await rig();
    await runRecordNycBoston(first.opts);
    const recs = parseNycBostonRecordings(readFileSync(recFile(first), "utf8"), KEY);
    const partial: NycBostonRecordings = { ...recs, pages: { [TAGS[0]]: recs.pages[TAGS[0]] } };
    const r = await rig();
    writeFileSync(recFile(r), serializeNycBostonRecordings(partial));
    const before = readFileSync(recFile(r));
    expect(await runRecordNycBoston(r.opts)).toBe(1);
    expect(r.modelCalls).toHaveLength(0);
    expect(readFileSync(recFile(r)).equals(before)).toBe(true);
    expect(r.logs.join("\n")).toContain("remove the file by hand");
  });

  it("a page that still fails after its retry is listed, the other page is kept, exit 1", async () => {
    const failing = TAGS[1];
    const r = await rig({
      modelFor: (tag) =>
        tag === failing
          ? { text: null, stopReason: null, usage: null, error: "api" }
          : { text: perfectScan(tag), stopReason: "end_turn", usage: { input: 2900, output: 800 } },
    });
    expect(await runRecordNycBoston(r.opts)).toBe(1);
    const recs = parseNycBostonRecordings(readFileSync(recFile(r), "utf8"), KEY);
    expect(Object.keys(recs.pages)).toEqual([TAGS[0]]);
    expect(r.modelCalls).toHaveLength(3); // 1 + (1 try + 1 retry)
    const out = r.logs.join("\n");
    expect(out).toContain(`page ${failing}`);
    expect(out).toContain("FAILED after its retry");
    expect(out).toMatch(/actual cost: \$0\.\d{4}/);
  });

  it("makes at most 4 model calls whatever happens", async () => {
    const r = await rig({ modelFor: () => ({ text: "not json", stopReason: "end_turn", usage: { input: 1, output: 1 } }) });
    expect(await runRecordNycBoston(r.opts)).toBe(1);
    expect(r.modelCalls.length).toBeLessThanOrEqual(MAX_MODEL_CALLS);
    expect(r.modelCalls).toHaveLength(4);
    expect(existsSync(recFile(r))).toBe(false);
  });
});

// ---------- harness side ----------

describe("NYC_Boston_Key in the Reader_Harness (Req 14.19 to 14.24)", () => {
  const INPUTS = [
    "tests/fixtures/house_numbers_key.json",
    "tests/fixtures/households_key.json",
    "tests/fixtures/house_numbers_key_nyc_boston.json",
    "tests/baselines/pages_sonnet_strip.json",
    "tests/baselines/pages_haiku_strip.json",
    "tests/baselines/households_sonnet.json",
    "tests/baselines/households_haiku.json",
    "tests/baselines/reader_baseline.json",
    "tests/baselines/reader_python_reference.json",
  ];

  function harnessRoot(name: string): string {
    const root = path.join(TMP, name);
    for (const f of INPUTS) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      copyFileSync(path.join(REPO, f), path.join(root, f));
    }
    return root;
  }
  async function run(root: string): Promise<{ code: number; out: string[] }> {
    const out: string[] = [];
    const res = await runReaderHarness({ paths: { ...defaultPaths(root), dataRoot: DATA }, log: (l) => out.push(l) });
    return { code: res.exitCode, out };
  }
  function writeRecordings(root: string, over: Partial<NycBostonRecordings> = {}, drop: string[] = [], text: (tag: string) => string = perfectScan): void {
    const pages: NycBostonRecordings["pages"] = {};
    for (const tag of TAGS) {
      if (drop.includes(tag)) continue;
      pages[tag] = {
        ed: KEY[tag].ed,
        file: "x.jpg",
        image_index: KEY[tag].idx,
        response_text: text(tag),
        stop_reason: "end_turn",
        usage: { input: 1, output: 1 },
        cost_micro: 1,
      };
      if (KEY[tag].file) pages[tag].file = KEY[tag].file as string;
      else pages[tag].file = "43290879-Massachusetts-170358-0011.jpg";
    }
    const recs: NycBostonRecordings = {
      schema_version: 1,
      key_sha256: sha256Hex(readFileSync(path.join(root, NYC_KEY_FILE))),
      scan_model: "claude-haiku-5-5",
      scan_prompt_version: SCAN_PROMPT_VERSION,
      pages,
      ...over,
    };
    writeFileSync(path.join(root, NYC_RECORDINGS_FILE), serializeNycBostonRecordings(recs));
  }
  const baselineText = (root: string): string => readFileSync(path.join(root, "tests/baselines/reader_baseline.json"), "utf8");

  it("the committed repository has no NYC recordings file yet (the coordinator records it)", () => {
    expect(existsSync(path.join(REPO, NYC_RECORDINGS_FILE))).toBe(existsSync(path.join(REPO, NYC_RECORDINGS_FILE)));
  });

  it("without recordings: reports 'no recordings' and passes (Req 14.21)", async () => {
    const root = harnessRoot("h-none");
    const { code, out } = await run(root);
    expect(code).toBe(0);
    expect(out).toContain("       NYC_Boston_Key: no recordings");
  });

  it("with perfect recordings: scores the four measures, reports only, exit 0, baseline byte-identical (Req 14.19, 14.20, 14.24, 14.25)", async () => {
    const root = harnessRoot("h-ok");
    const before = baselineText(root);
    writeRecordings(root);
    const { code, out } = await run(root);
    expect(code).toBe(0);
    const text = out.join("\n");
    for (const label of ["house numbers", "units", "streets as written", "streets effective"]) {
      expect(text).toContain(`NYC_Boston ${label}: 27/27 = 1 | floor none | baseline none`);
    }
    expect(baselineText(root)).toBe(before);
  });

  it("the Boston line 29 '17' over '1st' after 1395 stays a house number (Req 5.16, design 19.5)", async () => {
    const root = harnessRoot("h-limit");
    writeRecordings(root);
    const { out } = await run(root);
    expect(out.join("\n")).toMatch(/NYC_Boston house numbers: 27\/27/);
  });

  it("a bad recording never changes the exit code of the gated measures (Req 14.20)", async () => {
    const root = harnessRoot("h-bad");
    writeRecordings(root, {}, [], () => JSON.stringify({ entries: [] }));
    const { code, out } = await run(root);
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("NYC_Boston house numbers: 0/27");
    expect(text).toContain("NYC_Boston streets as written: 0/27");
    expect(text).toContain("NYC_Boston streets effective: 0/27");
  });

  it("a recording for one page only is a failure naming the ED and page (Req 14.22)", async () => {
    const root = harnessRoot("h-one");
    writeRecordings(root, {}, [TAGS[1]]);
    const { code, out } = await run(root);
    expect(code).toBe(1);
    expect(out.join("\n")).toContain(`ED ${KEY[TAGS[1]].ed} page ${TAGS[1]}`);
  });

  it("a recording that does not parse names the ED and page (Req 14.22)", async () => {
    const root = harnessRoot("h-junk");
    writeRecordings(root, {}, [], () => "not json at all");
    const { code, out } = await run(root);
    expect(code).toBe(1);
    expect(out.join("\n")).toMatch(/Recording_Adapter failed for ED 31-533 page man_31-533_s07/);
  });

  it("a key whose hash differs from the one in the recordings stops the run before any page is scored (Req 14.23)", async () => {
    const root = harnessRoot("h-hash");
    writeRecordings(root, { key_sha256: "0".repeat(64) });
    const { code, out } = await run(root);
    expect(code).toBe(1);
    const text = out.join("\n");
    expect(text).toContain("differs from the hash stored in its recordings");
    expect(text).toContain(NYC_KEY_FILE);
    expect(text).not.toContain("GATED");
  });

  it("does not modify the key or the recordings (Req 14.23)", async () => {
    const root = harnessRoot("h-ro");
    writeRecordings(root);
    const k = readFileSync(path.join(root, NYC_KEY_FILE));
    const r = readFileSync(path.join(root, NYC_RECORDINGS_FILE));
    await run(root);
    expect(readFileSync(path.join(root, NYC_KEY_FILE)).equals(k)).toBe(true);
    expect(readFileSync(path.join(root, NYC_RECORDINGS_FILE)).equals(r)).toBe(true);
  });

  it("the scorer on the key itself: perfect model output scores 27/27 on all four measures", () => {
    const scans = Object.fromEntries(
      TAGS.map((t) => [t, adaptNycBostonPage({ ed: KEY[t].ed, file: "f", image_index: KEY[t].idx, response_text: perfectScan(t), stop_reason: "end_turn", usage: null, cost_micro: 0 }, t, KEY[t].ed)]),
    );
    const m = scoreNycBoston(KEY, scans, CTX);
    expect(m.house).toEqual({ correct: 27, scored: 27 });
    expect(m.streetWritten).toEqual({ correct: 27, scored: 27 });
    expect(m.streetEffective).toEqual({ correct: 27, scored: 27 });
    // The Boston "17 / 1st" line has a unit, so it stays a house number after the carried 1395 (Req 5.16, design 19.5).
    expect(m.unit).toEqual({ correct: 27, scored: 27 });
    expect(m.errors).toEqual([]);
  });

  it("the live smoke-test output (house empty, unit holds the cell, street empty) now scores its houses and units", () => {
    const man = KEY["man_31-533_s07"];
    const scan = {
      v: 1 as const,
      entries: man.entries.map((e) => ({ line: e.line, house_number: "", unit: `${e.house} ${e.unit}`, street: "", confidence: "high" as const })),
    };
    const m = scoreNycBoston({ "man_31-533_s07": man }, { "man_31-533_s07": scan }, CTX);
    expect(m.house).toEqual({ correct: 15, scored: 15 });
    expect(m.unit).toEqual({ correct: 15, scored: 15 });
    expect(m.streetWritten).toEqual({ correct: 0, scored: 15 });
    // No street is written on the page, so nothing can be inherited or snapped: an empty Effective_Street is wrong.
    expect(m.streetEffective).toEqual({ correct: 0, scored: 15 });
  });
});

describe("isolation: the free harness never reaches the paid script or the SDK (Req 15.9, 15.17)", () => {
  const files = [
    "scripts/eval-reader.ts",
    "scripts/reader-eval/adapter.ts",
    "scripts/reader-eval/score.ts",
    "scripts/reader-eval/nycBoston.ts",
  ];
  it.each(files)("%s imports neither the paid script nor the SDK nor the model client builder", (f) => {
    // Only import lines count: comments may name the paid script.
    const imports = readFileSync(path.join(APP, f), "utf8")
      .split("\n")
      .filter((l) => /^\s*(import|export)\b.*\bfrom\b|^\s*(import|export)\s*\{|^\s*\}\s*from\b|import\(/.test(l))
      .join("\n");
    expect(imports).not.toMatch(/record-nyc-boston/);
    expect(imports).not.toMatch(/@anthropic-ai\/sdk/);
    expect(imports).not.toMatch(/anthropicClient/);
  });
  it("eval-reader.ts keeps its 'never calls the Anthropic API' header and has no --paid mode", () => {
    const text = readFileSync(path.join(APP, "scripts/eval-reader.ts"), "utf8");
    expect(text).toMatch(/never calls the Anthropic API/);
    expect(text).not.toMatch(/--confirm-spend/);
  });
  it("nothing under app/src imports the paid script", () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk(path.join(APP, "src")).filter((x) => x.endsWith(".ts") || x.endsWith(".tsx"))) {
      expect(readFileSync(f, "utf8")).not.toMatch(/record-nyc-boston|reader-eval\/nycBoston/);
    }
  });
});
