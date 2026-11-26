// The Here_Route core: query validation, Reverse_Lookup and the 1950 districts of a place.
// Spec: .kiro/specs/nyc-map/design.md section 16.3 and Data Models (`lib/here/here.ts`); requirements 43.1, 43.3,
// 43.4, 43.5, 43.6, 30.6, 30.9.
//
//   parseHereQuery(new URLSearchParams("lat=40.72716&lon=-73.98672")) -> { kind: "point", lat: 40.72716, lon: -73.98672 }
//   answerHere(data, query)                                           -> HereResponse, or null for an unknown BBL
//
// Pure over loaded data: no I/O, no network, no environment variable. `buildHereData` takes the parsed Lot_Index
// and the Manhattan outlines (resolver dataset) and builds the Lot_Points, the Reverse_Grid and the BBL map once.
// The answer holds no person value and no race information (Req 30.6, 30.9): only lot facts and outline Sides.
//
// This group fills `lot` and `districts`; `neighbourhood`, `landmark`, `vanished` and `lot.name_1950` stay null until
// task 9.3 adds the Map_Data server copies.

import type { CityDataset } from "../resolver/dataset";
import { compareEd } from "../resolver/dataset";
import { pointInPolygon } from "../resolver/geometry";
import type { Bbl, LotIndex } from "../lot/lotIndex";
import { lotPoints, type LotPoint } from "../lot/lotPoints";
import { buildGrid, nearestLot, type ReverseGrid } from "../lot/reverseGrid";
import { MANHATTAN_TILE_BOUNDS } from "../tiles/bounds";

export interface HereLot {
  bbl: Bbl;
  address: string;
  search_address: string;
  year: number;
  approximate: boolean;
  conflict: boolean;
  lat: number;
  lon: number;
  name_1950: string | null;
  /** The lowest house number of a range lot (the number the Place_Action searches, Q29); null for one number. */
  range_lowest: string | null;
}

export interface HereDistrict {
  ed: string;
  sides: string[];
}

export interface HereResponse {
  lot: HereLot | null;
  /** Every Manhattan outline containing the Lot_Point centroid (or the position when `lot` is null), by ED. */
  districts: HereDistrict[];
  neighbourhood: { name: string; name_today: string | null } | null;
  landmark: { id: string; name: string; distance_m: number } | null;
  vanished: { name: string; from: string; to: string } | null;
}

export type HereQuery = { kind: "point"; lat: number; lon: number } | { kind: "bbl"; bbl: Bbl };

export const COORD_RE = /^-?\d{1,3}(\.\d{1,6})?$/;
export const BBL_RE = /^1\d{9}$/;
/** Decimal places the position is rounded to before the lookup (Req 43.6); the client rounds the same way. */
export const POSITION_DECIMALS = 5;

const BAD = { error: "bad_request" } as const;

/** Rounds to POSITION_DECIMALS places (half away from zero on the scaled value, so -x rounds like x). */
export function roundPosition(v: number): number {
  const s = 10 ** POSITION_DECIMALS;
  const r = Math.sign(v) * Math.round(Math.abs(v) * s);
  return r / s + 0; // + 0 turns -0 into 0
}

/** True when the position lies inside the Manhattan_Tile_Bounds, edges included. */
export function insideTileBounds(lat: number, lon: number): boolean {
  const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/**
 * Validates a Here_Route query (Req 43.5): exactly `lat` and `lon`, each once, each matching COORD_RE, the
 * position inside the Manhattan_Tile_Bounds; or exactly `bbl`, once, matching BBL_RE. Any other key, a repeated
 * key, a missing partner or `bbl` mixed with `lat`/`lon` is a bad request. The position is returned rounded to
 * 5 decimals; the bounds are checked on the value as written.
 */
export function parseHereQuery(params: URLSearchParams): HereQuery | typeof BAD {
  const keys = [...params.keys()];
  const count = (k: string): number => keys.filter((x) => x === k).length;
  if (keys.length === 1 && count("bbl") === 1) {
    const bbl = params.get("bbl") as string;
    return BBL_RE.test(bbl) ? { kind: "bbl", bbl } : BAD;
  }
  if (keys.length !== 2 || count("lat") !== 1 || count("lon") !== 1) return BAD;
  const latText = params.get("lat") as string;
  const lonText = params.get("lon") as string;
  if (!COORD_RE.test(latText) || !COORD_RE.test(lonText)) return BAD;
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!insideTileBounds(lat, lon)) return BAD;
  return { kind: "point", lat: roundPosition(lat), lon: roundPosition(lon) };
}

/** The loaded data the Here_Route answers from, built once per function instance. */
export interface HereData {
  points: readonly LotPoint[];
  grid: ReverseGrid;
  byBbl: ReadonlyMap<Bbl, LotPoint>;
  manhattan: CityDataset;
}

export function buildHereData(index: LotIndex, manhattan: CityDataset): HereData {
  const points = lotPoints(index);
  const byBbl = new Map<Bbl, LotPoint>();
  for (const p of points) byBbl.set(p.bbl, p);
  return { points, grid: buildGrid(points), byBbl, manhattan };
}

/** Every Manhattan outline whose polygon contains the position (boundary counted as inside), sorted by ED. */
export function districtsAt(manhattan: CityDataset, lat: number, lon: number): HereDistrict[] {
  return manhattan
    .outlinesInBox(lon, lat, lon, lat)
    .filter((o) => o.geometry !== null && pointInPolygon({ lat, lon }, o.geometry.coordinates[0]))
    .sort((a, b) => compareEd(a.ed, b.ed))
    .map((o) => ({ ed: o.ed, sides: [...o.sides] }));
}

function hereLot(p: LotPoint): HereLot {
  return {
    bbl: p.bbl,
    address: p.address,
    search_address: p.searchAddress,
    year: p.entry.year,
    approximate: p.entry.approximate,
    conflict: p.entry.conflict,
    lat: roundPosition(p.lat),
    lon: roundPosition(p.lon),
    name_1950: null,
    range_lowest: p.isRange ? p.lowest : null,
  };
}

function answerFor(data: HereData, p: LotPoint | null, lat: number, lon: number): HereResponse {
  const at = p === null ? { lat, lon } : { lat: p.lat, lon: p.lon };
  return {
    lot: p === null ? null : hereLot(p),
    districts: districtsAt(data.manhattan, at.lat, at.lon),
    neighbourhood: null,
    landmark: null,
    vanished: null,
  };
}

/**
 * The Here_Route answer for a validated query (Req 43.1, 43.3, 43.4): the nearest Lot_Point within the
 * Reverse_Radius of the (already rounded) position, or the Lot_Point of the BBL. Null only for a BBL no Lot_Point
 * has (HTTP 404).
 */
export function answerHere(data: HereData, q: HereQuery): HereResponse | null {
  if (q.kind === "bbl") {
    const p = data.byBbl.get(q.bbl);
    return p === undefined ? null : answerFor(data, p, p.lat, p.lon);
  }
  return answerFor(data, nearestLot(data.grid, q.lat, q.lon), q.lat, q.lon);
}
