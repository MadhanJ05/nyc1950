// Reader_Harness CLI: scores the reader offline and free against the hand-made answer keys, using the
// committed prototype Recorded_Responses through the Recording_Adapter and the runtime post-processing.
// Spec: .kiro/specs/page-reader/design.md section 14; requirements 14.1, 14.2, 14.5-14.14.
//
//     npm --prefix app run eval:reader                       # offline, free
//     npm --prefix app run eval:reader -- --update-baseline  # explicit: rewrite the Reader_Baseline
//
// Run order:
//   1. Block every network connection (the task 1.2 guard with `BLOCK_ALL_HOSTS`). An attempt exits 1
//      naming the host; the guard's ledger records it even if the code under it swallows the error.
//   2. Hash both Answer_Keys and compare with the baseline (a mismatch exits 1 naming the key, before
//      anything is scored). Hash the Recorded_Responses too.
//   3. Check that every recording and every sheet is present, adapt, and score (house numbers, households,
//      lookup pairs).
//   4. Floors (Sonnet house 0.99, Haiku house 0.97, Sonnet surname and given-name Close_Match 0.95) and the
//      baseline ratios, as unrounded exact fractions (equality passes).
//   5. Print one line per measure and write tests/results/reader_eval/<page>.json.
//   6. Re-hash the inputs. Only then, with `--update-baseline` and every floor passing, rewrite the baseline
//      (step 6 of the spec comes after the re-hash here, so changed inputs can never produce a baseline).
//
// Exit codes: 0 every check passed, 1 a check failed or an input is missing, 2 usage error or crash.
// No `--paid` mode exists here (task 18.1): this file never calls the Anthropic API.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BLOCK_ALL_HOSTS, installNetworkGuard, type NetworkGuard } from "../tests/setup/anthropicGuard";
import {
  AdapterError,
  adaptHousehold,
  adaptScan,
  parseReadingValueForEval,
  type EvalReading,
} from "./reader-eval/adapter";
import {
  HOUSEHOLD_FIELDS,
  atLeast,
  scoreHouseNumbers,
  scoreHouseholds,
  scoreLookupsPython,
  scoreLookupsRuntime,
  type Fraction,
  type HouseCounts,
  type HouseNumbersKey,
  type HouseholdField,
  type HouseholdsKey,
  type LookupScore,
} from "./reader-eval/score";
import {
  NYC_KEY_FILE,
  NYC_RECORDINGS_FILE,
  adaptNycBostonPage,
  nycBostonSummaryLines,
  parseNycBostonKey,
  parseNycBostonRecordings,
  loadNycContexts,
  scoreNycBoston,
  sha256Hex,
  NycBostonInputError,
  type NycBostonKey,
  type NycContextOf,
  type NycBostonMeasures,
  type NycBostonRecordings,
} from "./reader-eval/nycBoston";
import { SCAN_PROMPT_VERSION } from "../src/lib/reader/prompts";
import type { PageScan } from "../src/lib/reader/types";

export const BASELINE_SCHEMA_VERSION = 1;

/** Recording file names (in `tests/baselines/`). The names are the keys of the baseline. */
export const SCAN_RECORDINGS = {
  sonnet_strip: "pages_sonnet_strip.json",
  haiku_strip: "pages_haiku_strip.json",
} as const;
export const HOUSEHOLD_RECORDINGS = {
  sonnet: "households_sonnet.json",
  haiku: "households_haiku.json",
} as const;
export type ScanName = keyof typeof SCAN_RECORDINGS;
export type HouseholdName = keyof typeof HOUSEHOLD_RECORDINGS;
const SCAN_NAMES = Object.keys(SCAN_RECORDINGS) as ScanName[];
const HOUSEHOLD_NAMES = Object.keys(HOUSEHOLD_RECORDINGS) as HouseholdName[];

// ---------------------------------------------------------------------------------------------
// Paths and options

export interface HarnessPaths {
  /** Hashes in the baseline are keyed by path relative to this directory. */
  repoRoot: string;
  houseKey: string;
  householdsKey: string;
  /** Directory of the Recorded_Responses (and of the baseline and the Python reference). */
  recordings: string;
  baseline: string;
  pythonReference: string;
  /** `tests/results/reader_eval/` */
  resultsDir: string;
  /** The owner-controlled NYC_Boston_Key (Req 14.19). Default `tests/fixtures/house_numbers_key_nyc_boston.json`. */
  nycKey?: string;
  /** Its recordings, written only by scripts/record-nyc-boston.ts. Default `tests/baselines/pages_haiku_nyc_boston.json`. */
  nycRecordings?: string;
  /**
   * The data root the NYC_Boston interpretation context is built from, offline (outlines `outlines/*.geojson`, and
   * `ref/street_names.json`, `ref/aliases.json`). Default `<repoRoot>/data`.
   */
  dataRoot?: string;
}

export function defaultPaths(repoRoot: string): HarnessPaths {
  const baselines = path.join(repoRoot, "tests", "baselines");
  return {
    repoRoot,
    houseKey: path.join(repoRoot, "tests", "fixtures", "house_numbers_key.json"),
    householdsKey: path.join(repoRoot, "tests", "fixtures", "households_key.json"),
    recordings: baselines,
    baseline: path.join(baselines, "reader_baseline.json"),
    pythonReference: path.join(baselines, "reader_python_reference.json"),
    resultsDir: path.join(repoRoot, "tests", "results", "reader_eval"),
    nycKey: path.join(repoRoot, NYC_KEY_FILE),
    nycRecordings: path.join(repoRoot, NYC_RECORDINGS_FILE),
    dataRoot: path.join(repoRoot, "data"),
  };
}

export interface HarnessOptions {
  paths: HarnessPaths;
  /** Rewrite the baseline from this run. The only way the baseline ever changes (Req 14.8, 14.9). */
  updateBaseline?: boolean;
  /** Receives every printed line. Default: console.log. */
  log?: (line: string) => void;
  /** Test seam: runs right after the network guard is installed (a test makes a connection attempt here). */
  onGuardInstalled?: () => void | Promise<void>;
  /**
   * Test seam: builds the NYC_Boston interpretation contexts. Default `loadNycContexts`. A property test that runs the
   * harness many times on the same committed data root passes a memoized `loadNycContexts`, so the Outline_Dataset is
   * parsed once per file instead of once per run.
   */
  loadNycContexts?: typeof loadNycContexts;
}

export interface HarnessResult {
  exitCode: 0 | 1;
  /** One entry per failed check. Empty when the run passed. */
  failures: string[];
  baselineWritten: boolean;
  resultsWritten: boolean;
}

// ---------------------------------------------------------------------------------------------
// Floors and gated measures (Req 14.6, 14.7)

interface Measured {
  scans: Record<ScanName, { counts: HouseCounts }>;
  households: Record<HouseholdName, { fields: Record<HouseholdField, Fraction>; missed_persons: number }>;
}

interface Gated {
  id: string;
  label: string;
  floor: Fraction;
  value: (m: Pick<Measured, "scans" | "households">) => Fraction;
}

const house = (name: ScanName) => (m: Pick<Measured, "scans" | "households">): Fraction => ({
  correct: m.scans[name].counts.house_ok,
  scored: m.scans[name].counts.house_entries,
});

export const GATED: readonly Gated[] = [
  { id: "sonnet_house", label: "house numbers (Sonnet)", floor: { correct: 99, scored: 100 }, value: house("sonnet_strip") },
  { id: "haiku_house", label: "house numbers (Haiku)", floor: { correct: 97, scored: 100 }, value: house("haiku_strip") },
  {
    id: "sonnet_surname_close",
    label: "surname Close_Match (Sonnet)",
    floor: { correct: 95, scored: 100 },
    value: (m) => m.households.sonnet.fields.surname_close,
  },
  {
    id: "sonnet_given_close",
    label: "given name Close_Match (Sonnet)",
    floor: { correct: 95, scored: 100 },
    value: (m) => m.households.sonnet.fields.given_close,
  },
];

// ---------------------------------------------------------------------------------------------
// Baseline file

interface LookupSet {
  /** `score.py lookups()` rules, apartment rule off: must equal the Python reference. */
  python_parity: LookupScore;
  /** Runtime path, the street each carried line has. Informational (no floor). */
  runtime_carried_street: LookupScore;
  /** Runtime path, the street the key gives. Stricter. Informational (no floor). */
  runtime_key_street: LookupScore;
}

export interface BaselineFile extends Pick<Measured, "scans" | "households"> {
  schema_version: number;
  /** sha256 of each Answer_Key, keyed by path relative to the repository root (Req 14.10). */
  answer_key_hashes: Record<string, string>;
  /** Lookup-pair figures. Informational only: nothing gates on them. */
  lookups_informational: Record<ScanName, LookupSet>;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;
const isFrac = (x: unknown): x is Fraction =>
  isObj(x) && isCount(x.correct) && isCount(x.scored) && x.scored > 0 && x.correct <= x.scored;

/** Reads the baseline for comparison. Returns a reason instead of throwing. */
export async function readBaseline(file: string): Promise<{ ok: true; baseline: BaselineFile } | { ok: false; reason: string }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return { ok: false, reason: "file not found" };
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  if (!isObj(v) || v.schema_version !== BASELINE_SCHEMA_VERSION) return { ok: false, reason: "unknown schema_version" };
  if (!isObj(v.answer_key_hashes) || !Object.values(v.answer_key_hashes).every((h) => typeof h === "string")) {
    return { ok: false, reason: "answer_key_hashes missing" };
  }
  const scans = v.scans;
  const households = v.households;
  if (!isObj(scans) || !isObj(households)) return { ok: false, reason: "scans or households missing" };
  for (const n of SCAN_NAMES) {
    const c = isObj(scans[n]) ? (scans[n] as Record<string, unknown>).counts : undefined;
    if (!isObj(c) || !isCount(c.house_ok) || !isCount(c.house_entries) || c.house_entries === 0) {
      return { ok: false, reason: `scans.${n}.counts is invalid` };
    }
  }
  for (const n of HOUSEHOLD_NAMES) {
    const f = isObj(households[n]) ? (households[n] as Record<string, unknown>).fields : undefined;
    if (!isObj(f) || !HOUSEHOLD_FIELDS.every((k) => isFrac(f[k]))) {
      return { ok: false, reason: `households.${n}.fields is invalid` };
    }
  }
  return { ok: true, baseline: v as unknown as BaselineFile };
}

/** Recursively sorts object keys so the file is stable. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

/** Writes JSON with sorted keys, two-space indent and a final LF, through a temp file and a rename. */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(sortKeys(value), null, 2) + "\n");
  await rename(tmp, file);
}

// ---------------------------------------------------------------------------------------------
// Inputs

/** An input is missing, changed or cannot be converted. The message names what, ED and page included. */
export class HarnessInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessInputError";
  }
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const rel = (paths: HarnessPaths, file: string): string => path.relative(paths.repoRoot, file).split(path.sep).join("/");

async function readBytes(file: string, what: string): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch {
    throw new HarnessInputError(`cannot read ${what}: ${file}`);
  }
}

function parseJsonInput(bytes: Buffer, what: string): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new HarnessInputError(`${what} is not valid JSON`);
  }
}

function recordingFiles(paths: HarnessPaths): string[] {
  return [
    ...Object.values(SCAN_RECORDINGS).map((f) => path.join(paths.recordings, f)),
    ...Object.values(HOUSEHOLD_RECORDINGS).map((f) => path.join(paths.recordings, f)),
  ];
}

/** sha256 of every input file (keys and recordings), read now. Used before and after the run (Req 14.11). */
async function hashInputs(paths: HarnessPaths): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of [paths.houseKey, paths.householdsKey, ...recordingFiles(paths)]) {
    out[rel(paths, f)] = sha256(await readBytes(f, "input file"));
  }
  // The NYC_Boston_Key and its recordings are read when they exist (Req 14.23); they must not change either.
  for (const f of [paths.nycKey, paths.nycRecordings]) {
    if (f === undefined) continue;
    const bytes = await readFile(f).catch(() => null);
    if (bytes !== null) out[rel(paths, f)] = sha256(bytes);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Printing

const ratio = (f: Fraction): string => `${f.correct}/${f.scored} = ${f.correct / f.scored}`;

function lookupText(l: LookupScore): string {
  return (
    `pairs found ${l.found}/${l.key_pairs} (recall ${l.pair_recall}), ` +
    `addresses ${l.addresses} (all pages ${l.all_pages_found}, some page ${l.some_page_found}), ` +
    `spurious ${l.spurious_pairs}, wrong pages ${l.wrong_pages}`
  );
}

// ---------------------------------------------------------------------------------------------
// The harness

/**
 * Runs the whole harness. Returns the exit code and what was done. Throws only for a crash
 * (`main` maps it to exit code 2); a missing or changed input is an exit code 1 result.
 */
export async function runReaderHarness(opts: HarnessOptions): Promise<HarnessResult> {
  const { paths } = opts;
  const log = opts.log ?? ((line: string) => console.log(line));
  const update = opts.updateBaseline === true;
  const failures: string[] = [];
  const result: HarnessResult = { exitCode: 1, failures, baselineWritten: false, resultsWritten: false };
  const fail = (line: string): void => {
    failures.push(line);
  };

  // 1. Network block, before anything else (Req 14.2).
  const guard: NetworkGuard = installNetworkGuard({ hosts: BLOCK_ALL_HOSTS });
  const netFailures = (): string[] => {
    const hosts = [...new Set(guard.ledger.peek().map((a) => `${a.host} (via ${a.via})`))];
    return hosts.map((h) => `network attempt blocked: ${h}`);
  };
  try {
    try {
      await opts.onGuardInstalled?.();
      await run();
    } catch (e) {
      // A blocked attempt is reported by name, whatever the code did with the thrown error.
      if (guard.ledger.peek().length === 0) {
        if (e instanceof HarnessInputError || e instanceof AdapterError) {
          fail(e.message);
        } else {
          throw e;
        }
      }
    }
    const net = netFailures();
    if (net.length > 0) {
      failures.length = 0;
      for (const line of net) fail(line);
      result.baselineWritten = false;
    }
  } finally {
    guard.restore();
  }

  for (const f of failures) log(`FAILED: ${f}`);
  log(failures.length === 0 ? "RESULT: PASS" : "RESULT: FAIL");
  result.exitCode = failures.length === 0 ? 0 : 1;
  return result;

  /** Loads, validates and adapts the NYC_Boston recordings. Null when there are none (Req 14.21). */
  async function loadNycBoston(): Promise<{ key: NycBostonKey; recs: NycBostonRecordings; scans: Record<string, PageScan>; ctxOf: NycContextOf } | null> {
    if (paths.nycRecordings === undefined || paths.nycKey === undefined) return null;
    const recBytes = await readFile(paths.nycRecordings).catch(() => null);
    if (recBytes === null) return null;
    const keyBytes = await readFile(paths.nycKey).catch(() => null);
    if (keyBytes === null) {
      throw new HarnessInputError(`NYC_Boston recordings exist but the NYC_Boston_Key is missing: ${rel(paths, paths.nycKey)}`);
    }
    try {
      const key = parseNycBostonKey(keyBytes.toString("utf8"));
      const recs = parseNycBostonRecordings(recBytes.toString("utf8"), key);
      if (recs.key_sha256 !== sha256Hex(keyBytes)) {
        throw new NycBostonInputError(
          `NYC_Boston_Key ${rel(paths, paths.nycKey)} differs from the hash stored in its recordings; nothing was scored. Answer keys are never edited to make a test pass`,
        );
      }
      const scans: Record<string, PageScan> = {};
      for (const [tag, k] of Object.entries(key)) {
        const page = recs.pages[tag];
        if (page === undefined) {
          throw new NycBostonInputError(`no Recorded_Response for ED ${k.ed} page ${tag} in ${rel(paths, paths.nycRecordings)}`);
        }
        scans[tag] = adaptNycBostonPage(page, tag, k.ed);
      }
      // The interpretation context of each ED (city, Alias_Table, Known_Street_Set), read offline from committed files.
      const ctxOf = await (opts.loadNycContexts ?? loadNycContexts)(key, paths.dataRoot ?? path.join(paths.repoRoot, "data"));
      return { key, recs, scans, ctxOf };
    } catch (e) {
      if (e instanceof NycBostonInputError) throw new HarnessInputError(e.message);
      throw e;
    }
  }

  async function run(): Promise<void> {
    // 2. Answer_Key hashes against the baseline, before anything is scored (Req 14.10).
    const keyBytes = {
      [rel(paths, paths.houseKey)]: await readBytes(paths.houseKey, "Answer_Key"),
      [rel(paths, paths.householdsKey)]: await readBytes(paths.householdsKey, "Answer_Key"),
    };
    const keyHashes = Object.fromEntries(Object.entries(keyBytes).map(([k, b]) => [k, sha256(b)]));
    const read = await readBaseline(paths.baseline);
    const baseline = read.ok ? read.baseline : null;
    if (baseline !== null) {
      const changed = Object.keys(keyHashes)
        .sort()
        .filter((k) => baseline.answer_key_hashes[k] !== keyHashes[k]);
      if (changed.length > 0) {
        for (const k of changed) {
          fail(`Answer_Key ${k} differs from the hash in the baseline; nothing was scored. Answer keys are never edited to make a test pass`);
        }
        return;
      }
    } else if (!update) {
      fail(
        `baseline ${rel(paths, paths.baseline)} is unavailable (${read.ok ? "" : read.reason}); it is never created without --update-baseline. ` +
          "Hash and regression checks cannot run",
      );
    }
    const hashesBefore: Record<string, string> = { ...keyHashes };
    const KEY = parseJsonInput(keyBytes[rel(paths, paths.houseKey)], rel(paths, paths.houseKey)) as HouseNumbersKey;
    const HKEY = parseJsonInput(keyBytes[rel(paths, paths.householdsKey)], rel(paths, paths.householdsKey)) as HouseholdsKey;

    // 2b. NYC_Boston_Key and its recordings, when they exist (Req 14.19 to 14.23). A key whose hash differs from the
    // one stored in its recordings, a one-page recording, or an unconvertible one stops the run before any page is scored.
    const nyc = await loadNycBoston();
    if (nyc !== null && paths.nycKey !== undefined && paths.nycRecordings !== undefined) {
      hashesBefore[rel(paths, paths.nycKey)] = sha256(await readBytes(paths.nycKey, "NYC_Boston_Key"));
      hashesBefore[rel(paths, paths.nycRecordings)] = sha256(await readBytes(paths.nycRecordings, "NYC_Boston recordings"));
    }

    // 3. Recordings: every file and every sheet must be there before anything is scored (Req 14.12).
    const scanRecs = {} as Record<ScanName, Record<string, unknown>>;
    const hhRecs = {} as Record<HouseholdName, Record<string, unknown>>;
    const loadRec = async (file: string): Promise<Record<string, unknown> | null> => {
      const full = path.join(paths.recordings, file);
      let bytes: Buffer;
      try {
        bytes = await readFile(full);
      } catch {
        return null;
      }
      hashesBefore[rel(paths, full)] = sha256(bytes);
      const v = parseJsonInput(bytes, `recording ${file}`);
      return isObj(v) ? v : null;
    };
    const missing: string[] = [];
    const edOf = (tag: string): string => KEY[tag]?.ed ?? "(ED not in the house-number key)";
    for (const n of SCAN_NAMES) {
      const rec = await loadRec(SCAN_RECORDINGS[n]);
      scanRecs[n] = rec ?? {};
      for (const tag of Object.keys(KEY)) {
        if (rec === null) missing.push(`no Recorded_Response for ED ${edOf(tag)} page ${tag}: file ${SCAN_RECORDINGS[n]} is missing or unusable`);
        else if (rec[tag] === undefined) missing.push(`no Recorded_Response for ED ${edOf(tag)} page ${tag} in ${SCAN_RECORDINGS[n]}`);
      }
    }
    for (const n of HOUSEHOLD_NAMES) {
      const rec = await loadRec(HOUSEHOLD_RECORDINGS[n]);
      hhRecs[n] = rec ?? {};
      for (const tag of Object.keys(HKEY)) {
        if (rec === null) missing.push(`no Recorded_Response for ED ${edOf(tag)} page ${tag}: file ${HOUSEHOLD_RECORDINGS[n]} is missing or unusable`);
        else if (rec[tag] === undefined) missing.push(`no Recorded_Response for ED ${edOf(tag)} page ${tag} in ${HOUSEHOLD_RECORDINGS[n]}`);
      }
    }
    if (missing.length > 0) {
      for (const m of missing) fail(m);
      return;
    }

    const scans = {} as Record<ScanName, Record<string, PageScan>>;
    for (const n of SCAN_NAMES) {
      scans[n] = {};
      for (const tag of Object.keys(KEY)) scans[n][tag] = adaptScan(scanRecs[n][tag], { ed: KEY[tag].ed, page: tag });
    }
    const readings = {} as Record<HouseholdName, Record<string, EvalReading>>;
    for (const n of HOUSEHOLD_NAMES) {
      readings[n] = {};
      for (const tag of Object.keys(HKEY)) {
        const ref = { ed: edOf(tag), page: tag };
        const parsed = parseReadingValueForEval(adaptHousehold(hhRecs[n][tag], ref));
        if (parsed === null) throw new AdapterError(ref, "the household reading does not pass the reading parser");
        readings[n][tag] = parsed;
      }
    }

    // 3b. Score (Req 14.1, 14.3, 14.4, 5.11).
    const measured = {
      scans: {} as Measured["scans"],
      households: {} as Measured["households"],
    };
    const lookups = {} as Record<ScanName, LookupSet>;
    const houseScores = {} as Record<ScanName, ReturnType<typeof scoreHouseNumbers>>;
    const hhScores = {} as Record<HouseholdName, ReturnType<typeof scoreHouseholds>>;
    for (const n of SCAN_NAMES) {
      houseScores[n] = scoreHouseNumbers(KEY, scans[n]);
      measured.scans[n] = { counts: houseScores[n].counts };
      lookups[n] = {
        python_parity: scoreLookupsPython(KEY, scans[n], { apartmentRule: false }),
        runtime_carried_street: scoreLookupsRuntime(KEY, scans[n], { street: "carried" }),
        runtime_key_street: scoreLookupsRuntime(KEY, scans[n], { street: "key" }),
      };
    }
    for (const n of HOUSEHOLD_NAMES) {
      hhScores[n] = scoreHouseholds(HKEY, readings[n]);
      measured.households[n] = { fields: hhScores[n].fields, missed_persons: hhScores[n].missed_persons };
    }

    // 4. Floors and baseline ratios, as exact fractions (Req 14.5-14.7).
    const rows = GATED.map((g) => {
      const value = g.value(measured);
      const base = baseline === null ? null : g.value(baseline);
      const floorOk = atLeast(value, g.floor);
      const baseOk = update || base === null ? true : atLeast(value, base);
      if (!floorOk) fail(`${g.label} ${ratio(value)} is below the floor ${g.floor.correct / g.floor.scored}`);
      if (!baseOk && base !== null) fail(`${g.label} ${ratio(value)} fell below the baseline ${ratio(base)}`);
      return { g, value, base, floorOk, baseOk };
    });
    const floorsPass = rows.every((r) => r.floorOk);

    // 5. Summary lines (Req 14.13).
    const baseText = (f: Fraction | null): string => (f === null ? "none" : ratio(f));
    for (const r of rows) {
      log(
        `GATED  ${r.g.label}: ${ratio(r.value)} | floor ${r.g.floor.correct / r.g.floor.scored} | baseline ${baseText(r.base)} | ` +
          (r.floorOk && r.baseOk ? "ok" : "FAIL"),
      );
    }
    for (const n of SCAN_NAMES) {
      const c = measured.scans[n].counts;
      const b = baseline?.scans[n].counts ?? null;
      // House numbers are the GATED lines above.
      log(
        `       units [${n}]: ${ratio({ correct: c.unit_ok, scored: c.entries })} | floor none | ` +
          `baseline ${baseText(b && { correct: b.unit_ok, scored: b.entries })}`,
      );
      log(`       missed lines [${n}]: ${c.missed} | extra lines: ${c.extra}`);
    }
    for (const n of HOUSEHOLD_NAMES) {
      for (const f of HOUSEHOLD_FIELDS) {
        const gated = GATED.some((g) => g.value(measured) === measured.households[n].fields[f]);
        if (gated) continue; // printed above
        const bf = baseline?.households[n].fields[f] ?? null;
        log(`       ${f.replace("_", " ")} [${n}]: ${ratio(measured.households[n].fields[f])} | floor none | baseline ${baseText(bf)}`);
      }
    }
    const refFile = await readFile(paths.pythonReference, "utf8").then(
      (t) => parseJsonInput(Buffer.from(t), "Python reference"),
      () => null,
    );
    for (const n of SCAN_NAMES) {
      const l = lookups[n];
      const py = isObj(refFile) && isObj(refFile.scans) && isObj(refFile.scans[n]) ? (refFile.scans[n] as Record<string, unknown>).lookups : undefined;
      const same =
        isObj(py) &&
        py.addresses === l.python_parity.addresses &&
        py.all_pages_found === l.python_parity.all_pages_found &&
        py.some_page_found === l.python_parity.some_page_found &&
        py.pair_recall === l.python_parity.pair_recall &&
        py.spurious_pairs === l.python_parity.spurious_pairs &&
        py.wrong_pages === l.python_parity.wrong_pages;
      log(
        `       lookups [${n}] python-parity (informational): ${lookupText(l.python_parity)} | ` +
          (py === undefined ? "Python reference unavailable" : same ? "equals the Python reference" : "DIFFERS from the Python reference"),
      );
      log(`       lookups [${n}] runtime carried-street (informational): ${lookupText(l.runtime_carried_street)}`);
      log(`       lookups [${n}] runtime key-street (informational): ${lookupText(l.runtime_key_street)}`);
    }

    // 5a. NYC_Boston_Key: reported only, never gated, never in the baseline (Req 14.19 to 14.21, 14.24).
    let nycMeasures: NycBostonMeasures | null = null;
    if (nyc === null) {
      log("       NYC_Boston_Key: no recordings");
    } else {
      nycMeasures = scoreNycBoston(nyc.key, nyc.scans, nyc.ctxOf);
      for (const line of nycBostonSummaryLines(nycMeasures, nyc.recs, SCAN_PROMPT_VERSION)) log(line);
    }

    // 5b. Per-page result files (Req 14.13).
    const pages = [...new Set([...Object.keys(KEY), ...Object.keys(HKEY)])].sort();
    await mkdir(paths.resultsDir, { recursive: true });
    for (const tag of pages) {
      const doc: Record<string, unknown> = { page: tag, ed: edOf(tag), scans: {}, households: {} };
      if (KEY[tag] !== undefined) {
        for (const n of SCAN_NAMES) {
          const s = scoreHouseNumbers(KEY, scans[n], { tags: [tag] });
          (doc.scans as Record<string, unknown>)[n] = { counts: s.counts, wrong: s.errors };
        }
      }
      if (HKEY[tag] !== undefined) {
        for (const n of HOUSEHOLD_NAMES) {
          const s = scoreHouseholds(HKEY, readings[n], { tags: [tag] });
          (doc.households as Record<string, unknown>)[n] = { fields: s.fields, missed_persons: s.missed_persons, wrong: s.errors };
        }
      }
      await writeJsonAtomic(path.join(paths.resultsDir, `${tag}.json`), doc);
    }
    await writeJsonAtomic(path.join(paths.resultsDir, "_summary.json"), {
      measured,
      lookups_informational: lookups,
      nyc_boston: nycMeasures,
      failures: [...failures],
    });
    result.resultsWritten = true;

    // 6/7. Inputs unchanged (Req 14.11), then the baseline (Req 14.8, 14.9).
    const hashesAfter = await hashInputs(paths);
    const changed = Object.keys(hashesBefore).filter((k) => hashesBefore[k] !== hashesAfter[k]);
    for (const k of changed) fail(`input ${k} changed during the run`);

    if (update && floorsPass && failures.length === 0 && guard.ledger.peek().length === 0) {
      const file: BaselineFile = {
        schema_version: BASELINE_SCHEMA_VERSION,
        answer_key_hashes: keyHashes,
        scans: measured.scans,
        households: measured.households,
        lookups_informational: lookups,
      };
      await writeJsonAtomic(paths.baseline, file);
      result.baselineWritten = true;
      log(`baseline written: ${rel(paths, paths.baseline)}`);
    } else if (update) {
      log("baseline NOT written: every floor must pass and no check may fail");
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Command line

export interface Args {
  updateBaseline: boolean;
  root?: string;
}

export function parseArgs(argv: readonly string[]): Args | string {
  const out: Args = { updateBaseline: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--update-baseline") out.updateBaseline = true;
    else if (a === "--root") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return "--root needs a directory";
      out.root = v;
    } else return `unknown argument: ${a}. Supported: --update-baseline, --root <dir>`;
  }
  return out;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    console.error(args);
    return 2;
  }
  const repoRoot = args.root !== undefined ? path.resolve(args.root) : fileURLToPath(new URL("../../", import.meta.url));
  try {
    const result = await runReaderHarness({ paths: defaultPaths(repoRoot), updateBaseline: args.updateBaseline });
    return result.exitCode;
  } catch (e) {
    console.error(`harness crashed: ${e instanceof Error ? e.message : "unknown error"}`);
    return 2;
  }
}

// Runs only when this file is the entry point (`tsx scripts/eval-reader.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`harness crashed: ${e instanceof Error ? e.message : "unknown error"}`);
      process.exitCode = 2;
    },
  );
}
