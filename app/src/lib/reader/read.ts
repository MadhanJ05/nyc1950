// Household_Reading parsing, post-processing and person selection.
// Spec: .kiro/specs/page-reader/design.md, section 8; requirements 7.2, 7.4-7.10, 7.13, 7.14, 9.5, 12.2.
//
// Nothing here invents, fills or corrects a value. The only values that are ever replaced are a
// ditto surname (Req 7.4) and a field that failed its check, which becomes its uncertain value
// (Req 7.14). Legibility can only move toward "illegible".

import { BOX_TOP, makeCrop } from "./images";
import type { Page } from "./pageIndex";
import {
  READ_CALL_NOMINAL_MS,
  runModelPage,
  type Deadline,
  type PageOpDeps,
  type PageStop,
} from "./pageOps";
import { READ_REQUEST, canonicalJson } from "./prompts";
import type { HouseholdReading, Legibility, LineSegment, PersonRecord } from "./types";

const LEGIBILITY_RANK: Record<Legibility, number> = { clear: 0, unclear: 1, illegible: 2 };

const STRING_FIELDS = [
  "surname",
  "given_name",
  "relationship",
  "sex",
  "age_as_written",
  "birthplace",
  "occupation",
  "industry",
] as const;

function isLegibility(v: unknown): v is Legibility {
  return v === "clear" || v === "unclear" || v === "illegible";
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Rebuilds a person from exactly the 11 Person_Record fields (Req 7.14, design decision D10).
 * A field that is missing or has the wrong type is replaced by its uncertain value and the
 * person's legibility is raised to at least `unclear`. Nothing is converted, corrected or guessed:
 * a string field becomes "" (the existing "cannot be read" form), `surname_from_ditto` becomes
 * false (no ditto mark recorded, so no surname is ever filled in from another line), and an
 * invalid legibility becomes `unclear`. The caller has already checked that `line` is an integer
 * and that legibility is not the marker `unknown`.
 */
function repairPerson(o: Record<string, unknown>, line: number): PersonRecord {
  let failed = false;
  const str = (f: (typeof STRING_FIELDS)[number]): string => {
    const v = o[f];
    if (typeof v === "string") return v;
    failed = true;
    return "";
  };
  const surname = str("surname");
  const given_name = str("given_name");
  const relationship = str("relationship");
  const sex = str("sex");
  const age_as_written = str("age_as_written");
  const birthplace = str("birthplace");
  const occupation = str("occupation");
  const industry = str("industry");
  let surname_from_ditto = false;
  if (typeof o.surname_from_ditto === "boolean") surname_from_ditto = o.surname_from_ditto;
  else failed = true;
  let legibility: Legibility = "unclear";
  if (isLegibility(o.legibility)) legibility = o.legibility;
  else failed = true;
  if (failed) legibility = raise(legibility, "unclear");
  return {
    line,
    surname,
    given_name,
    surname_from_ditto,
    relationship,
    sex,
    age_as_written,
    birthplace,
    occupation,
    industry,
    legibility,
  };
}

/**
 * Parses an already-parsed value (fresh model output) into a Household_Reading.
 *
 * Returns null (reject the whole reading) ONLY when the value is structurally invalid: not an
 * object, `persons` missing or not an array, an entry that is not an object, an entry whose `line`
 * is not an integer, or any entry whose legibility is the marker `unknown` (Req 7.13; the marker
 * belongs to adapted old recordings and must never reach a user).
 *
 * Otherwise every person with an integer line 1..30 is kept: the first entry of a repeated line
 * wins, extra keys are discarded, a bad field is repaired by `repairPerson` (Req 7.14), and persons
 * are sorted by line. Integer lines outside 1..30 are dropped.
 */
export function parseReadingValue(value: unknown): HouseholdReading | null {
  if (!isObject(value) || !Array.isArray(value.persons)) return null;
  const byLine = new Map<number, PersonRecord>();
  for (const item of value.persons) {
    if (!isObject(item)) return null;
    const line = item.line;
    if (typeof line !== "number" || !Number.isInteger(line)) return null;
    if (item.legibility === "unknown") return null;
    if (line < 1 || line > 30) continue;
    if (!byLine.has(line)) byLine.set(line, repairPerson(item, line));
  }
  const persons = [...byLine.values()].sort((a, b) => a.line - b.line);
  return { v: 1, persons };
}

/**
 * Strict validity of a value read back from the Reader_Cache (Req 10.9). The value must be
 * parsing-stable: parsing it changes nothing. A wrong-typed field, an extra key, a dropped or
 * repeated line, unsorted lines or legibility `unknown` all make it invalid, so the lenient repair
 * of fresh model output is never applied to a cached value. Returns the reading, or null (a miss).
 */
export function parseCachedReadingValue(value: unknown): HouseholdReading | null {
  const parsed = parseReadingValue(value);
  if (parsed === null) return null;
  const input = (value as { persons: unknown[] }).persons;
  return canonicalJson(parsed.persons) === canonicalJson(input) ? parsed : null;
}

/**
 * Parses the text of a Read_Model reply. Returns null for unparseable text, a structurally
 * invalid reply, legibility `unknown`, or a reply cut off at the output token limit (a failed
 * attempt, Req 7.9). An empty persons list is a valid reading.
 */
export function parseReading(text: string | null, stopReason?: string | null): HouseholdReading | null {
  if (text === null || stopReason === "max_tokens") return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return parseReadingValue(value);
}

function raise(current: Legibility, floor: Legibility): Legibility {
  return LEGIBILITY_RANK[floor] > LEGIBILITY_RANK[current] ? floor : current;
}

const isEmpty = (s: string): boolean => s.trim() === "";

/**
 * Applies the ditto rule (Req 7.4) and the legibility floors (Req 7.5, 7.6, 9.5).
 * Pure and idempotent. Changes only ditto surnames and `legibility`; legibility never
 * decreases. Returns persons in ascending line order.
 */
export function postProcess(reading: HouseholdReading): HouseholdReading {
  const sorted = [...reading.persons].sort((a, b) => a.line - b.line);
  let lastWritten: string | null = null;
  const persons = sorted.map((p): PersonRecord => {
    let surname = p.surname;
    let legibility = p.legibility;
    if (p.surname_from_ditto) {
      if (lastWritten === null) {
        surname = "";
        legibility = raise(legibility, "unclear");
      } else {
        surname = lastWritten;
      }
    } else if (isEmpty(p.surname)) {
      legibility = raise(legibility, "illegible");
    } else {
      lastWritten = p.surname;
    }
    if (isEmpty(p.given_name)) legibility = raise(legibility, "illegible");
    return { ...p, surname, legibility };
  });
  return { v: 1, persons };
}

/**
 * The persons of a reading whose line lies inside the segment, in ascending line order.
 * An empty result means the segment is `no_persons`.
 */
export function selectPersons(
  reading: HouseholdReading,
  segment: Pick<LineSegment, "first_line" | "last_line">,
): PersonRecord[] {
  return reading.persons
    .filter((p) => p.line >= segment.first_line && p.line <= segment.last_line)
    .sort((a, b) => a.line - b.line);
}

// ---------- readPage ----------

export type ReadPageResult =
  | { state: "read"; reading: HouseholdReading; cached: boolean }
  /** The page image could not be fetched or decoded (2 failed attempts or one final failure). */
  | { state: "fetch_failed" }
  | { state: "read_failed" }
  /** Not finished in this request: the deadline, a cap, the budget or a missing model client stopped it. */
  | { state: "unread"; stop: PageStop };

/**
 * cache check -> guard -> fetch (1 retry) -> crop (Household_Crop only) -> call (1 retry) -> parse ->
 * post-process -> put.
 *
 * - A cached Household_Reading is returned with no S3 request and no model call (Req 7.11).
 * - The reading is post-processed (ditto surnames, legibility floors) before it is cached, so the cache
 *   holds final values, and it is written before this returns (Req 7.10).
 * - Failed attempts are counted in the attempt ledger (`f:` fetch, `r:` read); after 2 the page is
 *   `read_failed` (or `fetch_failed`) and nothing is cached (Req 7.9).
 * - `deps.imageMemo` lets a header read share this page fetch (task 5.15).
 */
export async function readPage(page: Page, deps: PageOpDeps, deadline: Deadline): Promise<ReadPageResult> {
  const cached = await deps.cache.getReading(page);
  if (cached !== null) return { state: "read", reading: cached, cached: true };

  const r = await runModelPage(page, deps, deadline, {
    kind: "read",
    ledger: "r",
    request: READ_REQUEST,
    makeCrops: async (bytes) => [await makeCrop(bytes, BOX_TOP)],
    nominalTimeoutMs: READ_CALL_NOMINAL_MS,
    parse: (text, stopReason) => {
      const parsed = parseReading(text, stopReason);
      return parsed === null ? null : postProcess(parsed);
    },
  });
  switch (r.state) {
    case "ok":
      await deps.cache.putReading(page, r.value);
      return { state: "read", reading: r.value, cached: false };
    case "fetch_failed":
      return { state: "fetch_failed" };
    case "model_failed":
      return { state: "read_failed" };
    case "unfinished":
      return { state: "unread", stop: r.stop };
  }
}
