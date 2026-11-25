// Household grouping, No_Person_Lines and Callback_Sheets of a Record_Page
// (experience spec, design section 8; Requirements 8.4, 8.14, 8.15, 8.16).
// Browser-safe, pure: no imports at runtime.

import type { PersonOut, SegmentOut } from "../reader/types";

/** One Household_Group: the persons whose lines share one Written_Unit run. `label` is null for "unit not written". */
export interface Household {
  label: string | null;
  persons: PersonOut[];
}

/**
 * Household_Groups of one Line_Match, from all its segments in segment order (Req 8.4).
 *
 * A group starts at a line with a non-empty Written_Unit (`segment.units`) and runs to the line before the next such
 * line, also across a segment boundary. Persons before the first written unit form one group with label null.
 * The groups partition the persons: every person is in exactly one group, in segment order and then line order.
 * A unit line that has no person starts no visible group (an empty group is not returned), but it still ends the
 * group before it. The label is the unit exactly as stored.
 */
export function groupHouseholds(segments: readonly Pick<SegmentOut, "persons" | "units">[]): Household[] {
  const groups: Household[] = [];
  let current: Household | null = null;
  let currentKey: string | null = null;

  segments.forEach((seg, si) => {
    const units = [...seg.units].filter((u) => u.unit !== "").sort((a, b) => a.line - b.line);
    // Stable sort: persons on one line keep their given order.
    const persons = seg.persons.map((p, i) => ({ p, i })).sort((a, b) => a.p.person.line - b.p.person.line || a.i - b.i);
    for (const { p } of persons) {
      let started: { line: number; unit: string } | null = null;
      for (const u of units) if (u.line <= p.person.line) started = u;
      if (started !== null) {
        const key = `${si}:${started.line}`;
        if (key !== currentKey) {
          current = { label: started.unit, persons: [] };
          groups.push(current);
          currentKey = key;
        }
      } else if (current === null) {
        // Before the first written unit of the whole match.
        current = { label: null, persons: [] };
        groups.push(current);
        currentKey = "none";
      }
      current!.persons.push(p);
    }
  });
  return groups;
}

/**
 * The lines of a segment that have no Person_Record and are not suppressed (Req 8.15), in line order. Only a segment
 * whose `status` is `read` or `no_persons` has any: for the other statuses the lines were not read, so nothing is
 * claimed about them.
 */
export function noPersonLines(
  segment: Pick<SegmentOut, "status" | "first_line" | "last_line" | "persons" | "suppressed_lines">,
  unshown: readonly (number | null)[] = [],
): number[] {
  if (segment.status !== "read" && segment.status !== "no_persons") return [];
  // A person the record does not show (Req 8.10) still occupies its line: that line is not "no person recorded".
  // If such a person has no usable line, no line can be called empty.
  if (unshown.includes(null)) return [];
  const skip = new Set<number>([...segment.persons.map((p) => p.person.line), ...segment.suppressed_lines, ...(unshown as number[])]);
  const out: number[] = [];
  for (let n = segment.first_line; n <= segment.last_line; n++) if (!skip.has(n)) out.push(n);
  return out;
}

/**
 * The line a person that fails `validPerson` was read from, so that the line is not reported as empty: the Person_Record
 * `line`, else the Evidence `line`, else null (no line can be told).
 */
export function unshownLine(p: unknown): number | null {
  const { person, evidence } = (typeof p === "object" && p !== null ? p : {}) as { person?: { line?: unknown } | null; evidence?: { line?: unknown } | null };
  for (const n of [person?.line, evidence?.line]) if (typeof n === "number" && Number.isInteger(n)) return n;
  return null;
}

/** Whether the Line_Crops of the No_Person_Lines are shown: only when the segment's Page has detected geometry (Req 8.15). */
export const showNoPersonCrops = (segment: Pick<SegmentOut, "geometry_source">): boolean => segment.geometry_source === "detected";

/** A Callback_Sheet: a Page of the match whose Header_Reading sheet number is a whole number of 71 or more (Req 8.16). */
export interface CallbackSheet {
  ed: string;
  file: string;
  /** The sheet number exactly as written. */
  sheet: string;
}

export const CALLBACK_FIRST_SHEET = 71;

/** The Callback_Sheets of a match, one per Page (several segments on one Page count once), in segment order. */
export function callbackSheets(segments: readonly Pick<SegmentOut, "ed" | "file" | "header">[]): CallbackSheet[] {
  const seen = new Set<string>();
  const out: CallbackSheet[] = [];
  for (const s of segments) {
    const sheet = s.header?.sheet_number;
    if (typeof sheet !== "string" || !/^\d+$/.test(sheet) || Number(sheet) < CALLBACK_FIRST_SHEET) continue;
    const key = `${s.ed}/${s.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ed: s.ed, file: s.file, sheet });
  }
  return out;
}
