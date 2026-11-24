// Recording_Adapter of the Reader_Harness (offline, free). Spec: .kiro/specs/page-reader/design.md,
// section 14; requirements 14.12, 14.15, 14.16, 14.17.
//
// Converts the prototype Recorded_Responses (`tests/baselines/pages_*_strip.json`,
// `households_*.json`, made with the prototype prompts) into the runtime Page_Scan and
// Household_Reading shapes, so the harness can score them through the runtime code.
//
// ISOLATION (Req 14.17): only the Reader_Harness imports this file. Nothing under `app/src` may
// import it; `tests/reader/adapter.test.ts` checks that by scanning `app/src`.
//
// Nothing here guesses a value. A field the old prompt did not produce gets the fixed default
// below; every other field is copied unchanged.

import { parseReadingValue, postProcess } from "../../src/lib/reader/read";
import { parseScan } from "../../src/lib/reader/scan";
import type { HouseholdReading, PageScan, PersonRecord } from "../../src/lib/reader/types";

/** Which Answer_Key page a recording belongs to; carried into every failure (Req 14.12). */
export interface PageRef {
  /** ED ID, for example "103-4373". */
  ed: string;
  /** The page, for example the Answer_Key sheet id "il_01" or an image file name. */
  page: string;
}

/** The recording could not be converted. Names the ED and the page (Req 14.12). */
export class AdapterError extends Error {
  readonly ed: string;
  readonly page: string;
  readonly reason: string;
  constructor(ref: PageRef, reason: string) {
    super(`Recording_Adapter failed for ED ${ref.ed} page ${ref.page}: ${reason}`);
    this.name = "AdapterError";
    this.ed = ref.ed;
    this.page = ref.page;
    this.reason = reason;
  }
}

/**
 * Legibility of an adapted person. `unknown` means "not recorded": only this adapter produces it,
 * for recordings made before the extended prompt. It never reaches a user (the runtime
 * `parseReading` rejects it, Req 7.13).
 */
export type EvalLegibility = PersonRecord["legibility"] | "unknown";

/** A PersonRecord whose legibility may be the harness-only marker `unknown`. */
export type EvalPersonRecord = Omit<PersonRecord, "legibility"> & { legibility: EvalLegibility };

/** A Household_Reading as the harness sees it. */
export interface EvalReading {
  v: 1;
  persons: EvalPersonRecord[];
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

// ---------- scan ----------

/**
 * Prototype scan recording `{ entries: [...], ...cost fields }` -> Page_Scan, by the runtime
 * `parseScan` (Req 14.16): `parseScan(JSON.stringify({ entries: rec.entries }))`. The result is
 * exactly what Requirement 4.2 would produce from the same entries and passes the runtime parser.
 * Throws AdapterError (naming ED and page) when `parseScan` rejects the entries.
 */
export function adaptScan(rec: unknown, ref: PageRef): PageScan {
  if (!isRecord(rec)) throw new AdapterError(ref, "scan recording is not an object");
  if (!Array.isArray(rec.entries)) throw new AdapterError(ref, "scan recording has no `entries` array");
  const scan = parseScan(JSON.stringify({ entries: rec.entries }));
  if (scan === null) {
    throw new AdapterError(ref, "an entry is missing a field or has a field of the wrong type");
  }
  return scan;
}

// ---------- household ----------

const SHARED_STRING_FIELDS = [
  "surname",
  "given_name",
  "relationship",
  "sex",
  "birthplace",
  "occupation",
  "industry",
] as const;

const LEGIBILITY_VALUES: readonly string[] = ["clear", "unclear", "illegible", "unknown"];

/**
 * Prototype household recording `{ persons: [...], ...cost fields }` -> Household_Reading
 * (Req 14.15).
 *
 * Per person:
 * - `line` (integer) and `surname`, `given_name`, `relationship`, `sex`, `birthplace`, `occupation`,
 *   `industry` (strings) are copied unchanged. A missing or wrong-typed one fails the conversion.
 * - `surname_from_ditto`: copied when it is a boolean, else `false`.
 * - `legibility`: copied when it holds a legibility value, else `"unknown"`. Never set to `clear`,
 *   `unclear` or `illegible` unless the recording holds that value.
 * - `age_as_written`: the decimal string of the recorded `age` (`-1` -> `"-1"`, as the prototype
 *   scored it), `""` when `age` is null or absent. A runtime-shape recording (Paid_Eval) that
 *   already has a string `age_as_written` passes through unchanged and wins over `age`.
 *
 * Persons keep their recorded order; line rules (1..30, first entry per line, sorting) are applied
 * by `parseReadingForEval`. Throws AdapterError naming ED and page on any failure.
 */
export function adaptHousehold(rec: unknown, ref: PageRef): EvalReading {
  if (!isRecord(rec)) throw new AdapterError(ref, "household recording is not an object");
  if (!Array.isArray(rec.persons)) throw new AdapterError(ref, "household recording has no `persons` array");

  const persons = rec.persons.map((p: unknown, i: number): EvalPersonRecord => {
    const at = `person #${i + 1}`;
    if (!isRecord(p)) throw new AdapterError(ref, `${at} is not an object`);
    if (typeof p.line !== "number" || !Number.isInteger(p.line)) {
      throw new AdapterError(ref, `${at}: \`line\` is missing or not an integer`);
    }
    const line = p.line;
    const str = (f: (typeof SHARED_STRING_FIELDS)[number]): string => {
      const v = p[f];
      if (typeof v !== "string") {
        throw new AdapterError(ref, `person on line ${line}: \`${f}\` is missing or not a string`);
      }
      return v;
    };
    const surname = str("surname");
    const given_name = str("given_name");
    const relationship = str("relationship");
    const sex = str("sex");
    const birthplace = str("birthplace");
    const occupation = str("occupation");
    const industry = str("industry");

    let surname_from_ditto = false;
    if (p.surname_from_ditto !== undefined) {
      if (typeof p.surname_from_ditto !== "boolean") {
        throw new AdapterError(ref, `person on line ${line}: \`surname_from_ditto\` is not a boolean`);
      }
      surname_from_ditto = p.surname_from_ditto;
    }

    let legibility: EvalLegibility = "unknown";
    if (p.legibility !== undefined) {
      if (typeof p.legibility !== "string" || !LEGIBILITY_VALUES.includes(p.legibility)) {
        throw new AdapterError(ref, `person on line ${line}: \`legibility\` is not a legibility value`);
      }
      legibility = p.legibility as EvalLegibility;
    }

    let age_as_written: string;
    if (p.age_as_written !== undefined) {
      if (typeof p.age_as_written !== "string") {
        throw new AdapterError(ref, `person on line ${line}: \`age_as_written\` is not a string`);
      }
      age_as_written = p.age_as_written;
    } else if (p.age === undefined || p.age === null) {
      age_as_written = "";
    } else if (typeof p.age === "number" && Number.isFinite(p.age)) {
      age_as_written = String(p.age);
    } else {
      throw new AdapterError(ref, `person on line ${line}: \`age\` is not a number or null`);
    }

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
  });

  return { v: 1, persons };
}

// ---------- harness parse ----------

/**
 * The runtime `parseReading` plus `postProcess` for the harness, accepting legibility `unknown`
 * (Req 14.15; design section 14, "Harness parse"). Defined here, not in `src`, so the runtime
 * keeps rejecting `unknown` (Req 7.13).
 *
 * It reuses the runtime code rather than copying it. `unknown` entries are given the placeholder
 * `clear` for the call, parsed by `parseReadingValue` and post-processed by `postProcess` (ditto
 * surnames as at runtime), and then the lines that were `unknown` get `unknown` back. So
 * legibility raising never touches `unknown`. Returns null in the same cases as `parseReading`,
 * except that `unknown` itself is accepted. Accepts a JSON text.
 */
export function parseReadingForEval(text: string | null, stopReason?: string | null): EvalReading | null {
  if (text === null || stopReason === "max_tokens") return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return parseReadingValueForEval(value);
}

/** `parseReadingForEval` for an already-parsed value (an adapted reading). */
export function parseReadingValueForEval(value: unknown): EvalReading | null {
  if (!isRecord(value) || !Array.isArray(value.persons)) return null;

  // Lines whose kept entry (the first of its line, lines 1..30) is `unknown`.
  const unknownLines = new Set<number>();
  const seen = new Set<number>();
  const persons = value.persons.map((item: unknown) => {
    if (!isRecord(item)) return item; // structurally invalid: parseReadingValue returns null
    const line = item.line;
    const isUnknown = item.legibility === "unknown";
    if (typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= 30 && !seen.has(line)) {
      seen.add(line);
      if (isUnknown) unknownLines.add(line);
    }
    return isUnknown ? { ...item, legibility: "clear" } : item;
  });

  const parsed = parseReadingValue({ ...value, persons });
  if (parsed === null) return null;
  const processed: HouseholdReading = postProcess(parsed);
  return {
    v: 1,
    persons: processed.persons.map(
      (p): EvalPersonRecord => (unknownLines.has(p.line) ? { ...p, legibility: "unknown" } : p),
    ),
  };
}
