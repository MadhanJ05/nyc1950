// The Suggestion_Index file format: the contract between the Suggestion_Builder (app/scripts/suggest-build.ts)
// and the suggestion query (app/src/lib/ui/suggest.ts). Browser-safe: no Node imports.
// Spec: .kiro/specs/experience/design.md section 2 ("Format"), requirements 3.x and 4.x.
//
// File layout (one file for both cities, so the browser loads a single hashed file):
//
//   /suggest/current.json            {"file":"index.<sha8>.json"}                  (max-age=300)
//   /suggest/index.<sha8>.json       {"cities":{"boston":{...},"manhattan":{...}},"v":1}   (immutable)
//
// Keys of every object are sorted and there is no timestamp, so the bytes depend on the inputs only.
//
//   cities.<city>.label     "Manhattan" | "Boston"
//   cities.<city>.streets   SuggestEntry[], sorted by display, then matchKey, then also
//
// SuggestEntry = [display, matchKey, vanished, also]
//   display   The street name to show and to fill into the form: a Current_Street spelling of the Street_Name_List
//             or Alias_Table `new` name, or the 1950 spelling (as written in the outline sides) of a Vanished or
//             Undecided street.
//   matchKey  `dir|core|type` of the Street_Normalizer after ordinal removal (`7th` -> `7`), see `matchKeyOf`.
//             Lower-case. `dir` and `type` may be empty ("|amsterdam|ave", "e|7|st", "|walley|").
//   vanished  1 for a Vanished_Street (Vanished_Label), else 0. Undecided streets have 0.
//   also      "" or the text shown beside the name: "also: <other name>" for an Alias_Table pair.
//
// An Alias_Table pair (old -> new) gives TWO entries for the Current_Street `new`:
//   [new, matchKeyOf(new), 0, "also: <old>"]   and   [new, matchKeyOf(old), 0, "also: <old>"]
// so a query that matches either name returns the Current_Street, with the other name as "also" text. When `new` has
// several `old` names, `also` lists them joined by ", " (`also: A, B`) in the same order in both rows.

import { normalize } from "../resolver/streetKey";
import { canonicalStreet } from "../reader/validate";

export const SUGGEST_INDEX_VERSION = 1;

/** The Covered_Cities of the index, in key order. */
export type SuggestCity = "boston" | "manhattan";

/** `[display, matchKey, vanished, also]`, see the file header. */
export type SuggestEntry = readonly [display: string, matchKey: string, vanished: 0 | 1, also: string];

export interface SuggestCityIndex {
  label: string;
  streets: SuggestEntry[];
}

export interface SuggestIndex {
  v: typeof SUGGEST_INDEX_VERSION;
  cities: Record<SuggestCity, SuggestCityIndex>;
}

/** The body of `/suggest/current.json`. */
export interface SuggestPointer {
  file: string;
}

/** Display names of the cities, as written in `cities.<city>.label`. */
export const SUGGEST_CITY_LABELS: Readonly<Record<SuggestCity, string>> = Object.freeze({
  boston: "Boston",
  manhattan: "Manhattan",
});

/**
 * The matchKey of a street name: `dir|core|type` of `normalize()` after ordinal removal
 * (`canonicalStreet`, the same removal Street_Match applies). `null` when the name does not normalize or has an
 * empty core. The query side must build the key of the typed street text with this function, so that the key of
 * "7th St" equals the key stored for "E 7th St" minus the direction ("|7|st" against "e|7|st").
 */
export function matchKeyOf(name: string): string | null {
  const k = normalize(canonicalStreet(name));
  if (k === null || k.core === "") return null;
  return `${k.dir}|${k.core}|${k.type}`;
}

/** Split a stored matchKey back into its three parts. `core` may contain spaces but never `|`. */
export function splitMatchKey(key: string): { dir: string; core: string; type: string } {
  const [dir = "", core = "", type = ""] = key.split("|");
  return { dir, core, type };
}
