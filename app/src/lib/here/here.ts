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
import { CITY_TILE_BOUNDS } from "../tiles/bounds";
import { format, normalize } from "../resolver/streetKey";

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
  /**
   * The borough the tapped spot (or the Lot_Point) lies in, from the five borough polygons of nyc_boroughs.json (water
   * to the legal line), or null outside New York City (nyc-map task 25: the 1951 aerial covers the whole city, the 1950
   * census on the map covers Manhattan). Absent from an answer built without the borough data.
   */
  borough?: string | null;
  /**
   * The tax lot of a tap in another borough and its Photo_Token (nyc-map task 27): the card shows the lot's 1939–41
   * photo from `/api/photo?bbl=…&t=…`. Only on such an answer, only when GeoSearch found a lot within 50 m.
   */
  photo_lot?: { bbl: string; t: string };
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

/**
 * True when the position lies inside the City_Tile_Bounds, edges included (the Manhattan_Tile_Bounds until 1 Dec 2026:
 * the map now shows the whole city, so a tap anywhere on it gets an answer; only Manhattan has lots and districts).
 */
export function insideTileBounds(lat: number, lon: number): boolean {
  const [w, s, e, n] = CITY_TILE_BOUNDS;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/** One borough of nyc_boroughs.json: its name and its rings (even-odd), [lon, lat]. */
export interface Borough {
  name: string;
  rings: readonly (readonly (readonly [number, number])[])[];
}

/** The borough holding (lat, lon) by the even-odd rule over each borough's rings, or null (outside the city). */
export function boroughAt(boroughs: readonly Borough[], lat: number, lon: number): string | null {
  for (const b of boroughs) {
    let inside = false;
    for (const ring of b.rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) return b.name;
  }
  return null;
}

/**
 * Validates a Here_Route query (Req 43.5): exactly `lat` and `lon`, each once, each matching COORD_RE, the
 * position inside the City_Tile_Bounds (amended 1 Dec 2026); or exactly `bbl`, once, matching BBL_RE. Any other key, a repeated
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
  extras: HereExtras;
}

/** The server copies of the Map_Data the Here_Route reads (task 9.3): Vanished_Streets and the rename stretches. */
export interface HereExtras {
  vanished: { n: string; from: string; to: string; coordinates: [number, number][] }[];
  renames: { today_key: string | null; name_1950: string; stretch: [number, number][][] }[];
  /** The Landmark_Set server copy (`data/landmarks.json`, task 7.x): Point landmarks and Neighbourhood points. */
  landmarks?: { id: string; name: string; geometry: { type: string; coordinates: unknown } }[];
  neighbourhoods?: { id: string; name_1950: string; name_today: string | null; point: [number, number] }[];
  /** The five boroughs (`data/nyc_boroughs.json`, nyc-map task 25). Absent: no `borough` in the answer. */
  boroughs?: Borough[];
}

export const NO_EXTRAS: HereExtras = Object.freeze({ vanished: [], renames: [], landmarks: [], neighbourhoods: [] }) as HereExtras;

/** Ground distance in metres between two positions (equirectangular at the first). */
function groundM(lat: number, lon: number, lat2: number, lon2: number): number {
  return Math.hypot((lon2 - lon) * 111320 * Math.cos((lat * Math.PI) / 180), (lat2 - lat) * 110540);
}

/** Req 44.1, glossary Neighbourhood_1950: the Neighbourhood whose point is nearest, within 1,500 m, or null. */
export function neighbourhoodAt(extras: HereExtras, lat: number, lon: number): HereResponse["neighbourhood"] {
  let best: { d: number; n: NonNullable<HereExtras["neighbourhoods"]>[number] } | null = null;
  for (const n of extras.neighbourhoods ?? []) {
    const d = groundM(lat, lon, n.point[1], n.point[0]);
    if (d <= 1500 && (best === null || d < best.d || (d === best.d && n.id < best.n.id))) best = { d, n };
  }
  if (!best) return null;
  const today = best.n.name_today && best.n.name_today !== best.n.name_1950 ? best.n.name_today : null;
  return { name: best.n.name_1950, name_today: today };
}

/** Req 44.1, glossary Nearest_Landmark: the Point Landmark nearest, within 300 m, its distance rounded to 10 m. */
export function landmarkNear(extras: HereExtras, lat: number, lon: number): HereResponse["landmark"] {
  let best: { d: number; id: string; name: string } | null = null;
  for (const l of extras.landmarks ?? []) {
    if (l.geometry?.type !== "Point" || !Array.isArray(l.geometry.coordinates)) continue;
    const [x, y] = l.geometry.coordinates as [number, number];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const d = groundM(lat, lon, y, x);
    if (d <= 300 && (best === null || d < best.d || (d === best.d && l.id < best.id))) best = { d, id: l.id, name: l.name };
  }
  return best ? { id: best.id, name: best.name, distance_m: Math.round(best.d / 10) * 10 } : null;
}

export function buildHereData(index: LotIndex, manhattan: CityDataset, extras: HereExtras = NO_EXTRAS): HereData {
  const points = lotPoints(index);
  const byBbl = new Map<Bbl, LotPoint>();
  for (const p of points) byBbl.set(p.bbl, p);
  return { points, grid: buildGrid(points), byBbl, manhattan, extras };
}

/** Ground distance in metres from a point to a polyline of [lon, lat] (equirectangular at the point). */
export function pointLineM(lat: number, lon: number, line: readonly (readonly [number, number])[]): number {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110540;
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const ax = (line[i][0] - lon) * kx;
    const ay = (line[i][1] - lat) * ky;
    const bx = (line[i + 1][0] - lon) * kx;
    const by = (line[i + 1][1] - lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const L = dx * dx + dy * dy;
    const t = L === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** Req 44.6: the Vanished_Street within 20 m of the position, or null (the nearest when two are). */
export function vanishedAt(extras: HereExtras, lat: number, lon: number): HereResponse["vanished"] {
  let best: { d: number; v: HereExtras["vanished"][number] } | null = null;
  for (const v of extras.vanished) {
    const d = pointLineM(lat, lon, v.coordinates);
    if (d <= 20 && (best === null || d < best.d || (d === best.d && v.n < best.v.n))) best = { d, v };
  }
  return best ? { name: best.v.n, from: best.v.from, to: best.v.to } : null;
}

/** Req 44.1: the 1950 name of the lot's street when a rename stretch of its Street_Key lies within 40 m of the lot. */
export function name1950At(extras: HereExtras, address: string, lat: number, lon: number): string | null {
  const street = address.replace(/^\s*[\d][\w-]*\s+/, "");
  const k = normalize(street);
  if (!k) return null;
  const key = format(k);
  for (const r of extras.renames) {
    if (r.today_key !== key) continue;
    if (r.stretch.some((line) => pointLineM(lat, lon, line) <= 40)) return r.name_1950;
  }
  return null;
}

/** Every Manhattan outline whose polygon contains the position (boundary counted as inside), sorted by ED. */
export function districtsAt(manhattan: CityDataset, lat: number, lon: number): HereDistrict[] {
  return manhattan
    .outlinesInBox(lon, lat, lon, lat)
    .filter((o) => o.geometry !== null && pointInPolygon({ lat, lon }, o.geometry.coordinates[0]))
    .sort((a, b) => compareEd(a.ed, b.ed))
    .map((o) => ({ ed: o.ed, sides: [...o.sides] }));
}

function hereLot(p: LotPoint, extras: HereExtras): HereLot {
  return {
    bbl: p.bbl,
    address: p.address,
    search_address: p.searchAddress,
    year: p.entry.year,
    approximate: p.entry.approximate,
    conflict: p.entry.conflict,
    lat: roundPosition(p.lat),
    lon: roundPosition(p.lon),
    name_1950: name1950At(extras, p.address, p.lat, p.lon),
    range_lowest: p.isRange ? p.lowest : null,
  };
}

function answerFor(data: HereData, p: LotPoint | null, lat: number, lon: number): HereResponse {
  const at = p === null ? { lat, lon } : { lat: p.lat, lon: p.lon };
  const boroughs = data.extras.boroughs;
  if (boroughs && p === null) {
    // The whole city is on the map (nyc-map task 25), the 1950 census on it is Manhattan's: a spot in another borough or
    // outside the city gets its borough and nothing of Manhattan's (no nearest Manhattan neighbourhood or landmark).
    const borough = boroughAt(boroughs, lat, lon);
    if (borough !== "Manhattan") return { borough, lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null };
  }
  return {
    ...(boroughs ? { borough: p === null ? boroughAt(boroughs, lat, lon) : "Manhattan" } : {}),
    lot: p === null ? null : hereLot(p, data.extras),
    districts: districtsAt(data.manhattan, at.lat, at.lon),
    neighbourhood: neighbourhoodAt(data.extras, at.lat, at.lon),
    landmark: landmarkNear(data.extras, at.lat, at.lon),
    // The tapped spot, not the lot centre: the street that ran there (Req 44.6).
    vanished: vanishedAt(data.extras, lat, lon),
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
