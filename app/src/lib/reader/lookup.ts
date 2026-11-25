// Lookup orchestration: the Lookup store, progress, the outcome, the read plan and the result.
// Spec: .kiro/specs/page-reader/design.md, sections 1 ("Why the Lookup state is cache-backed") and 10;
// requirements 1.3, 1.4, 3.8, 6.5-6.8, 7.12, 8.2, 9.1-9.4, 9.6, 9.8, 18.2, 18.12.
//
// Everything derived is recomputed from the store: the Lookup record, the cached Page_Scans, the attempt
// hash and the counter hash. Progress, the current ED, the Line_Matches and the outcome are pure functions
// of those inputs, so any request can be retried and a lookup that was interrupted never pays twice.
//
// Store keys (all under `rd:v1:`, 24 h TTL):
//   rd:v1:lk:<id>      JSON LookupRecord
//   rd:v1:lk:<id>:n    hash of integers: `pages`, `calls` (Lookup_Caps, task 8) and the stop flags below
//   rd:v1:lk:<id>:att  hash of failed attempts `<kind>:<file>` (key function lives in pageOps.ts)
//
// This file reads no environment variable, makes no model call and no S3 request.

import { randomBytes } from "node:crypto";
import { normalize } from "../resolver/streetKey";
import type { KvStore, PageRef, ReaderCache } from "./cache";
import { DEFAULT_MAX_PAGES, REPORT_LINK } from "./config";
import { buildSearchReport, nearbyOf } from "./searchReport";
import {
  EMPTY_SUPPRESSIONS,
  buildEvidence,
  headerCropUrl,
  headerSuppressionKey,
  suppressionKey,
  validEvidence,
  type SuppressionSet,
} from "./evidence";
import { EMPTY_ALIASES, findLineMatches, interpretPages, type AliasIndex, type PageSlot } from "./match";
import { calibratedGeometry } from "./lineGeometry";
import type { Page, PageIndex } from "./pageIndex";
import { LOOKUP_TTL_SEC, MAX_ATTEMPTS, lookupAttemptsKey } from "./pageOps";
import { selectPersons } from "./read";
import type { KnownStreetSet } from "./streets";
import type {
  CoveredLines,
  EdProgress,
  HouseholdReading,
  InterpretContext,
  LineMatch,
  LineSegment,
  LineStatus,
  LookupOutcome,
  LookupRecord,
  LookupRequest,
  LookupResult,
  LookupStarted,
  MatchOut,
  Notice,
  PageHeader,
  PageGeometry,
  PageScan,
  PersonOut,
  Progress,
  ScanEntry,
  SegmentOut,
} from "./types";
import { canonicalStreet } from "./validate";

export { LOOKUP_TTL_SEC, lookupAttemptsKey };

/** At most this many Pages are scanned per scan request (Req 6.1). */
export const SCAN_BATCH = 16;
/** At most this many Pages are read per Lookup, cached Pages included (Req 7.12). */
export const MAX_READ_PLAN_PAGES = 8;

// ---------- Lookup store ----------

/** A Lookup_Id is 128 random bits as base64url: 22 characters. */
const LOOKUP_ID_RE = /^[A-Za-z0-9_-]{22}$/;

export const lookupKey = (id: string): string => `rd:v1:lk:${id}`;
export const lookupCountersKey = (id: string): string => `rd:v1:lk:${id}:n`;

/** A fresh Lookup_Id. */
export const randomLookupId = (): string => randomBytes(16).toString("base64url");

export const isLookupId = (id: unknown): id is string => typeof id === "string" && LOOKUP_ID_RE.test(id);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Shape check of a stored Lookup record. A stored value that fails it is treated as unknown. */
export function isLookupRecord(v: unknown): v is LookupRecord {
  if (!isRecord(v) || v.v !== 1 || !isLookupId(v.id) || typeof v.created_ms !== "number") return false;
  const r = v.request;
  if (
    !isRecord(r) ||
    typeof r.house_number !== "string" ||
    typeof r.street !== "string" ||
    (r.city !== "manhattan" && r.city !== "boston") ||
    !isStringArray(r.eds)
  ) {
    return false;
  }
  const k = v.street_key;
  if (!isRecord(k) || typeof k.dir !== "string" || typeof k.core !== "string" || typeof k.type !== "string") {
    return false;
  }
  if (!Array.isArray(v.eds)) return false;
  return v.eds.every(
    (e) =>
      isRecord(e) &&
      typeof e.ed === "string" &&
      Array.isArray(e.pages) &&
      e.pages.every((p) => isRecord(p) && typeof p.file === "string" && Number.isInteger(p.image_index)),
  );
}

/** The stored Lookup, or null when the id was never issued, has expired, or holds a damaged value. */
export async function loadLookup(store: KvStore, id: unknown): Promise<LookupRecord | null> {
  if (!isLookupId(id)) return null;
  let text: string | null;
  try {
    text = await store.get(lookupKey(id));
  } catch {
    return null;
  }
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    return isLookupRecord(v) && v.id === id ? v : null;
  } catch {
    return null;
  }
}

export interface StartLookupDeps {
  store: KvStore;
  pageIndex: PageIndex;
  now: () => number;
  randomId?: () => string;
  /** The effective page cap reported with the Lookup (Req 23.6). Defaults to the committed default. */
  pageCap?: number;
}

/**
 * The Lookup record of a request that has already passed `validateLookupRequest`. Pure: nothing is stored, no S3
 * request, no model call. `startLookup` stores it; `admitLookup` (lookupLimit.ts) judges it before it is stored.
 */
export function buildLookupRecord(request: LookupRequest, deps: Pick<StartLookupDeps, "pageIndex" | "now" | "randomId">): LookupRecord {
  const street_key = normalize(canonicalStreet(request.street));
  if (street_key === null) throw new Error("startLookup: street has no Street_Key (validate first)");
  const id = (deps.randomId ?? randomLookupId)();
  if (!isLookupId(id)) throw new Error("startLookup: randomId must return 22 base64url characters");
  return {
    v: 1,
    id,
    created_ms: deps.now(),
    request: {
      house_number: request.house_number,
      street: request.street,
      city: request.city,
      eds: [...request.eds],
      ...(request.places !== undefined ? { places: [...request.places] } : {}),
    },
    street_key,
    eds: request.eds.map((ed) => ({
      ed,
      pages: deps.pageIndex.pages(request.city, ed).map((p) => ({ file: p.file, image_index: p.image_index })),
    })),
  };
}

/**
 * Creates the Lookup record for a request that has already passed `validateLookupRequest` and stores it for
 * 24 h. Makes no S3 request and no model call (Req 1.3). The response lists the candidate EDs in request
 * order with their Pages from image index 1, and the first scan batch (the first 16 Pages of the first ED).
 * Throws when the store cannot be written: no Lookup_Id is issued without a stored record.
 */
export async function startLookup(
  request: LookupRequest,
  deps: StartLookupDeps,
): Promise<{ record: LookupRecord; started: LookupStarted }> {
  const record = buildLookupRecord(request, deps);
  const id = record.id;
  await deps.store.set(lookupKey(id), JSON.stringify(record), LOOKUP_TTL_SEC);
  const first = progress(record, emptyInputs());
  const started: LookupStarted = {
    lookup_id: id,
    total_pages: record.eds.reduce((n, e) => n + e.pages.length, 0),
    page_cap: deps.pageCap ?? DEFAULT_MAX_PAGES,
    eds: record.eds.map((e) => ({ ed: e.ed, page_count: e.pages.length, pages: e.pages.map((p) => p.file) })),
    next: first.next,
  };
  return { record, started };
}

// ---------- counters and stops ----------

/** Why a lookup cannot scan any more. `unavailable` means no model client is configured. */
export type LookupStop = "budget" | "cap_pages" | "cap_calls" | "unavailable";

/**
 * The counter hash of one Lookup (`rd:v1:lk:<id>:n`). `pages` and `calls` are the Lookup_Caps counters that
 * task 8 maintains. The three stop fields are integer flags written with `HINCRBY` (a flag is set when it is
 * above 0), because KvStore has no string hash write: `budget_stop`, `cap_pages_stop`, `cap_calls_stop`.
 */
export interface LookupCounters {
  pages: number;
  calls: number;
  budget_stop: boolean;
  cap_pages_stop: boolean;
  cap_calls_stop: boolean;
}

const toInt = (v: string | undefined): number => {
  if (v === undefined) return 0;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

export function parseCounters(hash: Readonly<Record<string, string>>): LookupCounters {
  return {
    pages: toInt(hash.pages),
    calls: toInt(hash.calls),
    budget_stop: toInt(hash.budget_stop) > 0,
    cap_pages_stop: toInt(hash.cap_pages_stop) > 0,
    cap_calls_stop: toInt(hash.cap_calls_stop) > 0,
  };
}

export const EMPTY_COUNTERS: LookupCounters = parseCounters({});

/** Counters of a Lookup. An unreadable or missing hash reads as all zero. */
export async function readCounters(store: KvStore, id: string): Promise<LookupCounters> {
  try {
    return parseCounters(await store.hgetall(lookupCountersKey(id)));
  } catch {
    return EMPTY_COUNTERS;
  }
}

/** Records that a lookup was stopped by the budget or a cap. Sticky for the life of the Lookup. */
export async function markStop(store: KvStore, id: string, stop: Exclude<LookupStop, "unavailable">): Promise<void> {
  const field = stop === "budget" ? "budget_stop" : stop === "cap_pages" ? "cap_pages_stop" : "cap_calls_stop";
  await store.hincrBy(lookupCountersKey(id), field, 1, LOOKUP_TTL_SEC);
}

/** The stop recorded in the counters, if any. The budget wins over the caps. */
export function stopFromCounters(c: LookupCounters): LookupStop | null {
  if (c.budget_stop) return "budget";
  if (c.cap_pages_stop) return "cap_pages";
  if (c.cap_calls_stop) return "cap_calls";
  return null;
}

/** The response notice that names a stop (Req 11.4, 11.6, 12.6). */
export function stopNotice(stop: LookupStop | null): Notice | null {
  switch (stop) {
    case "budget":
      return "budget_exhausted";
    case "cap_pages":
    case "cap_calls":
      return stop;
    case "unavailable":
      return "reader_unavailable";
    case null:
      return null;
  }
}

// ---------- inputs ----------

const pageId = (ed: string, file: string): string => `${ed}|${file}`;

/** Everything progress is derived from, apart from the Lookup record itself. */
export interface LookupInputs {
  /** Cached Page_Scans of the lookup's Pages, by `<ed>|<file>`. */
  scans: ReadonlyMap<string, PageScan>;
  /** The attempt hash: `<kind>:<file>` to the failed-attempt count, as strings. */
  attempts: Readonly<Record<string, string>>;
  counters: LookupCounters;
}

export function emptyInputs(): LookupInputs {
  return { scans: new Map(), attempts: {}, counters: EMPTY_COUNTERS };
}

/** One MGET for every Page's scan, plus the attempt and counter hashes. Store errors read as empty. */
export async function loadLookupInputs(
  record: LookupRecord,
  deps: { cache: ReaderCache; store: KvStore },
): Promise<LookupInputs> {
  const refs: PageRef[] = record.eds.flatMap((e) => e.pages.map((p) => ({ ed: e.ed, file: p.file })));
  const [scans, attempts, counters] = await Promise.all([
    deps.cache.getScans(refs),
    deps.store.hgetall(lookupAttemptsKey(record.id)).catch((): Record<string, string> => ({})),
    readCounters(deps.store, record.id),
  ]);
  const map = new Map<string, PageScan>();
  refs.forEach((r, i) => {
    const s = scans[i];
    if (s) map.set(pageId(r.ed, r.file), s);
  });
  return { scans: map, attempts, counters };
}

// ---------- progress ----------

export type UncheckedStatus = "fetch_failed" | "scan_failed" | "unscanned";
export interface UncheckedPage {
  ed: string;
  file: string;
  status: UncheckedStatus;
}

export interface ProgressState {
  /** The wire object returned with every scan response (Req 6.8). */
  progress: Progress;
  /** The first <=16 unscanned Pages of the current ED, or null when the scan is finished. */
  next: { ed: string; pages: string[] } | null;
  /** Line_Matches of the EDs in scope, in ED order then image order. */
  matches: LineMatch[];
  /** Candidate EDs the scan has reached, in request order: up to and including the current or finishing ED. */
  scope: string[];
  /** The stop in force, if any. */
  stop: LookupStop | null;
  /** Pages of the EDs in scope that have no Page_Scan. */
  unchecked: UncheckedPage[];
  /** True when any Page of any candidate ED has a Page_Scan. */
  anyScanned: boolean;
  /**
   * The interpreted Scan_Entries (after the Unit_Split and the Apartment_Rule) of each scanned Page of the EDs in scope,
   * by `<ed>|<file>`. The source of `SegmentOut.units` (experience Req 9.1). Not part of any response.
   */
  entries: ReadonlyMap<string, readonly ScanEntry[]>;
}

export function slotState(ed: string, file: string, inputs: Pick<LookupInputs, "scans" | "attempts">): "scanned" | "fetch_failed" | "scan_failed" | "unscanned" {
  if (inputs.scans.has(pageId(ed, file))) return "scanned";
  if (toInt(inputs.attempts[`f:${file}`]) >= MAX_ATTEMPTS) return "fetch_failed";
  if (toInt(inputs.attempts[`s:${file}`]) >= MAX_ATTEMPTS) return "scan_failed";
  return "unscanned";
}

/**
 * Progress of a Lookup (requirements 1.4, 6.5-6.8). Pure.
 *
 * Every Page of every ED has one state: `scanned` (a cached Page_Scan), `fetch_failed` or `scan_failed`
 * (2 failed attempts in the ledger) or `unscanned`. An ED is complete when no Page is `unscanned`. The scan
 * walks the EDs in request order:
 *   - an ED that is not complete is the current ED, unless a stop is in force, which finishes the scan
 *     (nothing more can be scanned);
 *   - a complete ED with at least one Line_Match finishes the scan, so later EDs are never offered (Req 6.6);
 *   - a complete ED with none moves on to the next ED (Req 6.7);
 *   - when every ED is complete the scan is finished.
 * `next` therefore never names a Page of a later ED before the current ED is complete (Req 1.4).
 * `opts.stop` overrides the stop stored in the counters (a handler passes the stop it just saw).
 * `opts.known` holds the Known_Street_Set of each ED in scope (`null` or absent: no Street_Snap for that ED, requirement
 * 22.10). A snap moves a matching line to `street_snapped` and so can end the scan earlier, which is why every caller
 * of `progress` in one request passes the same sets.
 */
export function progress(
  record: LookupRecord,
  inputs: LookupInputs,
  aliases: AliasIndex = EMPTY_ALIASES,
  opts: { stop?: LookupStop | null; known?: KnownStreetSets } = {},
): ProgressState {
  const stop = opts.stop !== undefined ? opts.stop : stopFromCounters(inputs.counters);
  const request = record.request;
  // Steps 5 and 6 (Street_Continuity, Street_Snap) run at read time on a copy of the cached scan (design 19.3). The
  // Known_Street_Set is per ED; an ED without one is not snapped.
  const ctxOf = (ed: string): InterpretContext => ({ city: request.city, aliases, known: opts.known?.get(ed) ?? null });

  const eds = record.eds.map((e) => {
    const slots: PageSlot[] = e.pages.map((p) => {
      const state = slotState(e.ed, p.file, inputs);
      const base = { file: p.file, image_index: p.image_index };
      if (state === "scanned") {
        return { state, ...base, scan: inputs.scans.get(pageId(e.ed, p.file))! };
      }
      return { state, ...base };
    });
    return { ed: e.ed, slots };
  });

  const edProgress: EdProgress[] = eds.map(({ ed, slots }) => ({
    ed,
    page_total: slots.length,
    scanned: slots.filter((s) => s.state === "scanned").length,
    complete: slots.every((s) => s.state !== "unscanned"),
    failed: slots.flatMap((s) =>
      s.state === "fetch_failed" || s.state === "scan_failed" ? [{ file: s.file, status: s.state }] : [],
    ),
  }));

  const matches: LineMatch[] = [];
  const scope: string[] = [];
  const unchecked: UncheckedPage[] = [];
  const entries = new Map<string, readonly ScanEntry[]>();
  let finished = false;
  let next: ProgressState["next"] = null;
  let currentEd: string | null = null;
  let ended = false;

  for (const { ed, slots } of eds) {
    scope.push(ed);
    // interpretPages is carryForward plus the interpreted entries: the lines, and so the matches, are the same.
    const interpreted = interpretPages(slots, ctxOf(ed));
    for (const page of interpreted) entries.set(pageId(ed, page.file), page.entries);
    const found = findLineMatches(ed, interpreted.map(({ entries: _entries, ...page }) => page), request, aliases);
    matches.push(...found);
    for (const s of slots) {
      if (s.state !== "scanned") unchecked.push({ ed, file: s.file, status: s.state });
    }
    const unscanned = slots.filter((s) => s.state === "unscanned");
    if (unscanned.length > 0) {
      if (stop !== null) {
        finished = true;
      } else {
        currentEd = ed;
        next = { ed, pages: unscanned.slice(0, SCAN_BATCH).map((s) => s.file) };
      }
      ended = true;
      break;
    }
    if (found.length > 0) {
      finished = true;
      ended = true;
      break;
    }
  }
  if (!ended) finished = true; // every ED is complete with no Line_Match (Req 6.7)

  return {
    progress: { eds: edProgress, matches_found: matches.length, current_ed: currentEd, finished },
    next,
    matches,
    scope,
    stop,
    unchecked,
    anyScanned: inputs.scans.size > 0,
    entries,
  };
}

// ---------- outcome ----------

/**
 * The EDs of the Lookup that have at least one scanned Page, in request order: the EDs whose lines can be interpreted,
 * hence the EDs whose Known_Street_Set `progress` can use. An ED with no scanned Page needs no set (and no load, and no
 * `street_names_unavailable` log).
 */
export function scannedEds(record: LookupRecord, inputs: Pick<LookupInputs, "scans">): string[] {
  return record.eds.filter((e) => e.pages.some((p) => inputs.scans.has(pageId(e.ed, p.file)))).map((e) => e.ed);
}

/** The Known_Street_Set of each ED in scope, by ED id. `null`: the set could not be loaded (no snap). */
export type KnownStreetSets = ReadonlyMap<string, KnownStreetSet | null>;

export interface OutcomeFacts {
  matches: readonly Pick<LineMatch, "match_strength">[];
  /** The scan is finished (Req 6.6, 6.7, or a stop). */
  finished: boolean;
  stop: LookupStop | null;
  /** Any Page of any candidate ED has a Page_Scan. */
  anyScanned: boolean;
  /** Any Page of the EDs in scope is failed or unscanned. */
  anyUnchecked: boolean;
}

/**
 * The single outcome of a Lookup, by the first rule that applies (Req 9.1):
 * `found`, `found_unconfirmed`, `budget_exhausted`, `partial`, `not_found`.
 * A lookup that is not finished, or has a Page that was not read, is never `not_found`: it is `partial`
 * (zero-choice lookup, Req 24.3; it replaces the former outcome).
 */
export function outcome(f: OutcomeFacts): LookupOutcome {
  if (f.matches.some((m) => m.match_strength === "exact")) return "found";
  if (f.matches.length > 0) return "found_unconfirmed";
  if (f.stop === "budget" && !f.anyScanned) return "budget_exhausted";
  if (f.anyUnchecked || !f.finished) return "partial";
  return "not_found";
}

/**
 * Fixed message per outcome. Only `not_found` says that the address was not found on the census pages
 * (Req 3.8, 9.2); `partial` and `budget_exhausted` never claim the address is absent (Req 9.3).
 */
export const OUTCOME_MESSAGES: Readonly<Record<LookupOutcome, string>> = Object.freeze({
  found: "This address appears on the 1950 census pages.",
  found_unconfirmed:
    "Possible match: the house number appears on the census page, but the street name could not be read on the page.",
  budget_exhausted: "Today's reading limit has been reached, so no census pages were checked. Please try again tomorrow.",
  partial:
    "Not every census page could be read, so this search is partial. The address may be listed on a page that was not read.",
  not_found: "We read all the pages and did not find this address.",
});

// ---------- read plan ----------

export interface PlanPage {
  ed: string;
  file: string;
  image_index: number;
}

/**
 * The Pages whose households are read (Req 7.12): the distinct Pages of all Line_Matches in candidate-ED
 * order, then image order. The first 8 make the plan; cached Pages count toward the 8.
 */
export function readPlan(
  matches: readonly LineMatch[],
  edOrder: readonly string[],
  max = MAX_READ_PLAN_PAGES,
): PlanPage[] {
  const seen = new Map<string, PlanPage>();
  for (const m of matches) {
    for (const s of m.segments) {
      const id = pageId(m.ed, s.file);
      if (!seen.has(id)) seen.set(id, { ed: m.ed, file: s.file, image_index: s.image_index });
    }
  }
  const rank = (ed: string): number => {
    const i = edOrder.indexOf(ed);
    return i < 0 ? edOrder.length : i;
  };
  return [...seen.values()]
    .sort((a, b) => rank(a.ed) - rank(b.ed) || a.image_index - b.image_index)
    .slice(0, max);
}

/**
 * The Pages whose households are read once the scan has finished: the Line_Match Pages (Req 7.12), or, with no
 * Line_Match, the at most 4 Pages of the Nearby_Households (Req 25.6). Pure.
 */
export function planOf(
  record: LookupRecord,
  inputs: Pick<LookupInputs, "scans" | "attempts">,
  state: Pick<ProgressState, "matches" | "progress">,
  aliases: AliasIndex = EMPTY_ALIASES,
  known?: KnownStreetSets,
): PlanPage[] {
  if (!state.progress.finished) return [];
  if (state.matches.length > 0) return readPlan(state.matches, record.request.eds);
  return nearbyOf(record, inputs, aliases, known).plan;
}

// ---------- result assembly ----------

/**
 * What is known about one Page of the read plan. This is the per-page payload that a segment is built from.
 * `header` is the cached Page_Header (Req 18.12); it never influences a segment's status.
 */
export interface PageRead {
  page: Page | undefined;
  reading: HouseholdReading | null;
  /** The cached header of the Page, or null (not read, failed or refused). */
  header?: PageHeader | null;
  /**
   * The cached Page_Geometry of the Page (no S3 request), or null/absent when it is missing or invalid. The Evidence
   * of the Page's people then uses the Calibrated_Geometry and says `calibrated` (Req 19.12).
   */
  geometry?: PageGeometry | null;
  /** Two failed read attempts or two failed fetch attempts: the reading will not arrive in this lookup. */
  failed: boolean;
  /**
   * The lines the reading covered, when they differ from the Household_Crop (a Fixture_Mode Household_Fixture).
   * Absent: a live reading, one call over the Household_Crop, lines 1 to 30.
   */
  covered?: CoveredLines;
}

/** The Household_Crop reads lines 1 to 30 of a Page (page-reader glossary, `BOX_TOP`). */
export const HOUSEHOLD_CROP_COVERAGE: Readonly<CoveredLines> = [1, 30];

/**
 * Where the coverage of a cached Household_Reading comes from, when it is not the Household_Crop. Only Fixture_Mode
 * binds one; `undefined` for a Page means the Household_Crop lines. Never consulted for a Page without a reading.
 */
export type ReadingCoverageSource = (page: PageRef) => Promise<CoveredLines | undefined>;

export interface AssembleContext {
  suppressions: SuppressionSet;
  /** Called for each person dropped because the Evidence check failed (Req 8.2). Carries no person data. */
  onEvidenceInvalid?: (info: { ed: string; file: string; line: number }) => void;
}

/**
 * The Written_Units of a segment (experience Req 9.1, 9.5): `{ line, unit }` for each line of the segment whose interpreted
 * Scan_Entry has a non-empty unit (blank after trimming counts as empty, as in the Apartment_Rule), in line order, minus
 * the suppressed lines. The unit is returned exactly as stored.
 */
function segmentUnits(
  seg: LineSegment,
  entries: readonly ScanEntry[] | undefined,
  suppressed: readonly number[],
): SegmentOut["units"] {
  const units: SegmentOut["units"] = [];
  for (const e of entries ?? []) {
    if (e.line < seg.first_line || e.line > seg.last_line) continue;
    if (e.unit.trim() === "" || suppressed.includes(e.line)) continue;
    units.push({ line: e.line, unit: e.unit });
  }
  return units.sort((a, b) => a.line - b.line);
}

export function buildSegment(
  ed: string,
  seg: LineSegment,
  plan: ReadonlySet<string>,
  pr: PageRead | undefined,
  ctx: AssembleContext,
  entries: readonly ScanEntry[] | undefined,
): SegmentOut {
  const suppressed_lines: number[] = [];
  for (let line = seg.first_line; line <= seg.last_line; line++) {
    if (ctx.suppressions.has(suppressionKey(ed, seg.file, line))) suppressed_lines.push(line);
  }
  // Additive fields (Req 9): the Written_Units and the Geometry_Source. The source is the one the Evidence of this Page's
  // people uses: the cached Page_Geometry, or the Calibrated_Geometry when a reading exists and none is cached (Req 19.12),
  // so a Page whose geometry could not be obtained reads exactly like a Page with a cached Calibrated_Geometry. A Page
  // with no reading (not in the read plan, pending, failed) and no cached geometry has no geometry yet: null.
  const units = segmentUnits(seg, entries, suppressed_lines);
  const geometry_source: SegmentOut["geometry_source"] =
    pr?.geometry?.source ?? (pr?.reading != null ? calibratedGeometry().source : null);
  // `header` is null for a Page outside the read plan: only a Matched_Page has a header (Req 18.2, 18.12).
  // A Page on the Suppression_List as a header entry has no header on any segment, cached or fresh (Req 18.18).
  // The URL stays: the Header_Crop route answers 404 for it (Req 18.19). A header entry changes no person.
  const inPlan = plan.has(pageId(ed, seg.file));
  const headerHidden = ctx.suppressions.has(headerSuppressionKey(ed, seg.file));
  const base = {
    ed,
    file: seg.file,
    image_index: seg.image_index,
    first_line: seg.first_line,
    last_line: seg.last_line,
    header_crop_url: headerCropUrl(ed, seg.file),
    units,
    geometry_source,
  };
  const header: PageHeader | null = inPlan && !headerHidden ? (pr?.header ?? null) : null;

  if (!inPlan) {
    return { ...base, status: "not_read", persons: [], suppressed_lines, header, covered_lines: null };
  }
  if (pr === undefined || pr.reading === null) {
    const status: LineStatus = pr?.failed ? "read_failed" : "pending";
    return { ...base, status, persons: [], suppressed_lines, header, covered_lines: null };
  }

  const selected = selectPersons(pr.reading, seg).filter((p) => !suppressed_lines.includes(p.line));
  const geometry = pr.geometry ?? calibratedGeometry();
  const persons: PersonOut[] = [];
  for (const person of selected) {
    // A person without valid Evidence is dropped, the others stay (Req 8.2).
    const evidence = pr.page ? buildEvidence(pr.page, person.line, geometry) : null;
    if (evidence !== null && validEvidence(evidence)) persons.push({ person, evidence });
    else ctx.onEvidenceInvalid?.({ ed, file: seg.file, line: person.line });
  }
  let status: LineStatus;
  if (persons.length > 0) status = "read";
  else if (selected.length > 0) status = "read_failed"; // every person lost its Evidence: show nothing
  else if (suppressed_lines.length > 0) status = "suppressed";
  else status = "no_persons";
  // The coverage of the reading (nyc-map Req 1.2): what the reading behind this segment actually covered. A segment
  // whose persons all lost their Evidence shows nothing, so it claims no coverage either.
  const covered_lines: CoveredLines | null = status === "read_failed" ? null : [...(pr.covered ?? HOUSEHOLD_CROP_COVERAGE)];
  return { ...base, status, persons, suppressed_lines, header, covered_lines };
}

/**
 * Builds the LookupResult from already-loaded data. Pure.
 *
 * - `match_strength` and `low_confidence` come from the matcher; a `street_unconfirmed` or `street_snapped` match
 *   carries `street_note` (Req 9.4). A snapped match keeps its Written_Streets and adds `street_snapped_to` (Req 22.4, 22.6).
 * - Each segment gets a Line_Status: `read`, `no_persons`, `read_failed` (read or fetch failed twice),
 *   `not_read` (beyond the 8-Page read plan), `suppressed` (only suppressed lines hold a person) or
 *   `pending` (in the plan, not read yet).
 * - Suppressed persons never appear, cached readings included; their line numbers are listed in
 *   `suppressed_lines` and nothing else about them is returned (Req 9.6).
 * - `report_link` is present whenever there is at least one Line_Match (Req 9.8).
 * - With no Line_Match (`not_found`, `partial`, `budget_exhausted`) the result holds no match and no
 *   person, so no family is offered.
 */
export function buildResult(
  record: LookupRecord,
  state: ProgressState,
  pages: ReadonlyMap<string, PageRead>,
  ctx: AssembleContext,
): LookupResult {
  const plan = new Set(readPlan(state.matches, record.request.eds).map((p) => pageId(p.ed, p.file)));
  const matches: MatchOut[] = state.matches.map((m) => {
    const { segments, ...rest } = m;
    const out: MatchOut = {
      ...rest,
      segments: segments.map((s) => buildSegment(m.ed, s, plan, pages.get(pageId(m.ed, s.file)), ctx, state.entries.get(pageId(m.ed, s.file)))),
    };
    if (m.match_strength === "street_unconfirmed") out.street_note = "street not legible on the page";
    else if (m.match_strength === "street_snapped") {
      out.street_note = "street read differently, matched to the nearest known street";
    }
    return out;
  });

  const kind = outcome({
    matches: state.matches,
    finished: state.progress.finished,
    stop: state.stop,
    anyScanned: state.anyScanned,
    anyUnchecked: state.unchecked.length > 0,
  });
  const result: LookupResult = {
    outcome: kind,
    message: OUTCOME_MESSAGES[kind],
    candidate_eds: [...record.request.eds],
    matches,
    unchecked_pages: state.unchecked.map((u) => ({ ...u })),
  };
  if (matches.length > 0) result.report_link = REPORT_LINK;
  return result;
}

export interface AssembleDeps {
  cache: ReaderCache;
  store: KvStore;
  pageIndex: PageIndex;
  aliases?: AliasIndex;
  /** The Known_Street_Set of each ED in scope (see `progress`). Absent: no Street_Snap. */
  known?: KnownStreetSets;
  /** Defaults to empty (tests). The routes bind `loadSuppressions` through `ReaderDeps.suppressions`. */
  suppressions?: SuppressionSet;
  /** Overrides the stop stored in the counters. */
  stop?: LookupStop | null;
  onEvidenceInvalid?: AssembleContext["onEvidenceInvalid"];
  /** The coverage of a cached reading that is not the Household_Crop (Fixture_Mode). Absent: lines 1 to 30. */
  readingCoverage?: ReadingCoverageSource;
}

export interface Assembled {
  inputs: LookupInputs;
  state: ProgressState;
  /** Files of the read plan, in plan order (Req 7.12). Empty when there is no Line_Match. */
  readPlan: string[];
  result: LookupResult;
}

/**
 * Recomputes everything from the store: the Page_Scans, the attempt hash and the counters, then the cached
 * Household_Readings of the Pages in the read plan. Pass `prior` to reuse inputs a handler already loaded
 * (the readings are still loaded fresh, so a reading written by this request is included).
 */
export async function assembleResult(
  record: LookupRecord,
  deps: AssembleDeps,
  prior?: { inputs: LookupInputs },
): Promise<Assembled> {
  const inputs = prior?.inputs ?? (await loadLookupInputs(record, deps));
  const state = progress(record, inputs, deps.aliases ?? EMPTY_ALIASES, {
    ...(deps.stop !== undefined ? { stop: deps.stop } : {}),
    ...(deps.known !== undefined ? { known: deps.known } : {}),
  });
  const plan = planOf(record, inputs, state, deps.aliases ?? EMPTY_ALIASES, deps.known);

  const pages = new Map<string, PageRead>();
  await Promise.all(
    plan.map(async (p) => {
      const [reading, header, geometry] = await Promise.all([
        deps.cache.getReading({ ed: p.ed, file: p.file }),
        deps.cache.getHeader({ ed: p.ed, file: p.file }),
        // Cache only, never S3 (Req 19.12): a miss or an invalid value gives the Calibrated_Geometry in buildSegment.
        deps.cache.getGeometry({ ed: p.ed, file: p.file }),
      ]);
      const covered = reading !== null && deps.readingCoverage ? await deps.readingCoverage({ ed: p.ed, file: p.file }) : undefined;
      const failed =
        toInt(inputs.attempts[`r:${p.file}`]) >= MAX_ATTEMPTS || toInt(inputs.attempts[`f:${p.file}`]) >= MAX_ATTEMPTS;
      pages.set(pageId(p.ed, p.file), {
        page: deps.pageIndex.page(p.ed, p.file), reading, header, geometry, failed, ...(covered !== undefined ? { covered } : {}),
      });
    }),
  );

  const ctx: AssembleContext = { suppressions: deps.suppressions ?? EMPTY_SUPPRESSIONS, onEvidenceInvalid: deps.onEvidenceInvalid };
  const result = buildResult(record, state, pages, ctx);
  const kind = result.outcome;
  if (kind === "not_found" || kind === "partial" || kind === "budget_exhausted") {
    const report = buildSearchReport({
      record, inputs, stop: state.stop, kind, aliases: deps.aliases ?? EMPTY_ALIASES, known: deps.known, pages,
      pageOf: (ed, file) => deps.pageIndex.page(ed, file), ctx, budgetMessage: OUTCOME_MESSAGES.budget_exhausted,
    });
    result.search_report = report;
    result.message = report.message;
  }
  return { inputs, state, readPlan: plan.map((p) => p.file), result };
}
