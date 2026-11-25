// Line_Accounting (nyc-map spec, Requirement 1; design section 9 R1).
// Browser-safe, pure: no imports at runtime.
//
// Every line from the first to the last line of a shown Line_Match segment or Nearby_Household falls into exactly one
// category: a Person_Row (`person`), a withheld line (`withheld`), a No_Person_Line (`no_person`), an Unread_Line
// (`unread`) or a person line the record cannot show (`cannot_show`, experience Req 8.10). Which of `no_person` and
// `unread` a line without a Person_Record gets is decided by the lines the Household_Reading covered, never by a fixed
// rule about the line (Req 1.2, 1.4).

import type { LineStatus, NearbyHousehold, SegmentOut } from "../reader/types";

export type LineCategory = "person" | "withheld" | "no_person" | "unread" | "cannot_show";
export const LINE_CATEGORIES: readonly LineCategory[] = ["person", "withheld", "no_person", "unread", "cannot_show"];

export type GeometrySource = "detected" | "calibrated" | null;

/** The lines a Household_Reading covered, first to last inclusive, or null when the Page has no reading. */
export type Coverage = { first: number; last: number } | null;

export interface LineAccountingInput {
  first_line: number;
  last_line: number;
  /** The lines of the Person_Records that are shown as Person_Rows. */
  person_lines: readonly number[];
  suppressed_lines: readonly number[];
  /**
   * The lines of Person_Records the record cannot show (experience Req 8.10). `null` is a person whose line cannot be
   * told: then no line without a Person_Row can be called empty or unread, so all of them count as `cannot_show`.
   */
  unshown_lines?: readonly (number | null)[];
  status: LineStatus;
  geometry_source: GeometrySource;
  /** The lines the Household_Reading covered (see `readingCoverage`). */
  covered: Coverage;
}

export interface LineGroup {
  /** Line numbers in ascending order. */
  lines: number[];
  /** Whether the Line_Crops of these lines are shown: only on a Page whose Geometry_Source is `detected`. */
  crops: boolean;
}

export type LineAccounting = Record<LineCategory, LineGroup>;

/** The Household_Crop reads lines 1 to 30 of a Page (page-reader glossary, `BOX_TOP`). */
export const HOUSEHOLD_CROP_LINES = { first: 1, last: 30 } as const;

/**
 * The coverage of the Household_Reading behind a Line_Status, for a payload that carries no `covered_lines`. A live
 * reading is one call over the Household_Crop, so a Page that has a reading (`read`, `no_persons`, `suppressed`) is
 * covered on lines 1 to 30; a Page with no usable reading (`not_read`, `read_failed`, `pending`) covers no line.
 */
export function readingCoverage(status: LineStatus): Coverage {
  return status === "read" || status === "no_persons" || status === "suppressed" ? { ...HOUSEHOLD_CROP_LINES } : null;
}

/**
 * The coverage of a segment or Nearby_Household: its explicit `covered_lines` (what the reading actually covered,
 * set by the server), or `readingCoverage(status)` when the payload has no such field.
 */
export function payloadCoverage(covered_lines: readonly [number, number] | null | undefined, status: LineStatus): Coverage {
  if (covered_lines === undefined) return readingCoverage(status);
  return covered_lines === null ? null : { first: covered_lines[0], last: covered_lines[1] };
}

/** The partition of the lines `first_line..last_line` into the five Line_Accounting categories. */
export function lineAccounting(input: LineAccountingInput): LineAccounting {
  const detected = input.geometry_source === "detected";
  const out: LineAccounting = {
    person: { lines: [], crops: detected },
    withheld: { lines: [], crops: false },
    no_person: { lines: [], crops: detected },
    unread: { lines: [], crops: detected },
    cannot_show: { lines: [], crops: false },
  };
  const suppressed = new Set(input.suppressed_lines);
  const persons = new Set(input.person_lines);
  const unshown = input.unshown_lines ?? [];
  const unknownUnshown = unshown.includes(null);
  const unshownLines = new Set(unshown.filter((n): n is number => n !== null));
  const { covered } = input;
  for (let n = input.first_line; n <= input.last_line; n++) {
    let c: LineCategory;
    if (suppressed.has(n)) c = "withheld";
    else if (persons.has(n)) c = "person";
    else if (unshownLines.has(n) || unknownUnshown) c = "cannot_show";
    else if (covered !== null && n >= covered.first && n <= covered.last) c = "no_person";
    else c = "unread";
    out[c].lines.push(n);
  }
  return out;
}

/** Line_Accounting of a shown Line_Match segment of a Record_Page. `persons` must already be the shown persons. */
export function segmentAccounting(
  s: Pick<SegmentOut, "first_line" | "last_line" | "persons" | "suppressed_lines" | "status" | "geometry_source"> &
    Partial<Pick<SegmentOut, "covered_lines">>,
  unshown_lines: readonly (number | null)[] = [],
): LineAccounting {
  return lineAccounting({
    first_line: s.first_line,
    last_line: s.last_line,
    person_lines: s.persons.map((p) => p.person.line),
    suppressed_lines: s.suppressed_lines,
    unshown_lines,
    status: s.status,
    geometry_source: s.geometry_source,
    covered: payloadCoverage(s.covered_lines, s.status),
  });
}

/**
 * Line_Accounting of a Nearby_Household. `shown_person_lines` are the lines of the persons shown as Person_Rows, and
 * `unshown_lines` those of the persons left out. The Geometry_Source is that of the household's line Evidence.
 */
export function nearbyAccounting(
  n: Pick<
    NearbyHousehold,
    "first_line" | "last_line" | "suppressed_lines" | "line_status" | "line_evidence" | "persons"
  > &
    Partial<Pick<NearbyHousehold, "covered_lines">>,
  shown_person_lines: readonly number[],
  unshown_lines: readonly (number | null)[] = [],
): LineAccounting {
  const geometry_source: GeometrySource =
    n.line_evidence[0]?.geometry_source ?? n.persons[0]?.evidence?.geometry_source ?? null;
  return lineAccounting({
    first_line: n.first_line,
    last_line: n.last_line,
    person_lines: shown_person_lines,
    suppressed_lines: n.suppressed_lines,
    unshown_lines,
    status: n.line_status,
    geometry_source,
    covered: payloadCoverage(n.covered_lines, n.line_status),
  });
}
