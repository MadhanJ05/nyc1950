// Name and accessible text of a Person_Row (experience spec, design section 8; Requirements 8.5, 8.8, 25.5).
// Browser-safe, pure. Reads only name, relationship, age and the Evidence reference. Never "corrects" a reading:
// text is shown as the reader stored it.

import type { PersonOut, PersonRecord } from "../reader/types";

/** The shown name of an illegible reading (Req 8.8). */
export const ILLEGIBLE_NAME = "illegible";

/**
 * `Surname, Given` as written (Req 8.5). An `illegible` reading shows "illegible" and no part of a guessed name
 * (Req 8.8). So does a reading with no name text at all, because there is nothing to show and nothing to invent.
 */
export function displayName(p: Pick<PersonRecord, "surname" | "given_name" | "legibility">): string {
  if (p.legibility === "illegible") return ILLEGIBLE_NAME;
  const parts = [p.surname, p.given_name].map((s) => s.trim()).filter((s) => s !== "");
  return parts.length === 0 ? ILLEGIBLE_NAME : parts.join(", ");
}

/**
 * The accessible text of a Person_Row (Req 25.5): "NAME, RELATIONSHIP, age AGE. Sheet S, line N, district ED."
 * `sheet` is the sheet label from `sheetLabel()`: the sheet number as written, or `image I`.
 * An empty relationship or age is left out, not replaced.
 */
export function personLabel(p: PersonOut, sheet: string): string {
  const { person, evidence } = p;
  const who = [displayName(person), person.relationship.trim(), person.age_as_written.trim() === "" ? "" : `age ${person.age_as_written.trim()}`]
    .filter((s) => s !== "")
    .join(", ");
  return `${who}. Sheet ${sheet}, line ${evidence.line}, district ${evidence.ed}.`;
}
