// The year-built decision and texts (nyc-map task 9.1; Req 20.3 to 20.6, 20.10). Pure. One decision, `yearKind`, drives
// every text, so the Post_1950_Notice shows if and only if the Lot_Match year is after 1950 and not in conflict.

export interface LotYear {
  year: number;
  approximate: boolean;
  conflict: boolean;
}

export type YearKind = "post1950" | "built" | "about" | "none";

/** Req 20.4, 20.5: after 1950 and not in conflict; else a year from 1 to 1950 (exact or about); else nothing. */
export function yearKind(m: LotYear | null | undefined): YearKind {
  if (!m || m.conflict || !Number.isInteger(m.year) || m.year < 1) return "none";
  if (m.year > 1950) return "post1950";
  return m.approximate ? "about" : "built";
}

export const isPost1950 = (m: LotYear | null | undefined): boolean => yearKind(m) === "post1950";

/** Req 20.3: always the exact year; a year after 1950 is never approximate. */
export const postNoticeSentence = (year: number): string => `This building went up in ${year}, after the census.`;

/** Req 20.10: the Place_Card's year text, or "" for none. */
export function placeYearText(m: LotYear | null | undefined): string {
  switch (yearKind(m)) {
    case "post1950":
      return postNoticeSentence(m!.year);
    case "built":
      return `Built ${m!.year} (NYC PLUTO)`;
    case "about":
      return `Built about ${m!.year} (NYC PLUTO)`;
    default:
      return "";
  }
}

/** Req 20.6: the Record_Panel facts line, or "" (only for a year from 1 to 1950 without conflict). */
export function factsYearLine(m: LotYear | null | undefined): string {
  const k = yearKind(m);
  if (k === "built") return `Building there today: built ${m!.year} (NYC PLUTO)`;
  if (k === "about") return `Building there today: built about ${m!.year} (NYC PLUTO)`;
  return "";
}
