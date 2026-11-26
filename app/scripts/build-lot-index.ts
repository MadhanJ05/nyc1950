// Lot_Index_Builder (nyc-map requirement 19, design section 16 and Data Models; task 2.3). OFFLINE and FREE: it
// reads the PLUTO_Extract only, makes no network request, no model call and reads no environment variable.
//
//     npm --prefix app run lot:build
//
// Input (repo root = parent of app/):
//   data/pluto/pluto_manhattan.json        the PLUTO_Extract (gitignored, from data/fetch_data.sh), Socrata JSON rows
// Outputs:
//   data/ref/lot_index.json                the Lot_Index (committed; copy-data.mjs copies it to app/data/)
//   tests/results/tmp/lot-index-report.json  the build report (not committed)
// The Lot_Index has sorted keys, one Lot_Key per line and no timestamp, so the same records in any order give the
// same bytes (Req 19.7). Each value is the tuple `[bbl, year, approximate, conflict, lat, lon]` (LOT_ENTRY_ORDER in
// lib/lot/lotIndex.ts): the six named fields as objects measured 4,812,334 bytes on the PLUTO_Extract, over the cap,
// and the tuple form about 2.8 MB. Above 4 MB uncompressed the builder exits 1 and writes nothing at all (Req 19.9).
//
// Every Street_Key comes from `lotKey()` of lib/lot/lotIndex.ts, i.e. the reader's `keyOf()` (Req 19.2, design N6),
// so the builder and the Lot_Route make identical keys. The builder has no normalizer of its own.
//
// Rules (Req 19.3 to 19.6):
//   house number   the first token of the address when it starts with a digit, plus a following `1/2`-style token
//                  (`22 1/2 CATHERINE STREET` -> `22 1/2`); written as PLUTO writes it (`251/2`, `15A`, `60-A`)
//   range          a first token `<a>-<b>` of digits: one Lot_Key per number of that parity from min(a,b) to max(a,b)
//                  when a and b have the same parity and differ by at most 40; else the record is `range_too_wide`
//                  (this includes a parity mismatch such as `25-00 FDR DRIVE`, which is no address range)
//   reasons        checked in the order of Req 19.6, first match wins: no_house_number, no_street_key, no_year
//                  (missing, non-integer or 0), no_position (latitude or longitude missing or not finite),
//                  range_too_wide, then duplicate_lower_priority (a record that won none of its Lot_Keys)
//   duplicates     among the records that give one Lot_Key (all with a non-zero year), the lowest BBL wins; ties on
//                  BBL (not in the extract) fall to the lower year, then lat, then lon, so the result never depends on
//                  record order. `conflict` is true when their years differ
//   approximate    year <= 1950 and divisible by 5 (years after 1950 are exact)
// A record whose BBL is not 10 digits (optionally followed by Socrata's `.00000000`) makes the build throw: the
// extract is malformed, and no reason of Req 19.6 fits.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lotEntryToTuple, lotKey, type Bbl, type LotEntry, type LotKey } from "../src/lib/lot/lotIndex";

/** One PLUTO_Extract row as Socrata returns it (strings); only these fields are read. */
export interface PlutoRecord {
  bbl?: unknown;
  address?: unknown;
  yearbuilt?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  [field: string]: unknown;
}

export const DROP_REASONS = [
  "no_house_number",
  "no_street_key",
  "no_year",
  "no_position",
  "range_too_wide",
  "duplicate_lower_priority",
] as const;
export type DropReason = (typeof DROP_REASONS)[number];

export const MAX_RANGE_SPAN = 40;
export const MAX_INDEX_BYTES = 4 * 1024 * 1024;

export interface DroppedRecord {
  bbl: Bbl;
  address: string;
  reason: DropReason;
}

export interface LotIndexReport {
  input_count: number;
  /** Records that got at least one Lot_Key. `written_records + sum(reasons)` equals `input_count`. */
  written_records: number;
  reasons: Record<DropReason, number>;
  /** Lot_Keys in the Lot_Index. */
  entries: number;
  /** Distinct BBLs in the Lot_Index: the number of Lot_Points (Req 19.12). */
  distinct_bbls: number;
  /** Records whose address was a range that was expanded, and the Lot_Keys those ranges gave. */
  ranges_expanded: { records: number; keys: number };
  /** Lot_Keys with `conflict` true, and their distinct BBLs. */
  conflicts: { keys: number; lots: number };
  /** Post_1950_Buildings: Lot_Keys with year > 1950 and conflict false, and their distinct BBLs. */
  post_1950_buildings: { keys: number; lots: number };
  /** Approximate_Years: Lot_Keys with `approximate` true, and their distinct BBLs. */
  approximate_years: { keys: number; lots: number };
  /** Size of the serialized Lot_Index in bytes (UTF-8). Filled by `serialize`/`run`. */
  bytes: number;
  /** Every record without a Lot_Key, with its one reason (Req 19.6), sorted by BBL then address. */
  dropped: DroppedRecord[];
}

export interface BuildResult {
  index: Record<LotKey, LotEntry>;
  report: LotIndexReport;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** `1004780007.00000000` or `1004780007` -> `1004780007`. Throws for anything else. */
export function parseBbl(v: unknown): Bbl {
  const m = /^(\d{10})(?:\.0*)?$/.exec(str(v).trim());
  if (!m) throw new Error(`build-lot-index: malformed BBL ${JSON.stringify(v)}`);
  return m[1];
}

function parseYear(v: unknown): number | null {
  const s = str(v).trim();
  if (!/^\d+$/.test(s)) return null;
  const y = Number(s);
  return Number.isSafeInteger(y) && y > 0 ? y : null;
}

function parseCoord(v: unknown): number | null {
  const s = str(v).trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export const isApproximateYear = (year: number): boolean => year <= 1950 && year % 5 === 0;

type Parsed =
  | { ok: true; houses: string[]; street: string; range: boolean }
  | { ok: false; reason: "no_house_number" | "no_street_key" | "range_too_wide" };

/**
 * Split a PLUTO address into its house number(s) and street. Returns the house numbers in Lot_Key form for the
 * keys, or the reason the address gives none. `range_too_wide` is returned only once house and street are usable,
 * so the earlier reasons of Req 19.6 win.
 */
export function parseAddress(address: string): Parsed {
  const tokens = address.trim().split(/\s+/).filter((t) => t !== "");
  if (tokens.length === 0 || !/^[0-9]/.test(tokens[0]) || tokens[0].includes("|")) {
    return { ok: false, reason: "no_house_number" };
  }
  let houseTokens = 1;
  if (tokens.length > 2 && /^\d+\/\d+$/.test(tokens[1])) houseTokens = 2;
  const house = tokens.slice(0, houseTokens).join(" ");
  const street = tokens.slice(houseTokens).join(" ");
  // The street must give a Street_Key; any house number with a digit does, so this tests the street alone.
  if (street === "" || lotKey(house, street) === null) return { ok: false, reason: "no_street_key" };
  const range = houseTokens === 1 ? /^(\d+)-(\d+)$/.exec(house) : null;
  if (!range) return { ok: true, houses: [house], street, range: false };
  const a = Number(range[1]);
  const b = Number(range[2]);
  if (a % 2 !== b % 2 || Math.abs(a - b) > MAX_RANGE_SPAN) return { ok: false, reason: "range_too_wide" };
  const houses: string[] = [];
  for (let n = Math.min(a, b); n <= Math.max(a, b); n += 2) houses.push(String(n));
  return { ok: true, houses, street, range: true };
}

interface Candidate {
  rec: number;
  bbl: Bbl;
  year: number;
  lat: number;
  lon: number;
}

/** True when `a` beats `b` for one Lot_Key: lower BBL, then lower year, lat, lon. */
const beats = (a: Candidate, b: Candidate): boolean =>
  a.bbl !== b.bbl ? a.bbl < b.bbl : a.year !== b.year ? a.year < b.year : a.lat !== b.lat ? a.lat < b.lat : a.lon < b.lon;

const emptyReasons = (): Record<DropReason, number> =>
  Object.fromEntries(DROP_REASONS.map((r) => [r, 0])) as Record<DropReason, number>;

/** Pure core: the Lot_Index and its report from PLUTO records. Total over its input (Req 19.6). */
export function buildLotIndex(records: readonly PlutoRecord[]): BuildResult {
  const reasons = emptyReasons();
  const dropped: DroppedRecord[] = [];
  const candidates = new Map<LotKey, Candidate[]>();
  const keysOfRecord: LotKey[][] = [];
  const rangeRecords = new Set<number>();

  records.forEach((r, i) => {
    const bbl = parseBbl(r.bbl);
    const address = str(r.address);
    const drop = (reason: DropReason) => {
      reasons[reason] += 1;
      dropped.push({ bbl, address, reason });
      keysOfRecord[i] = [];
    };
    const parsed = parseAddress(address);
    if (!parsed.ok && parsed.reason !== "range_too_wide") return drop(parsed.reason);
    const year = parseYear(r.yearbuilt);
    if (year === null) return drop("no_year");
    const lat = parseCoord(r.latitude);
    const lon = parseCoord(r.longitude);
    if (lat === null || lon === null) return drop("no_position");
    if (!parsed.ok) return drop(parsed.reason);
    const keys = [...new Set(parsed.houses.map((h) => lotKey(h, parsed.street) as LotKey))];
    keysOfRecord[i] = keys;
    if (parsed.range) rangeRecords.add(i);
    for (const key of keys) {
      const list = candidates.get(key);
      const c = { rec: i, bbl, year, lat, lon };
      if (list) list.push(c);
      else candidates.set(key, [c]);
    }
  });

  const index: Record<LotKey, LotEntry> = {};
  const won = new Set<number>();
  for (const key of [...candidates.keys()].sort(cmp)) {
    const list = candidates.get(key) as Candidate[];
    let best = list[0];
    for (const c of list) if (beats(c, best)) best = c;
    const conflict = list.some((c) => c.year !== best.year);
    index[key] = {
      bbl: best.bbl,
      year: best.year,
      approximate: isApproximateYear(best.year),
      conflict,
      lat: best.lat,
      lon: best.lon,
    };
    won.add(best.rec);
  }

  let written = 0;
  let rangeKeys = 0;
  let rangeRecs = 0;
  records.forEach((r, i) => {
    if (keysOfRecord[i].length === 0) return;
    if (won.has(i)) {
      written += 1;
      if (rangeRecords.has(i)) {
        rangeRecs += 1;
        rangeKeys += keysOfRecord[i].filter((k) => index[k].bbl === parseBbl(r.bbl)).length;
      }
      return;
    }
    reasons.duplicate_lower_priority += 1;
    dropped.push({ bbl: parseBbl(r.bbl), address: str(r.address), reason: "duplicate_lower_priority" });
  });

  const entries = Object.values(index);
  const count = (pred: (e: LotEntry) => boolean) => {
    const hit = entries.filter(pred);
    return { keys: hit.length, lots: new Set(hit.map((e) => e.bbl)).size };
  };
  dropped.sort((a, b) => cmp(a.bbl, b.bbl) || cmp(a.address, b.address) || cmp(a.reason, b.reason));

  const report: LotIndexReport = {
    input_count: records.length,
    written_records: written,
    reasons,
    entries: entries.length,
    distinct_bbls: new Set(entries.map((e) => e.bbl)).size,
    ranges_expanded: { records: rangeRecs, keys: rangeKeys },
    conflicts: count((e) => e.conflict),
    post_1950_buildings: count((e) => e.year > 1950 && !e.conflict),
    approximate_years: count((e) => e.approximate),
    bytes: 0,
    dropped,
  };
  report.bytes = Buffer.byteLength(serializeLotIndex(index), "utf8");
  return { index, report };
}

/**
 * Sorted keys, one Lot_Key per line, trailing newline, no timestamp. Each value is the on-disk tuple
 * `[bbl, year, approximate, conflict, lat, lon]` (LOT_ENTRY_ORDER; exactly the six Lot_Entry fields, Req 19.3),
 * which keeps the Manhattan index under the 4 MB cap; `parseLotIndex` expands it back into LotEntry objects.
 */
export function serializeLotIndex(index: Readonly<Record<LotKey, LotEntry>>): string {
  const keys = Object.keys(index).sort(cmp);
  if (keys.length === 0) return "{}\n";
  const lines = keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(lotEntryToTuple(index[k]))}`);
  return `{\n${lines.join(",\n")}\n}\n`;
}

// ---------- I/O ----------

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export interface Paths {
  pluto: string;
  index: string;
  report: string;
}

export const DEFAULT_PATHS: Paths = {
  pluto: path.join(REPO_ROOT, "data", "pluto", "pluto_manhattan.json"),
  index: path.join(REPO_ROOT, "data", "ref", "lot_index.json"),
  report: path.join(REPO_ROOT, "tests", "results", "tmp", "lot-index-report.json"),
};

export interface RunResult {
  ok: boolean;
  report: LotIndexReport;
  written: string[];
}

/** Build and write. Writes nothing (neither the Lot_Index nor the report) when the index exceeds `maxBytes`. */
export function run(paths: Paths = DEFAULT_PATHS, maxBytes: number = MAX_INDEX_BYTES): RunResult {
  const raw = JSON.parse(readFileSync(paths.pluto, "utf8")) as unknown;
  if (!Array.isArray(raw)) throw new Error("build-lot-index: the PLUTO_Extract is not a JSON array");
  const { index, report } = buildLotIndex(raw as PlutoRecord[]);
  const json = serializeLotIndex(index);
  if (report.bytes > maxBytes) return { ok: false, report, written: [] };
  mkdirSync(path.dirname(paths.index), { recursive: true });
  writeFileSync(paths.index, json);
  mkdirSync(path.dirname(paths.report), { recursive: true });
  writeFileSync(paths.report, `${JSON.stringify(report, null, 2)}\n`);
  return { ok: true, report, written: [paths.index, paths.report] };
}

export function main(): number {
  const { ok, report, written } = run();
  if (!ok) {
    console.error(`build-lot-index: Lot_Index is ${report.bytes} bytes, over the ${MAX_INDEX_BYTES} byte limit. Nothing written.`);
    return 1;
  }
  const r = report.reasons;
  console.log(
    `build-lot-index: ${report.input_count} records -> ${report.entries} Lot_Keys, ${report.distinct_bbls} lots, ${report.bytes} bytes`,
  );
  console.log(`  dropped: ${DROP_REASONS.map((k) => `${k} ${r[k]}`).join(", ")}`);
  console.log(
    `  post-1950 ${report.post_1950_buildings.keys} keys / ${report.post_1950_buildings.lots} lots, ` +
      `approximate ${report.approximate_years.keys} keys / ${report.approximate_years.lots} lots, ` +
      `conflicts ${report.conflicts.keys} keys`,
  );
  for (const w of written) console.log(`wrote ${path.relative(REPO_ROOT, w)}`);
  return 0;
}

// Runs only when this file is the entry point (`tsx scripts/build-lot-index.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
