// Manhattan_Tile_Bounds and tile extents (nyc-map Req 7.6, 8.3; design sections 1 and 3).
//
// Pure: no I/O and no Node or browser API, so the Map_Engine (client) and the Tile_Proxy (server) share it.
//
// MANHATTAN_TILE_BOUNDS is the bounding box of every Manhattan ED outline in the committed
// `data/outlines/manhattan.geojson`, grown by 1,000 m on each side. `computeTileBounds` recomputes it from
// the outlines; the bounds test (task 2.9) checks the two agree to 6 decimals. Growth formula: 1,000 m
// divided by 111,320 m per degree, in latitude as is, and in longitude divided again by
// cos(mid-latitude of the outline bbox). The result is rounded to 6 decimals (about 0.1 m).

/** [west, south, east, north] in degrees (WGS84 longitude, latitude). */
export type LonLatBox = readonly [number, number, number, number];

export const MANHATTAN_TILE_BOUNDS: LonLatBox = [-74.028207, 40.693425, -73.895365, 40.886811];

/**
 * CITY_TILE_BOUNDS (nyc-map task 25, 1 Dec 2026, Req 63): the bbox of the five boroughs in the committed
 * `data/ref/nyc_boroughs.json` (TIGER 2024, water to the legal line), grown by 1,000 m on each side by the same formula.
 * The 1951 survey covers the whole city, so the Tile_Proxy serves both historic layers inside it; the 1924 survey stays
 * Manhattan-only for now (the owner: "do it only for 1951 for now"), so a 1924 tile outside the Manhattan_Tile_Bounds is
 * the `--ink` ground with no upstream request, and the City_Coverage draws 1924 on Manhattan alone. The Reverse_Lookup,
 * the districts, labels, landmarks and photos stay Manhattan's: they keep MANHATTAN_TILE_BOUNDS.
 */
export const CITY_TILE_BOUNDS: LonLatBox = [-74.270691, 40.467595, -73.688321, 40.926688];

/**
 * The Proxied_Zoom_Range: the zoom levels the Tile_Proxy serves, inclusive. 10 from 1 Dec 2026 (was 11): the whole city
 * fits a phone at camera zoom about 8.9, drawn from tile level round(zoom + 1) = 10.
 */
export const PROXIED_ZOOM = { min: 10, max: 18 } as const;

/** Margin added on each side of the outline bbox. */
export const BOUNDS_GROWTH_M = 1000;

/** Metres per degree of latitude (and of longitude at the equator) used by the growth formula. */
export const METRES_PER_DEGREE = 111_320;

/**
 * The lon/lat extent `[west, south, east, north]` of XYZ (Web Mercator, y counted from the top) tile
 * `z/x/y`. Integers are expected; the caller validates ranges.
 */
export function tileExtent(z: number, x: number, y: number): [number, number, number, number] {
  const n = 2 ** z;
  const lon = (i: number): number => (i / n) * 360 - 180;
  const lat = (j: number): number => (Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / n))) * 180) / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}

/**
 * True when `extent` overlaps `bounds` (default: the Manhattan_Tile_Bounds) with a positive area.
 * A tile that only shares an edge or a corner with the bounds holds no in-bounds imagery and does not count,
 * matching the half-open tile ranges MapLibre derives from a source's `bounds`.
 */
export function intersectsBounds(
  extent: readonly [number, number, number, number],
  bounds: LonLatBox = MANHATTAN_TILE_BOUNDS,
): boolean {
  const [w, s, e, n] = extent;
  const [bw, bs, be, bn] = bounds;
  return w < be && e > bw && s < bn && n > bs;
}

// Just the GeoJSON this module reads: Polygon and MultiPolygon features; null geometries are skipped.
type Position = readonly number[];
type OutlineGeometry =
  | { type: "Polygon"; coordinates: readonly (readonly Position[])[] }
  | { type: "MultiPolygon"; coordinates: readonly (readonly (readonly Position[])[])[] };
export interface OutlineCollection {
  features: readonly { geometry: OutlineGeometry | null }[];
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

/**
 * Recomputes the tile bounds from an outline FeatureCollection: the bbox of every Polygon and MultiPolygon
 * vertex, grown by BOUNDS_GROWTH_M on each side, rounded to 6 decimals. Throws when there is no vertex,
 * a vertex is not finite, or a geometry type is not a polygon type.
 */
export function computeTileBounds(geojson: OutlineCollection): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  const visit = (p: Position): void => {
    const [lon, lat] = p;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error("computeTileBounds: non-finite vertex");
    if (lon < w) w = lon;
    if (lon > e) e = lon;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  };
  for (const f of geojson.features) {
    const g = f.geometry;
    if (g === null) continue;
    if (g.type === "Polygon") g.coordinates.forEach((ring) => ring.forEach(visit));
    else if (g.type === "MultiPolygon") g.coordinates.forEach((poly) => poly.forEach((ring) => ring.forEach(visit)));
    else throw new Error(`computeTileBounds: unsupported geometry ${(g as { type: string }).type}`);
  }
  if (!Number.isFinite(w)) throw new Error("computeTileBounds: no outline vertex");
  const dLat = BOUNDS_GROWTH_M / METRES_PER_DEGREE;
  const midLat = (s + n) / 2;
  const dLon = BOUNDS_GROWTH_M / (METRES_PER_DEGREE * Math.cos((midLat * Math.PI) / 180));
  return [round6(w - dLon), round6(s - dLat), round6(e + dLon), round6(n + dLat)];
}
