// The Paid_Eval script (page-reader task 18.1; requirements 15.1 to 15.8, 16.4).
//
// Every flag combination runs against a MOCK model client, a mock S3 fetch and a temporary repository root under
// tests/results/tmp/. No test builds the real Anthropic client, makes a network request or writes under
// tests/baselines/ or tests/results/paid_eval/ of the real repository. The money guard (tests/setup/noAnthropic.ts)
// stays active.
//
// The script module is loaded with a dynamic import inside beforeAll, never with a module-level import: a paid entry
// point must not be imported at module level by any test file (task 18.2).
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { costMicro } from "../../src/lib/reader/cost";
import { S3_PREFIX } from "../../src/lib/reader/images";
import type { ModelClient, ModelRequest, ModelResult } from "../../src/lib/reader/model";
import { READ_MODEL, READ_PROMPT_VERSION, SCAN_MODEL, SCAN_PROMPT_VERSION } from "../../src/lib/reader/prompts";
import { smallPageJpeg } from "./helpers/mocks";

// ---------- the module under test, loaded in beforeAll ----------

interface PaidArgs {
  confirmSpend: boolean;
  updateRecordings: boolean;
}
interface PaidDeps {
  repoRoot: string;
  env: Record<string, string | undefined>;
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  makeClient: (apiKey: string) => ModelClient;
  now: () => number;
  log: (line: string) => void;
  concurrency?: number;
}
interface PaidModule {
  runPaidEval: (args: PaidArgs, deps: PaidDeps) => Promise<number>;
  parseArgs: (argv: readonly string[]) => PaidArgs | string;
  buildPlan: (scanPages: number, readPages: number) => {
    plannedCalls: number;
    maxCalls: number;
    estimateMicro: number;
    maxSpendMicro: number;
    lines: string[];
  };
  PAID_EVAL_DIR: string;
  PAID_EVAL_TMP_DIR: string;
}
let paid: PaidModule;

const APP = path.resolve(__dirname, "../..");
const REPO = path.resolve(APP, "..");
const TMP = path.join(REPO, "tests", "results", "tmp", `paid-eval-test-${process.pid}`);
const FAKE_KEY = "sk-ant-FAKE-KEY-for-paid-eval-tests-0123456789";

const sha = (f: string): string => createHash("sha256").update(readFileSync(f)).digest("hex");
const HOUSE_KEY_REL = "tests/fixtures/house_numbers_key.json";
const HH_KEY_REL = "tests/fixtures/households_key.json";
const SCAN_REC = "pages_haiku_strip.json";
const READ_REC = "households_sonnet.json";

interface KeyEntry {
  line: number;
  street: string;
  house: string;
  unit: string;
}
const houseKey = JSON.parse(readFileSync(path.join(REPO, HOUSE_KEY_REL), "utf8")) as Record<string, { ed: string; idx: number; entries: KeyEntry[] }>;
const hhKey = JSON.parse(readFileSync(path.join(REPO, HH_KEY_REL), "utf8")) as Record<
  string,
  { line: number; surname: string; given: string; relationship: string; age: number | string; birthplace: string; occupation: string }[]
>;
const SCAN_TAGS = Object.keys(houseKey);
const READ_TAGS = Object.keys(hhKey);

/** Real repository files that no test may change. */
const GUARDED = [
  ...readdirSync(path.join(REPO, "tests", "baselines")).map((f) => path.join("tests", "baselines", f)),
  HOUSE_KEY_REL,
  HH_KEY_REL,
  path.join("tests", "fixtures", "house_numbers_key_nyc_boston.json"),
];
let guardedBefore: Record<string, string>;
let realPaidEvalExisted: boolean;

beforeAll(async () => {
  guardedBefore = Object.fromEntries(GUARDED.map((f) => [f, sha(path.join(REPO, f))]));
  realPaidEvalExisted = existsSync(path.join(REPO, "tests", "results", "paid_eval"));
  paid = (await import("../../scripts/paid-eval-reader")) as unknown as PaidModule;
});

afterAll(() => {
  // The real repository: baselines and keys byte-identical, and nothing was written to the real paid_eval directory.
  expect(Object.fromEntries(GUARDED.map((f) => [f, sha(path.join(REPO, f))]))).toEqual(guardedBefore);
  expect(existsSync(path.join(REPO, "tests", "results", "paid_eval"))).toBe(realPaidEvalExisted);
});

// ---------- a temporary repository ----------

const fileOf = (state: string, ed: string, i: number): string => `${state}-${ed}-${String(i).padStart(4, "0")}.jpg`;

/** Writes small NARA metadata files that list every ED of the key, with enough images for its largest index. */
function writeNara(root: string): void {
  for (const [state, prefix] of [["il", "il"], ["mi", "mi"]] as const) {
    const eds = new Map<string, number>();
    for (const [tag, k] of Object.entries(houseKey)) {
      if (tag.startsWith(prefix + "_")) eds.set(k.ed, Math.max(eds.get(k.ed) ?? 0, k.idx));
    }
    const enumeration = [...eds].map(([ed, max]) => ({
      ed,
      schedule_image: {
        folder: `1950census/fake-${state}`,
        files: Array.from({ length: max + 2 }, (_, i) => fileOf(state, ed, i)),
      },
    }));
    mkdirSync(path.join(root, "data", "nara"), { recursive: true });
    writeFileSync(path.join(root, "data", "nara", `${state}.json`), JSON.stringify({ "county/city": [{ name: "Fake", enumeration }] }));
  }
}

function makeRoot(name: string): string {
  const root = path.join(TMP, name);
  mkdirSync(path.join(root, "tests", "fixtures"), { recursive: true });
  mkdirSync(path.join(root, "tests", "baselines"), { recursive: true });
  for (const f of [HOUSE_KEY_REL, HH_KEY_REL]) copyFileSync(path.join(REPO, f), path.join(root, f));
  for (const f of [SCAN_REC, READ_REC]) copyFileSync(path.join(REPO, "tests", "baselines", f), path.join(root, "tests", "baselines", f));
  writeNara(root);
  return root;
}

/** Every file under `dir`, relative, sorted. */
function tree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  walk(dir);
  return out.sort();
}

// ---------- mock model ----------

const scanText = (tag: string): string =>
  JSON.stringify({
    entries: houseKey[tag].entries.map((e) => ({ line: e.line, house_number: e.house, unit: e.unit, street: e.street, confidence: "high" })),
  });
const readText = (tag: string): string =>
  JSON.stringify({
    persons: hhKey[tag].map((p) => ({
      line: p.line,
      surname: p.surname === "?" ? "Unreadable" : p.surname,
      given_name: p.given === "?" ? "Unreadable" : p.given,
      surname_from_ditto: false,
      relationship: p.relationship === "?" ? "head" : p.relationship,
      sex: "F",
      age_as_written: String(p.age),
      birthplace: p.birthplace === "?" ? "Illinois" : p.birthplace,
      occupation: p.occupation === "?" ? "" : p.occupation,
      industry: "",
      legibility: "clear",
    })),
  });

const SCAN_USAGE = { input: 2700, output: 900 };
const READ_USAGE = { input: 5500, output: 2000 };

interface Rig {
  root: string;
  logs: string[];
  fetches: string[];
  modelCalls: { req: ModelRequest; tag: string }[];
  clientBuilds: string[];
  deps: PaidDeps;
}

/**
 * `fail(tag, kind, n)` returns true when call number `n` (1-based) of that kind on that page should fail. The pages are
 * run one at a time (concurrency 1), so the page of a call is the page of the latest fetch.
 */
function rig(
  name: string,
  over: {
    env?: Record<string, string | undefined>;
    fail?: (tag: string, kind: "scan" | "read", n: number) => boolean;
    page?: Uint8Array;
    /** Answer every call with an empty but valid output (for runs with several pages in flight). */
    generic?: boolean;
    concurrency?: number;
  } = {},
): Rig {
  const root = makeRoot(name);
  const logs: string[] = [];
  const fetches: string[] = [];
  const modelCalls: Rig["modelCalls"] = [];
  const clientBuilds: string[] = [];
  const counts = new Map<string, number>();
  const page = over.page as Uint8Array;
  let current = "";
  const deps: PaidDeps = {
    repoRoot: root,
    env: "env" in over ? (over.env as Record<string, string | undefined>) : { ANTHROPIC_API_KEY: FAKE_KEY },
    fetch: async (url) => {
      fetches.push(url);
      const m = /fake-(il|mi)\/(?:[a-z]+)-(\d+-\d+)-(\d{4})\.jpg$/.exec(url);
      if (m === null) throw new Error(`unexpected URL ${url}`);
      current = `${m[1]}_${m[3].slice(2)}`;
      return new Response(page as BodyInit, { status: 200 });
    },
    makeClient: (key) => {
      clientBuilds.push(key);
      const client: ModelClient = {
        async call(req): Promise<ModelResult> {
          modelCalls.push({ req, tag: current });
          const kind = req.model === SCAN_MODEL && req.imagesJpeg.length === 2 ? "scan" : "read";
          const k = `${kind}:${current}`;
          const n = (counts.get(k) ?? 0) + 1;
          counts.set(k, n);
          if (over.fail?.(current, kind, n)) return { text: null, stopReason: null, usage: null, error: "api" };
          return {
            text: over.generic ? (kind === "scan" ? '{"entries":[]}' : '{"persons":[]}') : kind === "scan" ? scanText(current) : readText(current),
            stopReason: "end_turn",
            usage: kind === "scan" ? SCAN_USAGE : READ_USAGE,
          };
        },
      };
      return client;
    },
    now: () => 1_700_000_000_000,
    log: (l) => logs.push(l),
    concurrency: over.concurrency ?? 1,
  };
  return { root, logs, fetches, modelCalls, clientBuilds, deps };
}

let PAGE: Uint8Array;
beforeAll(async () => {
  PAGE = await smallPageJpeg(1000, 1200);
});
beforeEach(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});
afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

const text = (r: Rig): string => r.logs.join("\n");
const baselinesOf = (r: Rig): Record<string, string> => ({
  [SCAN_REC]: sha(path.join(r.root, "tests", "baselines", SCAN_REC)),
  [READ_REC]: sha(path.join(r.root, "tests", "baselines", READ_REC)),
});
const runDirOf = (r: Rig): string => {
  const base = path.join(r.root, "tests", "results", "paid_eval");
  const runs = readdirSync(base);
  expect(runs).toHaveLength(1);
  return path.join(base, runs[0]);
};

// ---------------------------------------------------------------------------------------------

describe("the module and the arguments", () => {
  it("has no flag besides --confirm-spend and --update-recordings (there is no --paid)", () => {
    expect(paid.parseArgs([])).toEqual({ confirmSpend: false, updateRecordings: false });
    expect(paid.parseArgs(["--confirm-spend"])).toEqual({ confirmSpend: true, updateRecordings: false });
    expect(paid.parseArgs(["--update-recordings"])).toEqual({ confirmSpend: false, updateRecordings: true });
    expect(paid.parseArgs(["--confirm-spend", "--update-recordings"])).toEqual({ confirmSpend: true, updateRecordings: true });
    expect(typeof paid.parseArgs(["--paid"])).toBe("string");
    expect(typeof paid.parseArgs(["--confirm-spend", "x"])).toBe("string");
  });

  it("builds the real client only in main(), never at module load", () => {
    const src = readFileSync(path.join(APP, "scripts", "paid-eval-reader.ts"), "utf8");
    const mainAt = src.indexOf("export async function main(");
    expect(mainAt).toBeGreaterThan(0);
    const calls = [...src.matchAll(/anthropicClient\(/g)].map((m) => m.index as number);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((i) => i > mainAt)).toBe(true);
  });

  it("is a separate script: eval-reader.ts has no paid flag, no client and no mention of this script", () => {
    const harness = readFileSync(path.join(APP, "scripts", "eval-reader.ts"), "utf8");
    expect(harness).toContain("never calls the Anthropic API");
    // (Its header says that no `--paid` mode exists; what matters is that it parses no such flag.)
    expect(harness).not.toMatch(/a === "--paid"|a === "--confirm-spend"|a === "--update-recordings"/);
    for (const needle of ["--confirm-spend", "anthropicClient", "@anthropic-ai/sdk", "paid-eval-reader", "ANTHROPIC_API_KEY"]) {
      expect(harness).not.toContain(needle);
    }
    const pkg = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["paid:eval-reader"]).toBe("tsx scripts/paid-eval-reader.ts");
    expect(pkg.scripts.test).not.toContain("paid");
    expect(pkg.scripts["eval:reader"]).not.toContain("paid");
  });
});

describe("the plan and the estimate (Req 15.1)", () => {
  it("is computed from the Price_Table: 29 scan + 3 read calls, at most twice that, the estimate and the spend stop", () => {
    const plan = paid.buildPlan(29, 3);
    const scan = costMicro(SCAN_MODEL, 2950, 1350);
    const read = costMicro(READ_MODEL, 5600, 2050);
    expect(plan.plannedCalls).toBe(32);
    expect(plan.maxCalls).toBe(64);
    expect(plan.estimateMicro).toBe(29 * scan + 3 * read);
    expect(plan.maxSpendMicro).toBe(2 * plan.estimateMicro);
    const out = plan.lines.join("\n");
    expect(out).toContain(`Prompt_Version ${SCAN_PROMPT_VERSION}`);
    expect(out).toContain(`Prompt_Version ${READ_PROMPT_VERSION}`);
    expect(out).toContain("planned model calls: 32");
  });
});

describe("without --confirm-spend (Req 15.1, 15.2, 15.8)", () => {
  it("prints the plan and the estimate, then exits 0 with no client, no fetch and no file", async () => {
    const r = rig("plain", { page: PAGE });
    const before = tree(r.root);
    const beforeBaselines = baselinesOf(r);
    expect(await paid.runPaidEval({ confirmSpend: false, updateRecordings: false }, r.deps)).toBe(0);
    expect(r.clientBuilds).toHaveLength(0);
    expect(r.modelCalls).toHaveLength(0);
    expect(r.fetches).toHaveLength(0);
    expect(tree(r.root)).toEqual(before);
    expect(baselinesOf(r)).toEqual(beforeBaselines);
    const out = text(r);
    expect(out).toContain("planned model calls: 32 (29 scan + 3 read; at most 64 with one retry per page)");
    expect(out).toContain(`${SCAN_MODEL}, Prompt_Version ${SCAN_PROMPT_VERSION}`);
    expect(out).toContain(`${READ_MODEL}, Prompt_Version ${READ_PROMPT_VERSION}`);
    const plan = paid.buildPlan(29, 3);
    expect(out).toContain(`estimated cost: $${(plan.estimateMicro / 1e6).toFixed(4)}`);
    expect(out).toContain("--confirm-spend");
    // The plan comes first.
    expect(r.logs.findIndex((l) => l.startsWith("planned model calls"))).toBeLessThan(r.logs.findIndex((l) => l.startsWith("not confirmed")));
    expect(out).not.toContain(FAKE_KEY);
  });

  it("--update-recordings alone exits 1 and says --confirm-spend is required, with nothing done", async () => {
    const r = rig("update-only", { page: PAGE });
    const before = tree(r.root);
    const beforeBaselines = baselinesOf(r);
    expect(await paid.runPaidEval({ confirmSpend: false, updateRecordings: true }, r.deps)).toBe(1);
    expect(r.clientBuilds).toHaveLength(0);
    expect(r.modelCalls).toHaveLength(0);
    expect(r.fetches).toHaveLength(0);
    expect(tree(r.root)).toEqual(before);
    expect(baselinesOf(r)).toEqual(beforeBaselines);
    expect(text(r)).toContain("--update-recordings needs --confirm-spend");
  });
});

describe("a missing key (Req 15.3)", () => {
  it.each([
    ["absent", {} as Record<string, string | undefined>],
    ["empty", { ANTHROPIC_API_KEY: "" }],
    ["blank", { ANTHROPIC_API_KEY: "   " }],
  ])("%s: exit 1 with the message, no client, no fetch, no file, no key text", async (_name, env) => {
    for (const update of [false, true]) {
      const r = rig(`nokey-${_name}-${update}`, { env: { ...env, OTHER_SECRET: "sk-ant-OTHER-0000" }, page: PAGE });
      const before = tree(r.root);
      expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: update }, r.deps)).toBe(1);
      expect(r.clientBuilds).toHaveLength(0);
      expect(r.fetches).toHaveLength(0);
      expect(tree(r.root)).toEqual(before);
      expect(text(r)).toContain("API key is missing");
      expect(text(r)).not.toContain("sk-ant");
    }
  });
});

describe("--confirm-spend, every call succeeds (Req 15.4, 15.5)", () => {
  it("calls the runtime scan (two images) on 29 pages and read (one image) on 3, writes the raw outputs, prints the cost and the scores", async () => {
    const r = rig("success", { page: PAGE });
    const beforeBaselines = baselinesOf(r);
    expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: false }, r.deps)).toBe(0);

    expect(r.clientBuilds).toEqual([FAKE_KEY]);
    expect(r.fetches).toHaveLength(32);
    expect(r.fetches.every((u) => u.startsWith(S3_PREFIX))).toBe(true);
    const scans = r.modelCalls.filter((c) => c.req.model === SCAN_MODEL);
    const reads = r.modelCalls.filter((c) => c.req.model === READ_MODEL);
    expect(scans).toHaveLength(29);
    expect(reads).toHaveLength(3);
    expect(scans.every((c) => c.req.imagesJpeg.length === 2)).toBe(true);
    expect(reads.every((c) => c.req.imagesJpeg.length === 1)).toBe(true);
    expect(new Set(scans.map((c) => c.tag))).toEqual(new Set(SCAN_TAGS));
    expect(new Set(reads.map((c) => c.tag))).toEqual(new Set(READ_TAGS));

    // Raw outputs under tests/results/paid_eval/<run>/, one new file each; the run's cache is a FileKv under tests/results/tmp/.
    const dir = runDirOf(r);
    const files = tree(dir);
    expect(files).toEqual(
      [
        ...SCAN_TAGS.map((t) => path.join("scan", `${t}.json`)),
        ...READ_TAGS.map((t) => path.join("read", `${t}.json`)),
        READ_REC,
        SCAN_REC,
        "summary.json",
      ].sort(),
    );
    const one = JSON.parse(readFileSync(path.join(dir, "scan", "il_01.json"), "utf8"));
    expect(one.response_text).toBe(scanText("il_01"));
    expect(one.entries).toEqual(JSON.parse(scanText("il_01")).entries);
    expect(one.model).toBe(SCAN_MODEL);
    expect(one.prompt_version).toBe(SCAN_PROMPT_VERSION);
    expect([one.in, one.out]).toEqual([2700, 900]);
    const combined = JSON.parse(readFileSync(path.join(dir, SCAN_REC), "utf8"));
    expect(Object.keys(combined)).toEqual(SCAN_TAGS);
    const kv = tree(path.join(r.root, "tests", "results", "tmp"));
    expect(kv).toHaveLength(1);
    expect(kv[0]).toMatch(/^paid-eval-.*\.kv\.json$/);

    // The actual cost, from the reported usage and the Price_Table.
    const expected = 29 * costMicro(SCAN_MODEL, 2700, 900) + 3 * costMicro(READ_MODEL, 5500, 2000);
    expect(text(r)).toContain(`model calls made: 32; actual cost: $${(expected / 1e6).toFixed(4)}`);
    const summary = JSON.parse(readFileSync(path.join(dir, "summary.json"), "utf8"));
    expect(summary.actual_cost_micro).toBe(expected);
    expect(summary.failed).toEqual([]);

    // The scores, as the harness prints them.
    expect(text(r)).toMatch(/scored scan \[claude-haiku-5-5\] house numbers: \d+\/\d+ = \d\.\d{3} \| floor 0\.97 \| 29 of 29 pages/);
    expect(text(r)).toMatch(/scored read \[claude-sonnet-5-5\] surname close: \d+\/\d+ = \d\.\d{3} \| floor 0\.95 \| 3 of 3 pages/);
    expect(text(r)).toMatch(/scored read \[claude-sonnet-5-5\] given close: .* \| floor 0\.95/);

    // Without --update-recordings the committed recordings are untouched, and nothing leaks the key.
    expect(baselinesOf(r)).toEqual(beforeBaselines);
    expect(tree(path.join(r.root, "tests", "baselines")).sort()).toEqual([READ_REC, SCAN_REC].sort());
    expect(text(r)).not.toContain(FAKE_KEY);
    expect(files.join("\n")).not.toContain(FAKE_KEY);
    for (const f of files) expect(readFileSync(path.join(dir, f), "utf8")).not.toContain(FAKE_KEY);
  });

  it("with four pages in flight at once, every page is still recorded and the run's FileKv holds every result", async () => {
    const r = rig("parallel", { page: PAGE, generic: true, concurrency: 4 });
    expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: false }, r.deps)).toBe(0);
    expect(r.modelCalls).toHaveLength(32);
    const dir = runDirOf(r);
    expect(tree(dir).filter((f) => f.startsWith("scan") || f.startsWith("read"))).toHaveLength(32);
    const kvDir = path.join(r.root, "tests", "results", "tmp");
    const doc = JSON.parse(readFileSync(path.join(kvDir, tree(kvDir)[0]), "utf8"));
    expect(Object.keys(doc.entries)).toHaveLength(32);
  });

  it("a failed first try that succeeds on the retry is recorded, with both calls in the cost", async () => {
    const r = rig("retry-ok", { page: PAGE, fail: (tag, kind, n) => tag === "il_03" && kind === "scan" && n === 1 });
    expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: false }, r.deps)).toBe(0);
    const dir = runDirOf(r);
    const rec = JSON.parse(readFileSync(path.join(dir, "scan", "il_03.json"), "utf8"));
    expect(rec.model_calls).toBe(2);
    // The failed call had no usage, so only the successful call is priced.
    expect(text(r)).toContain("model calls made: 33;");
  });
});

describe("--confirm-spend with --update-recordings (Req 15.7)", () => {
  it("replaces the committed recordings with this run's outputs when every call succeeded", async () => {
    const r = rig("update", { page: PAGE });
    const before = baselinesOf(r);
    expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: true }, r.deps)).toBe(0);
    const dir = runDirOf(r);
    const after = baselinesOf(r);
    expect(after[SCAN_REC]).not.toBe(before[SCAN_REC]);
    expect(after[READ_REC]).not.toBe(before[READ_REC]);
    expect(after[SCAN_REC]).toBe(sha(path.join(dir, SCAN_REC)));
    expect(after[READ_REC]).toBe(sha(path.join(dir, READ_REC)));
    // Only those two files, no temp file left behind.
    expect(tree(path.join(r.root, "tests", "baselines")).sort()).toEqual([READ_REC, SCAN_REC].sort());
    expect(text(r)).toContain("replaced the committed recordings");
  });
});

describe("a failed call (Req 15.6)", () => {
  it("keeps the outputs already written, lists the failed page, prints the cost so far, exits 1 and leaves the committed recordings alone", async () => {
    for (const update of [false, true]) {
      const r = rig(`fail-${update}`, { page: PAGE, fail: (tag, kind) => tag === "il_05" && kind === "scan" });
      const before = baselinesOf(r);
      expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: update }, r.deps)).toBe(1);
      const dir = runDirOf(r);
      const files = tree(dir);
      expect(files).toContain(path.join("scan", "il_04.json"));
      expect(files).toContain(path.join("scan", "il_06.json"));
      expect(files).not.toContain(path.join("scan", "il_05.json"));
      expect(files.filter((f) => f.startsWith("scan")).length).toBe(28);
      expect(files.filter((f) => f.startsWith("read")).length).toBe(3);
      const combined = JSON.parse(readFileSync(path.join(dir, SCAN_REC), "utf8"));
      expect(Object.keys(combined)).toHaveLength(28);
      expect(text(r)).toMatch(/FAILED scan page il_05 \(ED 103-4373\)/);
      // 28 good scans + 3 reads are priced; the 2 failed calls reported no usage and are reported apart.
      const expected = 28 * costMicro(SCAN_MODEL, 2700, 900) + 3 * costMicro(READ_MODEL, 5500, 2000);
      expect(text(r)).toContain(`actual cost: $${(expected / 1e6).toFixed(4)}`);
      expect(text(r)).toContain("2 call(s) ended without reported usage");
      expect(text(r)).toContain("scored scan");
      expect(text(r)).toContain("28 of 29 pages");
      expect(baselinesOf(r)).toEqual(before);
      if (update) expect(text(r)).toContain("the committed recordings are unchanged");
      const summary = JSON.parse(readFileSync(path.join(dir, "summary.json"), "utf8"));
      expect(summary.failed).toEqual([{ kind: "scan", tag: "il_05", ed: "103-4373", reason: expect.any(String) }]);
    }
  });

  it("stops at two calls per planned page when every call fails, and records nothing", async () => {
    const r = rig("all-fail", { page: PAGE, fail: () => true });
    const before = baselinesOf(r);
    expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: true }, r.deps)).toBe(1);
    // Failed calls report no usage, so each counts at its worst case (a full 16,000-token reply) and the spend stop
    // ends the run before the 64-call cap.
    expect(r.modelCalls.length).toBeLessThan(paid.buildPlan(29, 3).maxCalls);
    expect(r.modelCalls.length).toBeGreaterThan(20);
    const worst = r.modelCalls.length * costMicro(SCAN_MODEL, 0, 16000);
    expect(worst).toBeGreaterThanOrEqual(paid.buildPlan(29, 3).maxSpendMicro);
    expect(text(r)).toContain("stopped before it finished (budget)");
    expect(text(r)).toContain("actual cost: $0.0000");
    const dir = runDirOf(r);
    expect(tree(dir)).toEqual(["summary.json"]);
    expect(text(r)).toContain("scored scan: no page was recorded");
    expect(baselinesOf(r)).toEqual(before);
  });

  it("an unusable page list (no NARA metadata) exits 1 before any fetch or call", async () => {
    const r = rig("no-nara", { page: PAGE });
    rmSync(path.join(r.root, "data", "nara"), { recursive: true, force: true });
    expect(await paid.runPaidEval({ confirmSpend: true, updateRecordings: false }, r.deps)).toBe(1);
    expect(r.clientBuilds).toHaveLength(0);
    expect(r.fetches).toHaveLength(0);
    expect(text(r)).toContain("cannot start: cannot read NARA metadata");
  });
});
