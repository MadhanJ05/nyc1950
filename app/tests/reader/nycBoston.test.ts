// The NYC_Boston_Key measures of the Reader_Harness: four measures (house number, unit, street as written, street
// effective) scored through the runtime interpretation with an InterpretContext (page-reader task 28.2; requirements
// 14.19 to 14.25, 14.29; Properties 47 and 48). No network, no model client: the harness runs on temp copies under
// tests/results/tmp/ and the context is read from the committed files (read only).
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultPaths, runReaderHarness } from "../../scripts/eval-reader";
import {
  NYC_KEY_FILE,
  NYC_RECORDINGS_FILE,
  adaptNycBostonPage,
  cityOfState,
  loadNycContexts,
  nycBostonSummaryLines,
  parseNycBostonKey,
  scoreNycBoston,
  serializeNycBostonRecordings,
  sha256Hex,
  type NycBostonKey,
  type NycBostonRecordings,
  type NycContextOf,
} from "../../scripts/reader-eval/nycBoston";
import { nhouse, nunit } from "../../scripts/reader-eval/score";
import { EMPTY_ALIASES, interpretPages, streetMatch, type PageSlot } from "../../src/lib/reader/match";
import { SCAN_PROMPT_VERSION } from "../../src/lib/reader/prompts";
import { buildKnownStreetSet } from "../../src/lib/reader/streets";
import type { InterpretContext, PageScan, ScanEntry } from "../../src/lib/reader/types";

const APP = path.resolve(__dirname, "../..");
const REPO = path.resolve(APP, "..");
const DATA = path.join(REPO, "data");
const TMP = path.join(REPO, "tests", "results", "tmp", `nyc-boston-test-${process.pid}`);

const keyBytes = readFileSync(path.join(REPO, NYC_KEY_FILE));
const REAL_KEY = parseNycBostonKey(keyBytes.toString("utf8"));
const REAL_TAGS = Object.keys(REAL_KEY);
const committedRecordings = readFileSync(path.join(REPO, NYC_RECORDINGS_FILE), "utf8");

let REAL_CTX: NycContextOf;
beforeAll(async () => {
  mkdirSync(TMP, { recursive: true });
  REAL_CTX = await loadNycContexts(REAL_KEY, DATA);
});
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

const scanOf = (tag: string, text: string): PageScan =>
  adaptNycBostonPage(
    { ed: REAL_KEY[tag].ed, file: "f", image_index: REAL_KEY[tag].idx, response_text: text, stop_reason: "end_turn", usage: null, cost_micro: 0 },
    tag,
    REAL_KEY[tag].ed,
  );

// ---------------------------------------------------------------------------------------------
// Examples on the committed recording and key (read only)

describe("the four measures on the committed recording (task 28.2)", () => {
  const recs = JSON.parse(committedRecordings) as NycBostonRecordings;
  const scans = Object.fromEntries(REAL_TAGS.map((t) => [t, adaptNycBostonPage(recs.pages[t], t, REAL_KEY[t].ed)]));

  it("scores house, unit, street as written and street effective, with the reason of each wrong line", () => {
    const m = scoreNycBoston(REAL_KEY, scans, REAL_CTX);
    expect(m.house).toEqual({ correct: 27, scored: 27 });
    expect(m.unit).toEqual({ correct: 25, scored: 27 });
    expect(m.streetWritten).toEqual({ correct: 17, scored: 27 });
    // Lines 1, 3, 4 of the Manhattan sheet are inherited; Boston lines 19, 20, 21, 23, 27, 28 snap to Blue Hill Ave;
    // Boston line 29 (Blue Quill Ave written for Hiawatha Rd) stays wrong (requirement 22.8, 14.29).
    expect(m.streetEffective).toEqual({ correct: 26, scored: 27 });
    expect(m.missed).toBe(0);
    const eff = m.errors.filter((e) => e.kind === "street_effective");
    expect(eff.map((e) => [e.tag, e.line])).toEqual([["bos_15-1029_i10", 29]]);
    expect(eff[0].detail).toContain('"Blue Quill Ave"');
    expect(eff[0].detail).toContain('snapped to "Blue Hill Ave"');
  });

  it("without a context the Effective_Street is only the carried street: no inheritance and no snap", () => {
    const m = scoreNycBoston(REAL_KEY, scans, () => undefined);
    expect(m.streetEffective.correct).toBeLessThan(26);
    expect(m.streetEffective.correct).toBeGreaterThanOrEqual(m.streetWritten.correct);
  });

  it("prints four measure lines with floor and baseline `none`, then the missed-lines line", () => {
    const lines = nycBostonSummaryLines(scoreNycBoston(REAL_KEY, scans, REAL_CTX), recs, SCAN_PROMPT_VERSION);
    expect(lines).toEqual([
      "       NYC_Boston house numbers: 27/27 = 1 | floor none | baseline none",
      "       NYC_Boston units: 25/27 = 0.9259259259259259 | floor none | baseline none",
      "       NYC_Boston streets as written: 17/27 = 0.6296296296296297 | floor none | baseline none",
      "       NYC_Boston streets effective: 26/27 = 0.9629629629629629 | floor none | baseline none",
      "       NYC_Boston key lines with no scan entry: 0 | recorded with claude-haiku-5-5 scan-2026-11-24a",
    ]);
  });

  it("a key page with no scan is wrong in all four measures but still scored", () => {
    const only = REAL_TAGS[0];
    const m = scoreNycBoston({ [only]: REAL_KEY[only] }, {}, REAL_CTX);
    const n = REAL_KEY[only].entries.length;
    for (const f of [m.house, m.unit, m.streetWritten, m.streetEffective]) expect(f.correct).toBe(0);
    expect(m.house.scored).toBe(n);
    expect(m.streetWritten.scored).toBe(n);
    expect(m.streetEffective.scored).toBe(n);
    expect(m.missed).toBe(n);
  });

  it("loadNycContexts names the file when the Alias_Table cannot be read, and builds no set from an empty data root", async () => {
    await expect(loadNycContexts(REAL_KEY, path.join(TMP, "no-such-data"))).rejects.toThrow(/Alias_Table/);
  });
});

// ---------------------------------------------------------------------------------------------
// Property 48: scoring equals a per-entry reference

const KEY_STREETS = ["", "East 7 Street", "Blue Hill Ave", "Hiawatha Rd", "Blue Quill Ave", "East 6th St"];
const SCAN_STREETS = [...KEY_STREETS, "Blue Hill Avenue", "E 7th St", "Blue Quill Ave", "Columbia Rd", "Hiawatha Road"];
const HOUSES = ["", "74", "1393", "1395", "17", "12A", "9", "1/2"];
const UNITS = ["", "1F", "2B", "1st", "22", "Apt 3", "4 F"];
const SCAN_HOUSES = [...HOUSES, "74 1F", "1395 3rd", "x"];

const KNOWN_BY_CITY = {
  manhattan: buildKnownStreetSet(
    "manhattan",
    ["East 7 Street", "East 6 Street", "Avenue A"],
    [
      { name: "East 7 Street", in1950Only: false },
      { name: "East 6 Street", in1950Only: false },
    ],
  ),
  boston: buildKnownStreetSet(
    "boston",
    ["Blue Hill Ave", "Hiawatha Rd", "Columbia Rd"],
    [
      { name: "Blue Hill Avenue", in1950Only: false },
      { name: "Hiawatha Rd", in1950Only: false },
    ],
  ),
};
const genCtx: NycContextOf = (_ed, city): InterpretContext => ({ city, aliases: EMPTY_ALIASES, known: KNOWN_BY_CITY[city] });

const keyEntry = fc.record({
  line: fc.integer({ min: 1, max: 30 }),
  street: fc.constantFrom(...KEY_STREETS),
  house: fc.constantFrom(...HOUSES),
  unit: fc.constantFrom(...UNITS),
});
const scanEntry = fc.record({
  line: fc.integer({ min: 1, max: 30 }),
  house_number: fc.constantFrom(...SCAN_HOUSES),
  unit: fc.constantFrom(...UNITS),
  street: fc.constantFrom(...SCAN_STREETS),
  confidence: fc.constantFrom("high" as const, "low" as const),
});
const uniqueByLine = <T extends { line: number }>(e: fc.Arbitrary<T>, max: number) =>
  fc.uniqueArray(e, { selector: (x) => x.line, maxLength: max }).map((a) => [...a].sort((x, y) => x.line - y.line));

const genKeyPage = (n: number) =>
  fc.record({
    state: fc.constantFrom("NY" as const, "MA" as const),
    entries: uniqueByLine(keyEntry, 14),
    scan: fc.option(uniqueByLine(scanEntry, 14), { nil: undefined }),
  }).map((p) => ({ ...p, ed: `ED-${n}`, idx: n + 5 }));

/** The naive reference: one page at a time, one key entry at a time, straight from the definitions of the four measures. */
function reference(key: NycBostonKey, scans: Record<string, PageScan | undefined>, ctxOf: NycContextOf) {
  const out = { house: [0, 0], unit: [0, 0], streetWritten: [0, 0], streetEffective: [0, 0] };
  for (const [tag, k] of Object.entries(key)) {
    const city = cityOfState(k.state);
    const ctx = ctxOf(k.ed, city);
    const scan = scans[tag];
    const slots: PageSlot[] = scan === undefined ? [] : [{ state: "scanned", file: tag, image_index: k.idx, scan }];
    const page = interpretPages(slots, ctx)[0];
    const keyHasLine = (l: number): boolean => k.entries.some((x) => x.line === l);
    const taken = new Set<number>();
    for (const e of k.entries) {
      const find = (l: number): ScanEntry | undefined => page?.entries.find((x) => x.line === l);
      let hit = find(e.line);
      if (hit === undefined) {
        for (const l of [e.line - 1, e.line + 1]) {
          if (hit === undefined && !keyHasLine(l) && !taken.has(l)) hit = find(l);
        }
      }
      if (hit !== undefined) taken.add(hit.line);
      const line = hit === undefined ? undefined : page?.lines[hit.line - 1];
      if (e.house !== "") {
        out.house[1]++;
        if (hit !== undefined && nhouse(hit.house_number) === nhouse(e.house)) out.house[0]++;
      }
      if (e.unit !== "") {
        out.unit[1]++;
        if (hit !== undefined && nunit(hit.unit) === nunit(e.unit)) out.unit[0]++;
      }
      if (e.street !== "") {
        out.streetWritten[1]++;
        out.streetEffective[1]++;
        if (hit !== undefined && streetMatch(hit.street, e.street, city, ctx?.aliases)) out.streetWritten[0]++;
        if (line !== undefined && line.street.trim() !== "") {
          const direct = streetMatch(line.street, e.street, city, ctx?.aliases);
          const snapped = line.street_snapped_to !== "" && streetMatch(line.street_snapped_to, e.street, city, ctx?.aliases);
          if (direct || snapped) out.streetEffective[0]++;
        }
      }
    }
  }
  return out;
}

describe("NYC_Boston scoring equals a per-entry reference", () => {
  // Feature: page-reader, Property 48: NYC_Boston scoring equals a per-entry reference
  // **Validates: Requirements 14.19, 14.25**
  it("Feature: page-reader, Property 48: NYC_Boston scoring equals a per-entry reference", () => {
    fc.assert(
      fc.property(fc.tuple(genKeyPage(0), genKeyPage(1)), fc.integer({ min: 1, max: 2 }), (pages, count) => {
        const used = pages.slice(0, count);
        // The key as the harness reads it: a top-level `_provenance` string next to the pages.
        const doc: Record<string, unknown> = { _provenance: "generated" };
        used.forEach((p, i) => {
          doc[`pg${i}`] = { ed: p.ed, state: p.state, idx: p.idx, entries: p.entries };
        });
        const key = parseNycBostonKey(JSON.stringify(doc));
        expect(Object.keys(key)).toEqual(used.map((_, i) => `pg${i}`)); // `_provenance` is never a page
        const scans: Record<string, PageScan | undefined> = {};
        used.forEach((p, i) => {
          scans[`pg${i}`] = p.scan === undefined ? undefined : { v: 1, entries: p.scan };
        });

        const got = scoreNycBoston(key, scans, genCtx);
        const want = reference(key, scans, genCtx);
        const pair = (f: { correct: number; scored: number }): number[] => [f.correct, f.scored];
        expect(pair(got.house)).toEqual(want.house);
        expect(pair(got.unit)).toEqual(want.unit);
        expect(pair(got.streetWritten)).toEqual(want.streetWritten);
        expect(pair(got.streetEffective)).toEqual(want.streetEffective);

        // The scored counts are the key entries with a written value (an absent scan changes only `correct`).
        const all = used.flatMap((p) => p.entries);
        expect(got.house.scored).toBe(all.filter((e) => e.house !== "").length);
        expect(got.unit.scored).toBe(all.filter((e) => e.unit !== "").length);
        expect(got.streetWritten.scored).toBe(all.filter((e) => e.street !== "").length);
        expect(got.streetEffective.scored).toBe(got.streetWritten.scored);
        // A page with no scan: every one of its key entries is wrong in all four measures.
        used.forEach((p, i) => {
          if (p.scan !== undefined) return;
          const solo = scoreNycBoston({ [`pg${i}`]: key[`pg${i}`] }, {}, genCtx);
          expect([solo.house.correct, solo.unit.correct, solo.streetWritten.correct, solo.streetEffective.correct]).toEqual([0, 0, 0, 0]);
          expect(solo.missed).toBe(p.entries.length);
        });
      }),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Property 47: reported, never gated, never in the baseline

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
const NYC_LINE = /^ {7}NYC_Boston (house numbers|units|streets as written|streets effective): \d+\/27 = [0-9.]+ \| floor none \| baseline none$/;

function makeRoot(name: string): string {
  const root = path.join(TMP, name);
  for (const f of INPUTS) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    copyFileSync(path.join(REPO, f), path.join(root, f));
  }
  return root;
}

// Every harness run below reads the same committed, read-only data root, so the contexts are built once per key and
// shared across runs (the harness's `loadNycContexts` seam); a failed build is not kept.
const contextMemo = new Map<string, Promise<NycContextOf>>();
const sharedNycContexts: typeof loadNycContexts = (key, dataRoot) => {
  const id = `${dataRoot}\u0000${JSON.stringify(key)}`;
  let hit = contextMemo.get(id);
  if (hit === undefined) {
    hit = loadNycContexts(key, dataRoot);
    contextMemo.set(id, hit);
    hit.catch(() => contextMemo.delete(id));
  }
  return hit;
};

async function runHarness(root: string, updateBaseline = false): Promise<{ code: number; out: string[]; baselineWritten: boolean }> {
  const out: string[] = [];
  const res = await runReaderHarness({
    paths: { ...defaultPaths(root), dataRoot: DATA },
    log: (l) => out.push(l),
    updateBaseline,
    loadNycContexts: sharedNycContexts,
  });
  return { code: res.exitCode, out, baselineWritten: res.baselineWritten };
}

function writeRecordings(root: string, texts: Record<string, string>, drop: string[], keySha: string): void {
  const pages: NycBostonRecordings["pages"] = {};
  for (const tag of REAL_TAGS) {
    if (drop.includes(tag)) continue;
    pages[tag] = {
      ed: REAL_KEY[tag].ed,
      file: REAL_KEY[tag].file ?? "43290879-Massachusetts-170358-0011.jpg",
      image_index: REAL_KEY[tag].idx,
      response_text: texts[tag],
      stop_reason: "end_turn",
      usage: { input: 1, output: 1 },
      cost_micro: 1,
    };
  }
  const recs: NycBostonRecordings = {
    schema_version: 1,
    key_sha256: keySha,
    scan_model: "claude-haiku-5-5",
    scan_prompt_version: SCAN_PROMPT_VERSION,
    pages,
  };
  writeFileSync(path.join(root, NYC_RECORDINGS_FILE), serializeNycBostonRecordings(recs));
}

/** The baseline text of a run: the committed one, or one whose Sonnet house ratio is raised to 1 (a regression). */
function baselineVariant(raised: boolean): string {
  const text = readFileSync(path.join(REPO, "tests/baselines/reader_baseline.json"), "utf8");
  if (!raised) return text;
  const b = JSON.parse(text);
  b.scans.sonnet_strip.counts.house_ok = b.scans.sonnet_strip.counts.house_entries;
  return JSON.stringify(b, null, 2) + "\n";
}

describe("NYC_Boston measures are reported, never gated, and never touch the baseline", () => {
  const withoutRecordings = new Map<boolean, { code: number; gated: string[] }>();

  it("without a recordings file the output says `no recordings` and the run is not an error", async () => {
    const root = makeRoot("p47-none");
    const r = await runHarness(root);
    expect(r.code).toBe(0);
    expect(r.out).toContain("       NYC_Boston_Key: no recordings");
    expect(r.out.filter((l) => NYC_LINE.test(l))).toEqual([]);
  });

  // Feature: page-reader, Property 47: NYC_Boston measures are reported, never gated, and never touch the baseline
  // **Validates: Requirements 14.20, 14.21, 14.22, 14.23, 14.24**
  it(
    "Feature: page-reader, Property 47: NYC_Boston measures are reported, never gated, and never touch the baseline",
    async () => {
      const rootN = makeRoot("p47-n");
      const rootY = makeRoot("p47-y");
      const scanText = fc.array(
        fc.record({
          line: fc.integer({ min: 1, max: 30 }),
          house_number: fc.oneof(fc.constantFrom(...SCAN_HOUSES), fc.string({ maxLength: 8 })),
          unit: fc.oneof(fc.constantFrom(...UNITS), fc.string({ maxLength: 6 })),
          street: fc.oneof(fc.constantFrom(...SCAN_STREETS), fc.string({ maxLength: 12 })),
          confidence: fc.constantFrom("high", "low"),
        }),
        { maxLength: 30 },
      ).map((entries) => JSON.stringify({ entries }));
      const scenario = fc.record({
        texts: fc.tuple(scanText, scanText),
        raised: fc.boolean(),
        mode: fc.constantFrom("normal", "normal", "normal", "one_page", "bad_hash"),
        dropIndex: fc.integer({ min: 0, max: 1 }),
      });
      await fc.assert(
        fc.asyncProperty(scenario, async (s) => {
          const baseline = baselineVariant(s.raised);
          writeFileSync(path.join(rootN, "tests/baselines/reader_baseline.json"), baseline);
          writeFileSync(path.join(rootY, "tests/baselines/reader_baseline.json"), baseline);
          let ref = withoutRecordings.get(s.raised);
          if (ref === undefined) {
            const n = await runHarness(rootN);
            ref = { code: n.code, gated: n.out.filter((l) => l.startsWith("GATED")) };
            withoutRecordings.set(s.raised, ref);
          }
          const texts = { [REAL_TAGS[0]]: s.texts[0], [REAL_TAGS[1]]: s.texts[1] };
          const keySha = s.mode === "bad_hash" ? "0".repeat(64) : sha256Hex(keyBytes);
          const drop = s.mode === "one_page" ? [REAL_TAGS[s.dropIndex]] : [];
          writeRecordings(rootY, texts, drop, keySha);
          const recBefore = readFileSync(path.join(rootY, NYC_RECORDINGS_FILE));

          const y = await runHarness(rootY);
          const text = y.out.join("\n");
          // Whatever happens, the baseline, the key and the recordings are not touched.
          expect(readFileSync(path.join(rootY, "tests/baselines/reader_baseline.json"), "utf8")).toBe(baseline);
          expect(readFileSync(path.join(rootY, NYC_RECORDINGS_FILE)).equals(recBefore)).toBe(true);
          expect(readFileSync(path.join(rootY, NYC_KEY_FILE)).equals(keyBytes)).toBe(true);

          if (s.mode === "normal") {
            expect(y.code).toBe(ref.code); // the exit code is the one of the same run without the recordings
            expect(y.out.filter((l) => l.startsWith("GATED"))).toEqual(ref.gated);
            expect(y.out.filter((l) => NYC_LINE.test(l))).toHaveLength(4);
            expect(text).not.toContain("no recordings");
            expect(y.out.some((l) => l.startsWith("FAILED") && /NYC/.test(l))).toBe(false);
          } else if (s.mode === "one_page") {
            expect(y.code).toBe(1);
            expect(text).toContain(`ED ${REAL_KEY[REAL_TAGS[s.dropIndex]].ed} page ${REAL_TAGS[s.dropIndex]}`);
            expect(y.out.filter((l) => NYC_LINE.test(l))).toEqual([]);
          } else {
            expect(y.code).toBe(1);
            expect(text).toContain(NYC_KEY_FILE);
            expect(text).not.toContain("GATED");
            expect(y.out.filter((l) => NYC_LINE.test(l))).toEqual([]);
          }
        }),
        { numRuns: 100 },
      );
    },
    600_000,
  );

  it("a baseline written with --update-baseline holds no NYC_Boston data", async () => {
    const root = makeRoot("p47-update");
    const texts = Object.fromEntries(REAL_TAGS.map((t) => [t, JSON.stringify({ entries: [] })]));
    writeRecordings(root, texts, [], sha256Hex(keyBytes));
    const before = JSON.parse(readFileSync(path.join(root, "tests/baselines/reader_baseline.json"), "utf8"));
    const r = await runHarness(root, true);
    expect(r.code).toBe(0);
    expect(r.baselineWritten).toBe(true);
    const text = readFileSync(path.join(root, "tests/baselines/reader_baseline.json"), "utf8");
    expect(text).not.toMatch(/nyc|boston|manhattan/i);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(Object.keys(before).sort());
    expect(r.out.filter((l) => NYC_LINE.test(l))).toHaveLength(4);
  });
});
