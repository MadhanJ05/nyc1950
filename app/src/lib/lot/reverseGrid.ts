// The Reverse_Grid: the in-memory spatial index of the Lot_Points that Reverse_Lookup reads.
// Spec: .kiro/specs/nyc-map/design.md section 16.2 and Data Models (`lib/lot/reverseGrid.ts`);
// requirements 43.2, 43.3, 43.7, 43.8.
//
//   const g = buildGrid(lotPoints(index));
//   nearestLot(g, 40.72633, -73.98722)   -> the Lot_Point within 50 m nearest to the position, or null
//
// Pure: no I/O and no environment variable. The Here_Route builds the grid once per function instance.
//
// Projection (design 16.2): local metres from the south-west corner of the Manhattan_Tile_Bounds,
//   x = (lon − lon0) × 111,320 × cos(40.79°),   y = (lat − lat0) × 110,574.
// The grid, the query and the brute-force reference all go through the same `projX` / `projY` and `distXY`,
// so they compute bit-identical distances and agree on ties and on the 50 m boundary (Property 19).
//
// Cells are 100 m squares, `cols × rows` of them, stored in compressed sparse row form: the points of cell `c`
// are `pointIdx[cellStart[c] .. cellStart[c + 1])`. A point or a query outside the bounds is clamped to the
// nearest edge cell. Clamping never moves two cells further apart, so a centroid within 50 m of a position
// (at most one cell away on each axis) is still among the 3 × 3 cells read, and a position outside the bounds
// gets the same answer as the brute-force search instead of an error.

import { MANHATTAN_TILE_BOUNDS, METRES_PER_DEGREE } from "../tiles/bounds";
import type { LotPoint } from "./lotPoints";

export const REVERSE_RADIUS_M = 50;
export const CELL_M = 100;

/** Metres per degree of latitude used by the projection (design 16.2). */
export const METRES_PER_DEGREE_LAT = 110_574;
/** The fixed latitude of the projection's cosine: the bounds' mid-latitude (design 16.2). */
export const PROJECTION_LAT_DEG = 40.79;

const [LON0, LAT0, LON1, LAT1] = MANHATTAN_TILE_BOUNDS;
const KX = METRES_PER_DEGREE * Math.cos((PROJECTION_LAT_DEG * Math.PI) / 180);
const KY = METRES_PER_DEGREE_LAT;

/** Grid size over the Manhattan_Tile_Bounds: about 11.2 km × 21.4 km, so 112 × 214 cells. */
export const GRID_COLS = Math.ceil(((LON1 - LON0) * KX) / CELL_M);
export const GRID_ROWS = Math.ceil(((LAT1 - LAT0) * KY) / CELL_M);

const projX = (lon: number): number => (lon - LON0) * KX;
const projY = (lat: number): number => (lat - LAT0) * KY;
const distXY = (ax: number, ay: number, bx: number, by: number): number => {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
};

/** Ground distance in metres between two positions, in the projection above. */
export function groundDistanceM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  return distXY(projX(aLon), projY(aLat), projX(bLon), projY(bLat));
}

export interface ReverseGrid {
  /** `cols × rows + 1` offsets into `pointIdx`; cell id is `row × cols + col`. */
  cellStart: Int32Array;
  /** Indices into `points`, grouped by cell, in input order within a cell. */
  pointIdx: Int32Array;
  /** Projected centroid of `points[i]`, in metres. */
  x: Float64Array;
  y: Float64Array;
  points: readonly LotPoint[];
  cols: number;
  rows: number;
}

const clampCell = (v: number, n: number): number => {
  const c = Math.floor(v / CELL_M);
  return c < 0 ? 0 : c >= n ? n - 1 : c;
};

/** Builds the Reverse_Grid by a counting sort over the cell ids. Points with a non-finite centroid are left out. */
export function buildGrid(points: readonly LotPoint[]): ReverseGrid {
  const cols = GRID_COLS;
  const rows = GRID_ROWS;
  const n = points.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const cell = new Int32Array(n);
  const cellStart = new Int32Array(cols * rows + 1);
  let kept = 0;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    x[i] = projX(p.lon);
    y[i] = projY(p.lat);
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) {
      cell[i] = -1;
      continue;
    }
    const c = clampCell(y[i], rows) * cols + clampCell(x[i], cols);
    cell[i] = c;
    cellStart[c + 1]++;
    kept++;
  }
  for (let c = 0; c < cols * rows; c++) cellStart[c + 1] += cellStart[c];
  const pointIdx = new Int32Array(kept);
  const fill = cellStart.slice(0, cols * rows);
  for (let i = 0; i < n; i++) {
    const c = cell[i];
    if (c >= 0) pointIdx[fill[c]++] = i;
  }
  return { cellStart, pointIdx, x, y, points, cols, rows };
}

/** True when candidate (d, bbl, i) beats the best so far: nearer, else lower BBL, else earlier in the input. */
const better = (d: number, bbl: string, i: number, bd: number, bbbl: string, bi: number): boolean =>
  d < bd || (d === bd && (bbl < bbbl || (bbl === bbbl && i < bi)));

/**
 * Reverse_Lookup: the Lot_Point whose centroid is nearest to the position among those within
 * REVERSE_RADIUS_M, the lowest BBL on equal distance (Req 43.2); null when none lies within it (Req 43.3)
 * or the position is not finite. Reads only the 3 × 3 cells around the position.
 */
export function nearestLot(g: ReverseGrid, lat: number, lon: number): LotPoint | null {
  const qx = projX(lon);
  const qy = projY(lat);
  if (!Number.isFinite(qx) || !Number.isFinite(qy)) return null;
  const col = clampCell(qx, g.cols);
  const row = clampCell(qy, g.rows);
  let best = -1;
  let bestD = Infinity;
  let bestBbl = "";
  for (let r = Math.max(0, row - 1); r <= Math.min(g.rows - 1, row + 1); r++) {
    for (let c = Math.max(0, col - 1); c <= Math.min(g.cols - 1, col + 1); c++) {
      const id = r * g.cols + c;
      for (let k = g.cellStart[id]; k < g.cellStart[id + 1]; k++) {
        const i = g.pointIdx[k];
        const d = distXY(qx, qy, g.x[i], g.y[i]);
        if (d > REVERSE_RADIUS_M) continue;
        const bbl = g.points[i].bbl;
        if (best < 0 || better(d, bbl, i, bestD, bestBbl, best)) {
          best = i;
          bestD = d;
          bestBbl = bbl;
        }
      }
    }
  }
  return best < 0 ? null : g.points[best];
}

/** The test reference: the same answer as `nearestLot`, by a scan over every Lot_Point. */
export function nearestLotBrute(points: readonly LotPoint[], lat: number, lon: number): LotPoint | null {
  const qx = projX(lon);
  const qy = projY(lat);
  if (!Number.isFinite(qx) || !Number.isFinite(qy)) return null;
  let best = -1;
  let bestD = Infinity;
  let bestBbl = "";
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const d = distXY(qx, qy, projX(p.lon), projY(p.lat));
    if (!(d <= REVERSE_RADIUS_M)) continue;
    if (best < 0 || better(d, p.bbl, i, bestD, bestBbl, best)) {
      best = i;
      bestD = d;
      bestBbl = p.bbl;
    }
  }
  return best < 0 ? null : points[best];
}
