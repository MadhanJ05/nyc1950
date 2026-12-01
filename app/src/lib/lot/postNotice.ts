// The year-built decision and texts (nyc-map task 9.1; Req 20.3 to 20.6, 20.10). Pure. One decision, `yearKind`, drives
// every text, so the Post_1950_Notice shows if and only if the Lot_Match year is after 1950 and not in conflict.

export interface LotYear {
  year: number;
  approximate: boolean;
  conflict: boolean;
  /** The Lot_Match's BBL, for its Lot_Photo (nyc-map Req 62.4, 30 Nov 2026); absent where only the year is known. */
  bbl?: string;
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

/** Req 20.6: the value of the facts row "Building there today", or "" (only for a year from 1 to 1950 without conflict). */
export function factsYearValue(m: LotYear | null | undefined): string {
  const k = yearKind(m);
  if (k === "built") return `built ${m!.year} (NYC PLUTO)`;
  if (k === "about") return `built about ${m!.year} (NYC PLUTO)`;
  return "";
}

/** Req 20.6: the Record_Panel facts line, or "" (only for a year from 1 to 1950 without conflict). */
export function factsYearLine(m: LotYear | null | undefined): string {
  const v = factsYearValue(m);
  return v ? `Building there today: ${v}` : "";
}

/** "74 E 7th St" -> { house: "74", street: "E 7th St" }: the Lot_Route's two parameters, or null without a number. */
export function splitLotAddress(address: string): { house: string; street: string } | null {
  const m = /^\s*(\d[\w/-]*)\s+(.+?)\s*$/.exec(address.split(",")[0] ?? "");
  return m ? { house: m[1], street: m[2] } : null;
}

const SMALL = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

/** Req 20.3, after the notice on a Record_Panel: "In April 1950 the census found ten people at number 331:". */
export function censusFoundSentence(count: number, house: string): string {
  const n = count <= 20 ? SMALL[count] : String(count);
  return `In April 1950 the census found ${n} ${count === 1 ? "person" : "people"} at number ${house}:`;
}

/** Req 20.3, after the notice on a Not_Found_Answer with Nearby_Households. */
export const nearbyFollowSentence = (house: string): string =>
  `The census pages of April 1950 don't show number ${house}; here is what they show nearby.`;

export type NoticeScreen =
  | { kind: "record"; count: number; house: string }
  | { kind: "not_found"; house: string; nearby: boolean }
  | { kind: "partial" };

/**
 * The Post_1950_Notice of a screen (Req 20.2 to 20.5): the notice and the sentence that follows it on that screen
 * ("" when none does), or null when the lot has no Post_1950_Building (no Lot_Match, a conflict, or 1950 or before).
 */
export function postNotice(m: LotYear | null | undefined, screen: NoticeScreen): { notice: string; follow: string } | null {
  if (!isPost1950(m)) return null;
  const notice = postNoticeSentence(m!.year);
  if (screen.kind === "record") return { notice, follow: censusFoundSentence(screen.count, screen.house) };
  if (screen.kind === "not_found" && screen.nearby) return { notice, follow: nearbyFollowSentence(screen.house) };
  return { notice, follow: "" };
}
