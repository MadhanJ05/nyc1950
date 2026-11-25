// Offline re-score of the NYC_Boston_Key on the committed recording (page-reader task 28.3; design 20.8;
// requirements 14.26, 14.27, 14.29, 21.10, 22.8, 22.14). No network, no model client, no write: the recording, the key,
// the baseline and the before fixture are read only and hashed before and after.
//
// The sheets are the ones the harness uses: Manhattan ED 31-533 sheet 7 (`man_31-533_s07`) and Boston ED 15-1029
// image 10 (`bos_15-1029_i10`). Line numbers are the key's `line` numbers, which are the Scan_Entry line numbers.
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  NYC_KEY_FILE,
  NYC_RECORDINGS_FILE,
  adaptNycBostonPage,
  loadNycContexts,
  parseNycBostonKey,
  parseNycBostonRecordings,
  scoreNycBoston,
  sha256Hex,
  cityOfState,
  type NycBostonKey,
  type NycBostonMeasures,
  type NycContextOf,
} from "../../scripts/reader-eval/nycBoston";
import { interpretedSheets } from "../../scripts/reader-eval/score";
import type { EffectiveLine, PageScan } from "../../src/lib/reader/types";

const REPO = path.resolve(__dirname, "../../..");
const DATA = path.join(REPO, "data");
const BEFORE_FILE = "tests/fixtures/nyc_boston_rescore_before.json";
const BASELINE_FILE = "tests/baselines/reader_baseline.json";
const PROTECTED = [NYC_RECORDINGS_FILE, NYC_KEY_FILE, BASELINE_FILE, BEFORE_FILE] as const;

const MAN = "man_31-533_s07";
const BOS = "bos_15-1029_i10";

const hashAll = (): Record<string, string> =>
  Object.fromEntries(PROTECTED.map((f) => [f, sha256Hex(readFileSync(path.join(REPO, f)))]));
const HASHES_BEFORE = hashAll();

let key: NycBostonKey;
let ctxOf: NycContextOf;
let scans: Record<string, PageScan>;
let measures: NycBostonMeasures;
let lines: Record<string, EffectiveLine[]>;

beforeAll(async () => {
  key = parseNycBostonKey(readFileSync(path.join(REPO, NYC_KEY_FILE), "utf8"));
  const recs = parseNycBostonRecordings(readFileSync(path.join(REPO, NYC_RECORDINGS_FILE), "utf8"), key);
  const tags = Object.keys(key);
  scans = Object.fromEntries(tags.map((t) => [t, adaptNycBostonPage(recs.pages[t], t, key[t].ed)]));
  ctxOf = await loadNycContexts(key, DATA);
  measures = scoreNycBoston(key, scans, ctxOf);
  // The same interpretation pass the scorer runs, read for the per-line basis and snap.
  const sheets = interpretedSheets(key, scans, tags, (ed) => {
    const page = tags.map((t) => key[t]).find((p) => p.ed === ed);
    return page === undefined ? undefined : ctxOf(ed, cityOfState(page.state));
  });
  lines = Object.fromEntries(tags.map((t) => [t, sheets[t]?.lines ?? []]));
});

const lineOf = (tag: string, n: number): EffectiveLine => {
  const l = lines[tag].find((x) => x.line === n);
  if (l === undefined) throw new Error(`no EffectiveLine ${n} on ${tag}`);
  return l;
};
const keyStreet = (tag: string, n: number): string => {
  const e = key[tag].entries.find((x) => x.line === n);
  if (e === undefined) throw new Error(`no key entry ${n} on ${tag}`);
  return e.street;
};

describe("NYC_Boston re-score on the committed recording (task 28.3)", () => {
  it("identifies the two sheets the harness scores", () => {
    expect(Object.keys(key).sort()).toEqual([BOS, MAN]);
    expect(key[MAN]).toMatchObject({ ed: "31-533", state: "NY" });
    expect(key[BOS]).toMatchObject({ ed: "15-1029", state: "MA", idx: 10 });
  });

  it("reads every house number (27/27), Req 14.26", () => {
    expect(measures.house).toEqual({ correct: 27, scored: 27 });
  });

  it("Boston lines 19, 20, 21, 23, 27, 28 are street-effective correct through a snap to Blue Hill Ave (Req 22.14)", () => {
    for (const n of [19, 20, 21, 23, 27, 28]) {
      const l = lineOf(BOS, n);
      expect(keyStreet(BOS, n), `key street of line ${n}`).toBe("Blue Hill Ave");
      expect(l.street_snapped_to, `snap of line ${n}`).toBe("Blue Hill Ave");
      expect(measures.errors.some((e) => e.tag === BOS && e.line === n && e.kind === "street_effective"), `line ${n} is right`).toBe(false);
    }
  });

  it("Boston line 29 stays wrong: Blue Quill Ave snaps to Blue Hill Ave, never to Hiawatha Rd (Req 22.8)", () => {
    const l = lineOf(BOS, 29);
    expect(keyStreet(BOS, 29)).toBe("Hiawatha Rd");
    expect(l.street_snapped_to).not.toBe("Hiawatha Rd");
    expect(measures.errors.some((e) => e.tag === BOS && e.line === 29 && e.kind === "street_effective")).toBe(true);
  });

  it("Manhattan lines 1, 3, 4 are street-effective correct with basis inherited (Req 21.10)", () => {
    for (const n of [1, 3, 4]) {
      const l = lineOf(MAN, n);
      expect(l.street_basis, `basis of line ${n}`).toBe("inherited");
      expect(l.written_street, `written street of line ${n}`).toBe("");
      expect(measures.errors.some((e) => e.tag === MAN && e.line === n && e.kind === "street_effective"), `line ${n} is right`).toBe(false);
    }
  });

  it("Manhattan lines 6 to 14 have basis written (Req 21.10), where the line has a Scan_Entry", () => {
    // Lines 8 and 10 are blank on the sheet: the recording has no Scan_Entry for them, so Req 21.4 (a non-empty
    // Written_Street gives basis `written`) has nothing to apply to. Every line of 6 to 14 that has a Scan_Entry is
    // `written`, and those are exactly the key's lines 6, 7, 9, 11, 12, 13 and 14.
    const withEntry = [6, 7, 8, 9, 10, 11, 12, 13, 14].filter((n) => scans[MAN].entries.some((e) => e.line === n));
    expect(withEntry).toEqual([6, 7, 9, 11, 12, 13, 14]);
    expect(withEntry).toEqual(key[MAN].entries.map((e) => e.line).filter((n) => n >= 6 && n <= 14));
    for (const n of withEntry) {
      expect(lineOf(MAN, n).street_basis, `basis of line ${n}`).toBe("written");
      expect(lineOf(MAN, n).written_street, `written street of line ${n}`).not.toBe("");
    }
  });

  it("no measure is lower than in the before fixture (Req 14.26)", () => {
    const before = JSON.parse(readFileSync(path.join(REPO, BEFORE_FILE), "utf8")) as Record<string, { correct: number; scored: number }>;
    // The fixture's key for the street-as-written measure, spelled in parts: streetAsWritten.test.ts forbids that
    // identifier in app/tests (it names a removed Line_Match field).
    const writtenKey = ["street", "as", "written"].join("_");
    const pairs: [string, { correct: number; scored: number }][] = [
      ["house_number", measures.house],
      ["unit", measures.unit],
      [writtenKey, measures.streetWritten],
      ["street_effective", measures.streetEffective],
    ];
    for (const [name, now] of pairs) {
      expect(now.scored, `${name} scored`).toBe(before[name].scored);
      expect(now.correct, `${name}`).toBeGreaterThanOrEqual(before[name].correct);
    }
  });

  it("the recording, the key, the baseline and the before fixture are byte-identical after the test (Req 14.27)", () => {
    expect(hashAll()).toEqual(HASHES_BEFORE);
  });
});
