// Lot_Points, the Display_Address and the Search_Address, derived from the Lot_Index with no new field.
// Spec: .kiro/specs/nyc-map/design.md section 16.1 and Data Models (`lib/lot/lotPoints.ts`); note N6;
// requirements 19.12, 19.14, 43.1.
//
//   lotPoints({ "74|e 7 st": {...} })          -> [{ bbl, address: "74 E 7th St", searchAddress: "74 E 7th St, Manhattan", ... }]
//   displayAddress(["242|w 64 st", "248|w 64 st"]) -> "242–248 W 64th St"
//
// Pure: no I/O, no environment variable, never throws on index data. It imports only the pure Street_Normalizer
// and the pure Lot_Index module, never the server loader, so the Reverse_Grid, the tests and the census-mcp
// tool can use it.

import { normalize, type StreetKey } from "../resolver/streetKey";
import { canonicalStreet } from "../reader/validate";
import type { Bbl, LotEntry, LotIndex, LotKey } from "./lotIndex";

/** One `display` entry of the Street_Name_Table (Req 38.1): a TIGER FULLNAME and the name to show for it. */
export interface DisplayEntry {
  tiger: string;
  display: string;
}

/** The `display` list of the Street_Name_Table, in table order. Absent or empty: no replacement. */
export type DisplayTable = readonly DisplayEntry[];

export interface LotPoint {
  bbl: Bbl;
  /** Mean `lat` and `lon` of the BBL's Lot_Entries. */
  lat: number;
  lon: number;
  /** Every Lot_Key of the BBL, sorted. */
  keys: LotKey[];
  /** Display_Address, e.g. "74 E 7th St" or "242–248 W 64th St". */
  address: string;
  /** "74 E 7th St, Manhattan": the Display_Address with the lowest number of a range. */
  searchAddress: string;
  /** True when the chosen street's Lot_Keys hold more than one house number. */
  isRange: boolean;
  /** The lowest house number of the chosen street, as written in the Lot_Key. */
  lowest: string;
  /** The Lot_Entry of the lowest house number of the chosen street (the number the Search reads). */
  entry: LotEntry;
}

export const SEARCH_CITY = "Manhattan";
export const RANGE_DASH = "\u2013";

interface ParsedKey {
  key: LotKey;
  house: string;
  street: string;
}

function parseKey(key: LotKey): ParsedKey | null {
  if (typeof key !== "string") return null;
  const bar = key.indexOf("|");
  if (bar <= 0 || bar === key.length - 1) return null;
  return { key, house: key.slice(0, bar), street: key.slice(bar + 1) };
}

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Numeric order of house numbers as the Lot_Index writes them (`15`, `15A`, `22 1/2`): the leading integer, then
 * a half, then the rest of the text, then the text itself. `9` precedes `10`; `22` precedes `22 1/2` and `22A`.
 */
export function compareHouse(a: string, b: string): number {
  const pa = /^(\d+)(.*)$/.exec(a);
  const pb = /^(\d+)(.*)$/.exec(b);
  if (pa === null || pb === null) return pa !== null ? -1 : pb !== null ? 1 : cmpStr(a, b);
  const na = BigInt(pa[1]);
  const nb = BigInt(pb[1]);
  if (na !== nb) return na < nb ? -1 : 1;
  const ha = /1\/2/.test(pa[2]) ? 1 : 0;
  const hb = /1\/2/.test(pb[2]) ? 1 : 0;
  if (ha !== hb) return ha - hb;
  return cmpStr(pa[2].trim(), pb[2].trim()) || cmpStr(a, b);
}

/** English ordinal suffix of a non-negative integer written in digits: 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st. */
export function ordinal(digits: string): string {
  const n2 = Number(digits.slice(-2));
  const n1 = n2 % 10;
  const suffix = n2 >= 11 && n2 <= 13 ? "th" : n1 === 1 ? "st" : n1 === 2 ? "nd" : n1 === 3 ? "rd" : "th";
  return `${digits}${suffix}`;
}

const titleWord = (w: string): string => (w === "" ? w : w[0].toUpperCase() + w.slice(1));

/**
 * The street of a Street_Key as a person writes it: direction in capitals, the core in title case with the
 * ordinal restored on a numeric core (`7` -> `7th`, the inverse of the ordinal removal suggest.ts and keyOf()
 * apply), the type in title case. `{ dir: "e", core: "7", type: "st" }` -> "E 7th St".
 */
export function formatStreetKey(k: StreetKey): string {
  const core = /^\d+$/.test(k.core) ? ordinal(k.core) : k.core.split(" ").map(titleWord).join(" ");
  return [k.dir.toUpperCase(), core, titleWord(k.type)].filter((p) => p !== "").join(" ");
}

const keyText = (k: StreetKey): string => [k.dir, k.core, k.type].filter((p) => p).join(" ");

// Street_Keys of a Display_Table, built once per table object.
const displayMaps = new WeakMap<DisplayTable, Map<string, string>>();

function displayMap(table: DisplayTable): Map<string, string> {
  let m = displayMaps.get(table);
  if (m !== undefined) return m;
  m = new Map();
  for (const e of table) {
    if (typeof e?.tiger !== "string" || typeof e.display !== "string" || e.display.trim() === "") continue;
    // The Lot_Key street part has its ordinals removed (keyOf), so the TIGER name is keyed the same way.
    const k = normalize(canonicalStreet(e.tiger));
    if (k === null || k.core === "") continue;
    const text = keyText(k);
    if (!m.has(text)) m.set(text, e.display.trim()); // first entry in table order wins
  }
  displayMaps.set(table, m);
  return m;
}

/** The Display_Name of the street part of a Lot_Key (`e 7 st`), with the `display` replacement when one applies. */
export function displayStreet(street: string, display?: DisplayTable): string {
  const k = normalize(street);
  if (k === null) return street;
  const replaced = display !== undefined ? displayMap(display).get(keyText(k)) : undefined;
  return replaced ?? formatStreetKey(k);
}

interface Chosen {
  street: string;
  houses: string[]; // sorted by compareHouse, distinct
  lowestKey: LotKey;
}

/** The street with the most Lot_Keys, then the lexically lowest, and its house numbers. Null with no usable key. */
function chooseStreet(keys: readonly LotKey[]): Chosen | null {
  const byStreet = new Map<string, ParsedKey[]>();
  for (const key of keys) {
    const p = parseKey(key);
    if (p === null) continue;
    const list = byStreet.get(p.street);
    if (list === undefined) byStreet.set(p.street, [p]);
    else if (!list.some((q) => q.key === p.key)) list.push(p);
  }
  let best: [string, ParsedKey[]] | null = null;
  for (const item of byStreet) {
    if (best === null || item[1].length > best[1].length || (item[1].length === best[1].length && item[0] < best[0])) {
      best = item;
    }
  }
  if (best === null) return null;
  const sorted = [...best[1]].sort((a, b) => compareHouse(a.house, b.house));
  const houses: string[] = [];
  for (const p of sorted) if (!houses.includes(p.house)) houses.push(p.house);
  return { street: best[0], houses, lowestKey: sorted[0].key };
}

function houseText(houses: readonly string[]): string {
  return houses.length === 1 ? houses[0] : `${houses[0]}${RANGE_DASH}${houses[houses.length - 1]}`;
}

/**
 * The Display_Address of the Lot_Keys of one lot: the house number, or the lowest and highest joined by an en
 * dash, then the Display_Name of the street. `["74|e 7 st"]` -> "74 E 7th St". "" when no key is usable.
 */
export function displayAddress(keys: readonly LotKey[], display?: DisplayTable): string {
  const c = chooseStreet(keys);
  return c === null ? "" : `${houseText(c.houses)} ${displayStreet(c.street, display)}`;
}

/** The Search_Address of the Lot_Keys of one lot: the lowest house number, the Display_Name, `, Manhattan`. */
export function searchAddress(keys: readonly LotKey[], display?: DisplayTable): string {
  const c = chooseStreet(keys);
  return c === null ? "" : `${c.houses[0]} ${displayStreet(c.street, display)}, ${SEARCH_CITY}`;
}

/**
 * The Lot_Points of a Lot_Index: one per BBL, sorted by BBL (Req 19.12). Centroid is the mean `lat`/`lon` of
 * the BBL's entries; keys that are malformed (no `|`) are skipped, and a BBL with no usable key forms no point.
 */
export function lotPoints(index: LotIndex, display?: DisplayTable): LotPoint[] {
  const groups = new Map<Bbl, LotKey[]>();
  for (const key of Object.keys(index)) {
    const e = index[key];
    if (parseKey(key) === null || typeof e?.bbl !== "string") continue;
    const list = groups.get(e.bbl);
    if (list === undefined) groups.set(e.bbl, [key]);
    else list.push(key);
  }
  const out: LotPoint[] = [];
  for (const [bbl, keyList] of groups) {
    const keys = [...keyList].sort(cmpStr);
    const c = chooseStreet(keys);
    if (c === null) continue;
    let lat = 0;
    let lon = 0;
    for (const k of keys) {
      lat += index[k].lat;
      lon += index[k].lon;
    }
    const street = displayStreet(c.street, display);
    out.push({
      bbl,
      lat: lat / keys.length,
      lon: lon / keys.length,
      keys,
      address: `${houseText(c.houses)} ${street}`,
      searchAddress: `${c.houses[0]} ${street}, ${SEARCH_CITY}`,
      isRange: c.houses.length > 1,
      lowest: c.houses[0],
      entry: index[c.lowestKey],
    });
  }
  return out.sort((a, b) => cmpStr(a.bbl, b.bbl));
}
