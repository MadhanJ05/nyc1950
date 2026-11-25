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
import { LEGIBILITY_RANK, parseCachedReadingValue, parseReadingValue, raise } from "./parse";
import { READ_REQUEST } from "./prompts";
import type { HouseholdReading, Legibility, LineSegment, PersonRecord } from "./types";

export { parseCachedReadingValue, parseReadingValue };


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
