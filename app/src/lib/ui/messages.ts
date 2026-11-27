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

/**
 * A list of line numbers as read aloud (nyc-map Req 1.4): runs of three or more consecutive lines collapse to a range,
 * the last two parts are joined by "and". [11, 13, 14] gives "11, 13 and 14"; [5, 6, 7, 9] gives "5\u20137 and 9".
 */
export function lineList(lines: readonly number[]): string {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    if (j - i >= 2) parts.push(`${sorted[i]}\u2013${sorted[j]}`);
    else for (let k = i; k <= j; k++) parts.push(`${sorted[k]}`);
    i = j + 1;
  }
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Req 8.15, nyc-map Req 1.3: "No person recorded on line(s) …". Empty for no lines. */
export function noPersonLinesText(lines: readonly number[]): string {
  if (lines.length === 0) return "";
  const single = new Set(lines).size === 1;
  return `No person recorded on ${single ? "line" : "lines"} ${lineList(lines)}`;
}

/** nyc-map Req 1.2: the Unread_Line statement naming its lines. Empty for no lines. */
export function unreadLinesText(lines: readonly number[]): string {
  if (lines.length === 0) return "";
  return new Set(lines).size === 1 ? `This line wasn't read: line ${lineList(lines)}` : `These lines weren't read: lines ${lineList(lines)}`;
}

/** Line_Accounting: "N line(s) couldn't be shown" for person lines the record cannot show (experience Req 8.10). */
export const cannotShowLinesText = (n: number): string => `${n} ${n === 1 ? "line" : "lines"} couldn't be shown`;

/** Alt text of the Line_Crop of an Unread_Line. */
export const unreadAlt = (line: number): string => `Handwritten line ${line}, not read`;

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
  built: "Building there today",
} as const;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Req 8.17: the summary sentence, built only from counts of the result (persons, Household_Groups, sheets). The
 * second sentence is fixed text about how the names are set.
 */
export function summaryText(c: { persons: number; households: number; sheets: number }): string {
  return `${plural(c.persons, "person", "people")} in ${plural(c.households, "household", "households")}, read from ${plural(c.sheets, "sheet", "sheets")}. Every name below is set as the enumerator wrote it.`;
}

// ---------- Not-found and partial answers (Req 36 to 39; no choice, no district list) ----------
/** At most this many `also_on` entries are listed (nyc-map Req 2.2). */
export const ALSO_ON_SHOWN = 5;
export const ANSWER_TEXT = {
  headingNotFound: "We didn't find this address on the pages we read",
  headingPartial: "We couldn't read every page for this address",
  pagesReadSummary: "Pages we read",
  districtLine: (ed: string, read: number, total: number, place: string | null): string =>
    `District ${ed}${place ? ` \u00b7 ${place}` : ""} \u00b7 ${read} of ${total} pages`,
  images: (ranges: string): string => (ranges.includes("\u2013") || ranges.includes(",") ? `images ${ranges}` : `image ${ranges}`),
  nearbyHeading: (street: string): string => `Nearby on ${street}`,
  nearbyLabel: "Nearby number, not the address you asked for",
  withheld: (n: number): string => `${n} ${n === 1 ? "line" : "lines"} withheld on request`,
  /** nyc-map Req 2.2: one line per `also_on` entry, in order, at most 5, then "and {k} more". No line count. */
  alsoOn: (entries: readonly { ed: string; image_index: number; first_line: number }[]): string[] => {
    const shown = entries
      .slice(0, ALSO_ON_SHOWN)
      .map((e) => `Also written in district ${e.ed}, image ${e.image_index}, line ${e.first_line}`);
    return entries.length > ALSO_ON_SHOWN ? [...shown, `and ${entries.length - ALSO_ON_SHOWN} more`] : shown;
  },
  reasonsHeading: "What the pages show",
  mapHeading: "Districts we searched",
  budgetStop: "Today's reading limit was reached. The pages already read are saved, so searching again tomorrow continues from here.",
  retry: "Search again",
  retryHint: "A new search reuses every page already read.",
  unknownReason: "",
} as const;

/** One line per unread cause of a partial answer (Req 38.2). `{n}` pages. */
export const CAUSE_TEXT: Readonly<Record<"fetch_failed" | "scan_failed" | "cap_pages" | "cap_calls" | "daily_budget", (n: number) => string>> = {
  fetch_failed: (n) => `${plural(n, "page", "pages")} could not be loaded`,
  scan_failed: (n) => `${plural(n, "page", "pages")} could not be read`,
  cap_pages: (n) => `${plural(n, "page", "pages")} came after the page limit of one search`,
  cap_calls: (n) => `${plural(n, "page", "pages")} came after the call limit of one search`,
  daily_budget: (n) => `${plural(n, "page", "pages")} were not read because today's reading limit was reached`,
};

/** The five reasons the pages can give (page-reader Req 26): fragments only, never a guess about what happened after 1950. */
export function reasonText(code: string, evidence: Record<string, unknown>, street: string): string | null {
  switch (code) {
    case "street_not_on_pages":
      return `None of these pages lists ${street}.`;
    case "number_gap":
      return `On these pages the numbers on ${street} go from ${String(evidence.a)} to ${String(evidence.b)}.`;
    case "above_highest_number":
      return `The highest number on ${street} in these pages is ${String(evidence.n)}.`;
    case "below_lowest_number":
      return `The lowest number on ${street} in these pages is ${String(evidence.n)}.`;
    case "blank_address_lines":
      return `On ${String(evidence.pages)} of these pages some lines have no house number or street written; the address may be on one of them.`;
    default:
      return null;
  }
}

// ---------- Couldn't place it, not covered, disambiguation, invalid input (Req 15) ----------

/** The two Exhibition_Pages, offered where a visitor may want a street that is read in full (Req 15.1). */
export const EXHIBITION_LINKS = [
  { href: "/erased/west-end", label: "West End, Boston" },
  { href: "/erased/san-juan-hill", label: "San Juan Hill, Manhattan" },
] as const;

export const NOT_PLACED_TEXT = {
  /** Req 15.1. */
  heading: "We couldn't place this address in 1950",
  /** Said under every not-placed message: an honest miss is better than a wrong family (no person is ever shown here). */
  kind: "We would rather tell you so than show you a family that did not live there.",
  exhibitionsLead: "Two neighborhoods are read street by street. You can browse them:",
  /** The lead when the resolver gives no reason of its own: the two reasons of the design (Req 15.1). */
  defaultReason: "It may lie outside the districts we cover.",
  anotherAddress: "Try another address",
} as const;

/** The resolver's opening sentence, which only repeats the heading. */
const NOT_PLACED_OPENING = /^\s*we couldn['\u2019]t place this address\.?\s*/i;

/**
 * The one lead of the Not_Placed_Screen (Req 15.1): the Resolve_Response message without its opening sentence (the
 * heading says it already), or the default reason when nothing else remains. It never repeats the heading.
 */
export function notPlacedLead(message: string): string {
  const rest = message.replace(NOT_PLACED_OPENING, "").trim();
  return rest !== "" ? rest : NOT_PLACED_TEXT.defaultReason;
}

export const NOT_COVERED_TEXT = {
  /** Req 15.3. */
  heading: "We only cover Manhattan and Boston for now",
  chipsLead: "Try one of these:",
  anotherAddress: "Try another address",
} as const;

/** Fixture_Mode only (Req 24.7): an address that is not among the recorded ones. The example is TRY_EXAMPLES[0]. */
export const FIXTURE_MISS_TEXT = {
  heading: "Offline demo",
  body: `This copy of the app runs on recorded data, so it only knows the addresses recorded for the demo. Try ${exampleText(TRY_EXAMPLES[0])}.`,
  trySearch: `Search ${exampleText(TRY_EXAMPLES[0])}`,
  anotherAddress: "Try another address",
} as const;

/** Req 15.4: the inline error of each field that the resolver named in `invalid_fields`. */
export const INVALID_TEXT = {
  address: "That street address could not be read. Check it and try again.",
  city: "That city or neighborhood could not be read. Check it and try again.",
  zip: "That ZIP code could not be read. Use five digits, for example 10003.",
} as const;

/** Shown when a result has matches but no person that can be shown with its source line (Req 8.10). */
export const NO_SHOWN_PERSONS = "No person can be shown for this address with the line they were read from.";

/** The heading of the unit column of a Household_Group whose unit was written: the unit follows as written. */
export const UNIT_LABEL = "Unit as written";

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
  /** The primary ledger line of a one-ED Lookup (nyc-map Req 4.1): `District 31-533 \u00b7 sheet 3 of 27`. */
  // nyc-map task 8.4 (Req 4.4): before the first sheet is finished the line counts the sheets, so it never reads
  // "sheet 0 of n".
  scanning: (ed: string, scanned: number, total: number): string =>
    scanned < 1 ? `District ${ed} \u00b7 ${total} ${total === 1 ? "sheet" : "sheets"}` : `District ${ed} \u00b7 sheet ${scanned} of ${total}`,
} as const;

/**
 * The fixed text of each Service_State (Req 16). `budget_exhausted` is completed with the next UTC midnight by
 * lib/ui/serviceState.ts; the Service_State component shows the table.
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

/** Said under the budget text when a result was already returned (Req 16.1). */
export const RESULTS_BELOW = "What was already read is shown below.";

/**
 * Req 16.1: the fixed budget text, then when reading starts again (the next UTC midnight in the visitor's local
 * time, e.g. "8:00 PM EDT tomorrow") and, when there is a result, that it is kept.
 */
export const budgetResetText = (fixed: string, localTime: string, kept: string | null): string =>
  `${fixed}. Reading starts again at ${localTime} (midnight UTC).${kept === null ? "" : ` ${kept}`}`;

/** Req 16.2: the heading over the file names of the Pages a capped search left unchecked. */
export const UNCHECKED_LIST_HEADING = "Pages left unchecked";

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
  legendStreets: "Today's streets",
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
