// Fixed texts and small pure helpers of the screens (experience spec, design section 4).
// Browser-safe: no Node imports. Later groups add the record, notice and service-state texts here.

import coverage from "../../../data/coverage.json";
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
