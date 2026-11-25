// Fixed texts and small pure helpers of the screens (experience spec, design section 4).
// Browser-safe: no Node imports. Later groups add the record, notice and service-state texts here.

import coverage from "../../../data/coverage.json";
import type { Notice } from "../reader/types";
import type { Suggestion } from "./suggest";

/** The label of a Suggestion whose street is a Vanished_Street (Req 4.6). */
export const VANISHED_LABEL = "1950 street \u00b7 no longer on the map";

export interface TryExample {
  address: string;
  city: string;
}

/** The two Try_Chips. Their text also cycles through the street-address placeholder (Req 2.7). */
export const TRY_EXAMPLES: readonly [TryExample, TryExample] = [
  { address: "74 E 7th St", city: "Manhattan" },
  { address: "200 Bremen St", city: "East Boston" },
];

export const exampleText = (e: TryExample): string => `${e.address}, ${e.city}`;

export const FORM_TEXT = {
  streetLabel: "Street address",
  cityLabel: "City or neighborhood",
  submit: "Read 1950",
  streetEmpty: "Type a street address, for example 74 E 7th St.",
  suggestionsLabel: "Address suggestions",
} as const;

/** The Resolve_Request fields that the city-or-neighborhood text decides (Req 2.3, 2.6). */
export interface CityParam {
  city?: string;
  zip?: string;
}

/** Five digits are a ZIP code; any other text is a city or neighborhood; empty text sets neither. */
export function cityParam(text: string): CityParam {
  const t = text.trim();
  if (t === "") return {};
  if (/^\d{5}$/.test(t)) return { zip: t };
  return { city: t };
}

/** Coverage_Aliases of the Covered_Cities, for the city field's list of names. */
export const COVERAGE_ALIASES: readonly string[] = Object.values(coverage.cities).flatMap((c) => c.aliases);

const foldAlias = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

type CoverageCity = keyof typeof coverage.cities;
const ALIAS_CITY = new Map<string, CoverageCity>();
for (const [city, c] of Object.entries(coverage.cities) as [CoverageCity, (typeof coverage.cities)[CoverageCity]][]) {
  for (const a of c.aliases) ALIAS_CITY.set(foldAlias(a), city);
}

/**
 * Which index city the city-or-neighborhood text points at, to rank that city's streets first in the
 * suggestions. A hint only: the resolver decides the city on submit.
 */
export function cityHintOf(text: string): CoverageCity | undefined {
  const t = text.trim();
  if (/^\d{5}$/.test(t)) {
    const n = Number(t);
    for (const [city, c] of Object.entries(coverage.cities) as [CoverageCity, (typeof coverage.cities)[CoverageCity]][]) {
      for (const z of c.zips as (number | number[])[]) {
        if (Array.isArray(z) ? n >= z[0] && n <= z[1] : n === z) return city;
      }
    }
    return undefined;
  }
  return ALIAS_CITY.get(foldAlias(t));
}

/** The street-address text a Suggestion fills in: the typed house number, then the street name. */
export const suggestionAddress = (s: Suggestion): string => `${s.house} ${s.street}`.trim();

/** The accessible name of one option: address, city, the other name and the Vanished_Label. */
export function suggestionName(s: Suggestion): string {
  return [suggestionAddress(s), s.cityLabel, s.also, s.vanished ? VANISHED_LABEL : ""].filter(Boolean).join(", ");
}

export function suggestionCount(n: number): string {
  return n === 0 ? "No suggestions" : n === 1 ? "1 suggestion" : `${n} suggestions`;
}

// ---------- the record (design section 8; Requirements 8, 10, 16.8) ----------
// Fixed texts of the Record_Page. They state what the page says and nothing the reader did not read.

/** The label of an address that is not on today's map (Vanished_Address_Label, Req 8.19, 13.9). */
export const VANISHED_ADDRESS_LABEL = "not on today's map";

export const RECORD_TEXT = {
  /** Caption of the Header_Crop; the name follows exactly as written (Req 8.2). */
  enumeratorCaption: "The enumerator signed the sheet:",
  /** Label of the Household_Group before the first written unit (Req 8.4). */
  unitNotWritten: "unit not written",
  dittoNote: "surname from the ditto mark above",
  unclearNote: "uncertain reading, spelling as written",
  /** The Callback_Note (Req 8.16); the sheet numbers follow, see callbackSheetsLabel(). */
  callbackNote: "The enumerator came back for part of this address on a later sheet",
  reportLink: "Report an error or request removal",
  lowConfidenceNote: "address read with low confidence",
} as const;

/** Req 8.13: the statement of a `found_unconfirmed` result, with the house number as searched. */
export const foundUnconfirmedText = (house: string): string =>
  `We found house number ${house} on these pages, but we couldn't confirm the street. Check the handwriting below.`;

/** Req 8.14: "N line(s) withheld on request", with the right number form. Says nothing else about the lines. */
export const withheldLinesText = (n: number): string => `${n} ${n === 1 ? "line" : "lines"} withheld on request`;

/** Runs of consecutive lines collapse to a range: [5, 6, 7, 9] gives "5\u20137, 9". */
function lineRanges(lines: readonly number[]): string {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    parts.push(j === i ? `${sorted[i]}` : `${sorted[i]}\u2013${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

/** Req 8.15: "No person recorded on line(s) …". Empty for no lines. */
export function noPersonLinesText(lines: readonly number[]): string {
  if (lines.length === 0) return "";
  const single = new Set(lines).size === 1;
  return `No person recorded on ${single ? "line" : "lines"} ${lineRanges(lines)}`;
}

/** The sheet numbers of the Callback_Note, as written: "Sheet 71", "Sheets 71 and 72", "Sheets 71, 72 and 75". */
export function callbackSheetsLabel(sheets: readonly string[]): string {
  if (sheets.length === 0) return "";
  if (sheets.length === 1) return `Sheet ${sheets[0]}`;
  return `Sheets ${sheets.slice(0, -1).join(", ")} and ${sheets[sheets.length - 1]}`;
}

/** What the Record_Page shows in place of a header it has not got (Req 8.3, 16.8): the ED and image index. */
export const headerFallbackText = (ed: string, imageIndex: number): string => `District ${ed} \u00b7 image ${imageIndex}`;

// ---------- evidence figures (Req 10) ----------
export const EVIDENCE_TEXT = {
  /** Req 10.9 and the Withheld_Page rule. */
  withheldNote: "This page is withheld at the request of a person on it.",
  /** Req 10.7. */
  imageUnavailable: "The page image couldn't be loaded right now",
  retry: "Try again",
  /** The button of a person on a calibrated page (Req 10.2). */
  seeItOnPage: "See it on the page",
} as const;

// ---------- page viewer (Req 11) ----------
export const VIEWER_TEXT = {
  /** Req 11.8. */
  credit: "Original page: U.S. National Archives, 1950 census",
  originalLink: "Open the original image",
  close: "Close",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  wholePage: "Whole page",
  stageLabel: "Census page. Drag to move around. Plus and minus zoom, 0 shows the whole page.",
  loading: "Loading the page\u2026",
} as const;

// ---------- notices (Req 16) ----------
// The fixed text of each reader notice. Texts that need more than the notice (the next UTC midnight of
// `budget_exhausted`, the list of unchecked Pages of the caps) are completed by the Service_State component.
export const NOTICE_TEXT = {
  budget_exhausted: "Today's reading budget is used up",
  cap_pages: "The search stopped at its page limit",
  cap_calls: "The search stopped at its call limit",
  reader_unavailable: "The page reader is resting right now",
  header_failed: "The sheet header couldn't be read, so the district and image number are shown instead",
} as const satisfies Record<Notice, string>;

// ---------- record page: labels, summary, service states (task 3.13) ----------

/** The Covered_City as the Record_Page heading shows it. */
export const CITY_LABEL: Record<"manhattan" | "boston", string> = {
  manhattan: "Manhattan, New York",
  boston: "Boston, Massachusetts",
};

/** The `city` text of a Resolve_Request for a Record_URL city (an alias of the Covered_City, see coverage.json). */
export const CITY_QUERY: Record<"manhattan" | "boston", string> = { manhattan: "Manhattan", boston: "Boston" };

export const FACT_LABEL = {
  city: "City",
  district: "District",
  sheet: "Sheet",
  date: "Enumerated",
} as const;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Req 8.17: the summary sentence, built only from counts of the result (persons, Household_Groups, sheets). The
 * second sentence is fixed text about how the names are set.
 */
export function summaryText(c: { persons: number; households: number; sheets: number }): string {
  return `${plural(c.persons, "person", "people")} in ${plural(c.households, "household", "households")}, read from ${plural(c.sheets, "sheet", "sheets")}. Every name below is set as the enumerator wrote it.`;
}

/** Shown when a result has matches but no person that can be shown with its source line (Req 8.10). */
export const NO_SHOWN_PERSONS = "No person can be shown for this address with the line they were read from.";

/** The heading of the unit column of a Household_Group whose unit was written: the unit follows as written. */
export const UNIT_LABEL = "Unit as written";

export const SEGMENT_NOT_READ_TEXT = (sheet: string, first: number, last: number): string =>
  `Lines ${first}\u2013${last} of sheet ${sheet} were not read.`;

export const STREET_AS_WRITTEN = "Street as written";

export const SHOW_PERSON_REPORT = "Report this line";

export const PROGRESS_TEXT = {
  resolving: "Finding the 1950 district\u2026",
  starting: "Opening the district\u2019s pages\u2026",
  reading: "Reading the matching lines\u2026",
  cancel: "Cancel the search",
  /** Req 6.5: `Found \u00b7 74 \u00b7 2 lines`. */
  found: (house: string, lines: number): string => `Found \u00b7 ${house} \u00b7 ${lines} ${lines === 1 ? "line" : "lines"}`,
  /** Polite live region (Req 6.8): a change of ED, and the end of the scan. */
  announceEd: (ed: string): string => `Reading district ${ed}.`,
  announceEnd: (found: string | null): string => (found === null ? "The scan has finished." : `The scan has finished. ${found}`),
  /** The found line shown for a moment in the lamp frame. */
  foundAlt: "The matching line, as written on the 1950 census page",
  /** `District 31-533 \u00b7 3 of 27 sheets scanned`. */
  scanning: (ed: string, scanned: number, total: number): string =>
    `District ${ed} \u00b7 ${scanned} of ${total} sheets scanned`,
} as const;

/**
 * The text of each Service_State (Req 16). The Service_State component of task 7.4 owns the final table (next UTC
 * midnight, unchecked Pages). Until then these are the fixed sentences of the requirements and plain fallbacks.
 */
export const SERVICE_TEXT: Record<
  "budget_exhausted" | "rate_limited" | "reader_unavailable" | "source_unavailable" | "geocoder_unavailable" | "network_error",
  string
> = {
  budget_exhausted: "Today's reading budget is used up",
  rate_limited: "Too many requests right now. Please wait a minute and try again.",
  reader_unavailable: "The page reader is resting right now",
  source_unavailable: "The National Archives image store did not answer. Please try again.",
  geocoder_unavailable: "The Census address service isn't answering right now",
  network_error: "The search could not be completed. Please check your connection and try again.",
};

export const TRY_AGAIN = "Try again";

/** Req 16.7. */
export const FETCH_FAILED_TEXT = "The National Archives image store did not return these pages.";

export const uncheckedPagesText = (ed: string, n: number): string =>
  `District ${ed}: ${plural(n, "page", "pages")} not checked`;

// ---------- the Then_And_Now_Map (design section 10, Requirement 13) ----------

export const MAP_TEXT = {
  /** Req 13.10: replaces the map when the Candidate geometry is null. */
  nullGeometry: "This district's outline couldn't be rebuilt from its 1950 description",
  /** Req 13.12: the legend items. */
  legendOutline: "1950 district outline",
  legendAddress: "Address",
  legendVanished: "Street segment where the address stood, no longer on the map",
  /** The tile could not be loaded (no manifest entry, a network error or a bad file). The outline is still drawn. */
  fetchFailure: "Today's streets couldn't be loaded. The 1950 outline is shown without them.",
  sidesHeading: "Bounded by",
  heading: "Then and now",
} as const;

/** Req 13.11: the accessible name of the map, naming the ED and the streets of its Sides. */
export function mapLabel(
  districts: readonly { ed: string; sides: readonly string[] }[],
  address: string,
  mapped: boolean,
  vanished: boolean,
): string {
  const parts = districts.map((d) =>
    d.sides.length > 0 ? `${d.ed}, bounded by ${d.sides.join(", ")}` : `${d.ed}`,
  );
  const base = `Map of 1950 district${districts.length === 1 ? "" : "s"} ${parts.join("; ")}`;
  const mark = mapped
    ? `. ${address} is marked${vanished ? ", " + VANISHED_ADDRESS_LABEL : ""}`
    : vanished
      ? `. ${address}, ${VANISHED_ADDRESS_LABEL}`
      : "";
  return `${base}${mark}`;
}
