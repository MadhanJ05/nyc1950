// Household_Reading parsing, post-processing and person selection.
// Spec: .kiro/specs/page-reader/design.md, section 8; requirements 7.2, 7.4-7.8, 7.10, 7.13, 9.5, 12.2.
//
// Nothing here invents, fills or corrects a value. The only value that is ever
// replaced is a ditto surname (Req 7.4), and legibility can only move toward "illegible".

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

/** Rebuilds a person from exactly the 11 Person_Record fields. Returns null on a type failure. */
function pickPerson(o: Record<string, unknown>): PersonRecord | null {
  for (const f of STRING_FIELDS) if (typeof o[f] !== "string") return null;
  if (typeof o.surname_from_ditto !== "boolean") return null;
  if (!isLegibility(o.legibility)) return null;
  return {
    line: o.line as number,
    surname: o.surname as string,
    given_name: o.given_name as string,
    surname_from_ditto: o.surname_from_ditto,
    relationship: o.relationship as string,
    sex: o.sex as string,
    age_as_written: o.age_as_written as string,
    birthplace: o.birthplace as string,
    occupation: o.occupation as string,
    industry: o.industry as string,
    legibility: o.legibility,
  };
}

/**
 * Validates an already-parsed value (model output or a cached value) as a Household_Reading.
 * Returns null when the value fails the schema (Req 7.13: legibility `unknown` fails it).
 * Lines outside 1..30 are dropped, the first entry of a repeated line wins, extra keys are
 * discarded, and persons are sorted by line.
 */
export function parseReadingValue(value: unknown): HouseholdReading | null {
  if (!isObject(value) || !Array.isArray(value.persons)) return null;
  const byLine = new Map<number, PersonRecord>();
  for (const item of value.persons) {
    if (!isObject(item)) return null;
    if (typeof item.line !== "number") return null;
    const line = item.line;
    const inRange = Number.isInteger(line) && line >= 1 && line <= 30;
    const person = pickPerson(item);
    if (person === null) return null;
    if (!inRange) continue;
    if (!byLine.has(line)) byLine.set(line, person);
  }
  const persons = [...byLine.values()].sort((a, b) => a.line - b.line);
  return { v: 1, persons };
}

/**
 * Parses the text of a Read_Model reply. Returns null for unparseable text, a schema
 * failure, or a reply cut off at the output token limit (a failed attempt, Req 7.9).
 * An empty persons list is a valid reading.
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
