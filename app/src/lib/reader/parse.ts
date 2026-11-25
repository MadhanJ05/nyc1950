// Pure parsers and canonical-value checks of the Reader_Cache values (Household_Reading, Page_Header, Page_Scan).
// Model-free: nothing here imports the model client, the page operations or the cost guard, so the Reader_Cache
// and the MCP server can use them without pulling `@anthropic-ai/sdk` into their module graph. `header.ts`,
// `read.ts` and `scan.ts` re-export these names unchanged.

import { canonicalJson } from "./prompts";
import type { HouseholdReading, Legibility, PageHeader, PageScan, PersonRecord, ScanEntry } from "./types";

const FIELDS = ["date_started", "sheet_number", "enumerator_name"] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A string that holds at least one non-whitespace character is kept unchanged. Anything else is null. */
function fieldOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * Rebuilds a Page_Header from exactly its three fields (Req 18.6). Returns null only when the value is not a
 * JSON object. Per field: a missing field, a value that is neither a string nor null, and a string that is
 * empty or only whitespace become null; every other string is kept unchanged (not trimmed). Every other key
 * is discarded.
 */
export function parseHeaderValue(value: unknown): PageHeader | null {
  if (!isObject(value)) return null;
  return {
    v: 1,
    date_started: fieldOf(value.date_started),
    sheet_number: fieldOf(value.sheet_number),
    enumerator_name: fieldOf(value.enumerator_name),
  };
}

/**
 * Strict validity of a value read back from the Reader_Cache (Req 10.9 style): `{kind: "header", v: 1}` plus
 * exactly the three fields, each a string with a non-whitespace character or null. Parsing it must change
 * nothing, so an extra key, a wrong type or a whitespace-only string makes it a miss. Returns the header or
 * null.
 */
export function isCanonicalHeader(value: unknown): PageHeader | null {
  if (!isObject(value) || value.kind !== "header" || value.v !== 1) return null;
  const keys = Object.keys(value);
  if (keys.length !== FIELDS.length + 2 || !FIELDS.every((f) => Object.prototype.hasOwnProperty.call(value, f))) {
    return null;
  }
  const parsed = parseHeaderValue(value);
  if (parsed === null) return null;
  return FIELDS.every((f) => parsed[f] === value[f]) ? parsed : null;
}

export const LEGIBILITY_RANK: Record<Legibility, number> = { clear: 0, unclear: 1, illegible: 2 };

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

export function raise(current: Legibility, floor: Legibility): Legibility {
  return LEGIBILITY_RANK[floor] > LEGIBILITY_RANK[current] ? floor : current;
}

/** A schema-valid raw entry: the five Scan_Entry fields, possibly with extra fields. */
type RawEntry = ScanEntry & Record<string, unknown>;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function hasScanEntryShape(x: unknown): x is RawEntry {
  return (
    isRecord(x) &&
    typeof x.line === "number" &&
    Number.isFinite(x.line) &&
    typeof x.house_number === "string" &&
    typeof x.unit === "string" &&
    typeof x.street === "string" &&
    (x.confidence === "high" || x.confidence === "low")
  );
}

/**
 * Parse the Scan_Model output (or a cached Page_Scan, which has the same `entries` shape)
 * into a Page_Scan.
 *
 * - Returns `null` when the call was cut off (`stopReason === "max_tokens"`), when the text is
 *   not JSON, or when it does not match the schema (an `entries` array of objects with the five
 *   Scan_Entry fields of the right types).
 * - Keeps only entries whose `line` is an integer 1..30; the first entry of a repeated line wins.
 * - Rebuilds every kept entry from exactly the five Scan_Entry fields, so any other field is
 *   dropped. Values are not trimmed or changed.
 * - Sorts by line. A scan with zero entries is accepted.
 */
export function parseScan(text: string | null, stopReason?: string | null): PageScan | null {
  if (stopReason === "max_tokens") return null;
  if (typeof text !== "string") return null;

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return null;
  const rawEntries: unknown[] = raw.entries;
  if (!rawEntries.every(hasScanEntryShape)) return null;

  const byLine = new Map<number, ScanEntry>();
  for (const e of rawEntries as RawEntry[]) {
    if (!Number.isInteger(e.line) || e.line < 1 || e.line > 30) continue;
    if (byLine.has(e.line)) continue;
    byLine.set(e.line, {
      line: e.line,
      house_number: e.house_number,
      unit: e.unit,
      street: e.street,
      confidence: e.confidence,
    });
  }
  const entries = [...byLine.values()].sort((a, b) => a.line - b.line);
  return { v: 1, entries };
}
