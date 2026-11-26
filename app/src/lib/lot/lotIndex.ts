// Lot_Index lookup: the Lot_Key of an address and the Lot_Match in a parsed Lot_Index.
// Spec: .kiro/specs/nyc-map/design.md (Data Models, `lib/lot/lotIndex.ts`; section 16; note N6);
// requirements 19.2, 19.8, 19.11.
//
// Pure: no I/O, no environment variable, never throws. The server loader of the committed file is
// `./loadLotIndex.ts` (marked `server-only`); this module holds no data, so the Lot_Index_Builder, the
// census-mcp tool and the tests import it without pulling the index into any bundle.
//
// The Street_Key comes from the reader's `keyOf()` (the resolver's Street_Normalizer after ordinal removal,
// design N6), so PLUTO's `74 EAST 7 STREET` and a typed "74 E 7th St" give the same Lot_Key `74|e 7 st`.

import { format } from "../resolver/streetKey";
import { keyOf, keysMatch, type AliasIndex } from "../reader/match";

/** A Borough-Block-Lot: 10 digits, starting with 1 in Manhattan. */
export type Bbl = string;

/** One Lot_Entry (requirement 19.3): exactly these six fields. */
export interface LotEntry {
  bbl: Bbl;
  year: number;
  approximate: boolean;
  conflict: boolean;
  lat: number;
  lon: number;
}

/** `<house trimmed and upper-cased>|<format(keyOf(street))>`, e.g. `74|e 7 st`, `97 1/2|w 64 st`. */
export type LotKey = string;

export type LotIndex = Readonly<Record<LotKey, LotEntry>>;

/**
 * On-disk form of one Lot_Entry in `data/ref/lot_index.json`: the six fields as a tuple in this order,
 * `[bbl, year, approximate, conflict, lat, lon]`. The object form (about 4.8 MB for Manhattan) exceeds the 4 MB
 * cap of requirement 19.9; the tuple form is about 2.8 MB. The server loader expands each tuple back into a
 * six-field LotEntry, so no other module sees the tuple.
 */
export const LOT_ENTRY_ORDER = ["bbl", "year", "approximate", "conflict", "lat", "lon"] as const;
export type LotEntryTuple = [bbl: Bbl, year: number, approximate: boolean, conflict: boolean, lat: number, lon: number];

export const lotEntryToTuple = (e: LotEntry): LotEntryTuple => [e.bbl, e.year, e.approximate, e.conflict, e.lat, e.lon];

/** The LotEntry of an on-disk tuple, or null when it is not a valid one. Never throws. */
export function lotEntryFromTuple(v: unknown): LotEntry | null {
  if (!Array.isArray(v) || v.length !== LOT_ENTRY_ORDER.length) return null;
  const [bbl, year, approximate, conflict, lat, lon] = v as unknown[];
  if (typeof bbl !== "string" || !/^\d{10}$/.test(bbl)) return null;
  if (!Number.isInteger(year) || typeof approximate !== "boolean" || typeof conflict !== "boolean") return null;
  if (typeof lat !== "number" || !Number.isFinite(lat) || typeof lon !== "number" || !Number.isFinite(lon)) return null;
  return { bbl, year: year as number, approximate, conflict, lat, lon };
}

/** House part of a Lot_Key: trimmed, inner whitespace collapsed, upper-cased; null when it has no digit or a `|`. */
function houseOf(house: string): string | null {
  const h = house.trim().replace(/\s+/g, " ").toUpperCase();
  if (!/[0-9]/.test(h) || h.includes("|")) return null;
  return h;
}

/**
 * The Lot_Key of a house number and street, or null when either is unusable: a house number with no digit
 * (or a `|`), or a street with no Street_Key or an empty core. Never throws.
 */
export function lotKey(house: string, street: string): LotKey | null {
  if (typeof house !== "string" || typeof street !== "string") return null;
  const h = houseOf(house);
  if (h === null) return null;
  const k = keyOf(street);
  if (k === null || k.core === "") return null;
  return `${h}|${format(k)}`;
}

/** Own-property read, so a key such as `__proto__` or `constructor` never hits Object.prototype. */
const entryAt = (index: LotIndex, key: LotKey): LotEntry | null =>
  Object.hasOwn(index, key) ? index[key] : null;

/**
 * The Lot_Match of an address (glossary): the Lot_Entry of its Lot_Key, else the first Manhattan Alias_Table
 * entry (in table order) that relates the street to a name with a Lot_Entry for the same house number,
 * either way round under `keysMatch`. At most one entry; null when there is none or the address is unusable.
 */
export function lotMatch(index: LotIndex, house: string, street: string, aliases: AliasIndex): LotEntry | null {
  const key = lotKey(house, street);
  if (key === null) return null;
  const direct = entryAt(index, key);
  if (direct !== null) return direct;
  const h = key.slice(0, key.indexOf("|"));
  const k = keyOf(street);
  if (k === null) return null;
  for (const p of aliases.manhattan ?? []) {
    const other = keysMatch(p.old, k) ? p.new : keysMatch(p.new, k) ? p.old : null;
    if (other === null || other.core === "") continue;
    const hit = entryAt(index, `${h}|${format(other)}`);
    if (hit !== null) return hit;
  }
  return null;
}
