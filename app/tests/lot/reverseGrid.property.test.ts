// Feature: nyc-map, Property 19: Reverse lookup finds the nearest lot within 50 m, or none, exactly as brute force does
// Validates: Requirements 43.2, 43.3, 43.8
//
// Subjects: `buildGrid` / `nearestLot` (src/lib/lot/reverseGrid.ts) against `nearestLotBrute` and an independent
// scan with `groundDistanceM`. Lot_Points are generated in local metres (the module's projection, inverted here)
// clustered in a few 100 m cells, so most cells stay empty, and placed on cell borders (multiples of CELL_M plus
// offsets of 0, ±1e-9, ±1e-6, ±0.5 m) as well as anywhere in the cell, including the grid's edge cells and
// positions just outside the Manhattan_Tile_Bounds. Some points are copied to the same centroid under a
// different BBL. Queries are taken near the points (at 50 m and just over, at 3-4-5 offsets), on cell borders,
// in the empty cells around the clusters and outside the bounds.
//
//   19  for every query, `nearestLot(grid, q)` is the same Lot_Point object as `nearestLotBrute(points, q)`
//       (both null, or the same index); a returned point lies at most 50 m away, is at the smallest distance of
//       any point, and has the lowest BBL among the points at that distance; when null, no point lies within 50 m.
//
// Offline and pure: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { LotPoint } from "../../src/lib/lot/lotPoints";
import {
  buildGrid,
  CELL_M,
  GRID_COLS,
  GRID_ROWS,
  groundDistanceM,
  METRES_PER_DEGREE_LAT,
  nearestLot,
  nearestLotBrute,
  PROJECTION_LAT_DEG,
  REVERSE_RADIUS_M,
} from "../../src/lib/lot/reverseGrid";
import { MANHATTAN_TILE_BOUNDS, METRES_PER_DEGREE } from "../../src/lib/tiles/bounds";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261125;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 19 (reverseGrid.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- the inverse of the module's projection ----------

const [LON0, LAT0] = MANHATTAN_TILE_BOUNDS;
const KX = METRES_PER_DEGREE * Math.cos((PROJECTION_LAT_DEG * Math.PI) / 180);

/** Position `x` metres east and `y` metres north of the bounds' south-west corner. */
const at = (x: number, y: number): { lat: number; lon: number } => ({
  lat: LAT0 + y / METRES_PER_DEGREE_LAT,
  lon: LON0 + x / KX,
});

function lotPoint(bbl: string, x: number, y: number): LotPoint {
  const { lat, lon } = at(x, y);
  const key = `1|test ${bbl}`;
  return {
    bbl,
    lat,
    lon,
    keys: [key],
    address: `1 Test ${bbl}`,
    searchAddress: `1 Test ${bbl}, Manhattan`,
    isRange: false,
    lowest: "1",
    entry: { bbl, year: 1900, approximate: false, conflict: false, lat, lon },
  };
}

// ---------- generators ----------

/** Offsets from a cell border: exactly on it, a hair either side, or half a metre either side. */
const borderOffset = fc.constantFrom(0, 1e-9, -1e-9, 1e-6, -1e-6, 0.5, -0.5);

/**
 * One local coordinate inside cell `c` (or on one of its borders): a border plus a tiny offset, or a uniform
 * position in the cell. `c` may be -1 or `n` (just outside the bounds).
 */
const coordIn = (c: number): fc.Arbitrary<number> =>
  fc.oneof(
    fc.tuple(fc.constantFrom(c, c + 1), borderOffset).map(([b, o]) => b * CELL_M + o),
    fc.double({ min: c * CELL_M, max: (c + 1) * CELL_M, noNaN: true }),
  );

/** A cluster's cell index on one axis: anywhere, or at the grid edges (including one cell outside). */
const clusterCell = (n: number): fc.Arbitrary<number> =>
  fc.oneof(fc.integer({ min: 1, max: n - 2 }), fc.constantFrom(-1, 0, 1, n - 2, n - 1, n));

interface Scenario {
  points: LotPoint[];
  queries: { x: number; y: number }[];
}

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .array(fc.tuple(clusterCell(GRID_COLS), clusterCell(GRID_ROWS)), { minLength: 1, maxLength: 3 })
  .chain((clusters) => {
    // A point: a cluster, a cell at most one away from its centre cell, then a position in that cell.
    const xy = fc
      .tuple(fc.constantFrom(...clusters), fc.integer({ min: -1, max: 1 }), fc.integer({ min: -1, max: 1 }))
      .chain(([[cc, cr], dc, dr]) => fc.tuple(coordIn(cc + dc), coordIn(cr + dr)));
    const pointsXY = fc.array(xy, { minLength: 0, maxLength: 40 });
    return fc.tuple(fc.constant(clusters), pointsXY, fc.array(fc.nat(), { maxLength: 6 }), fc.array(fc.nat(), { maxLength: 6 }));
  })
  .chain(([clusters, xys, copyPicks, bblPicks]) => {
    // Unique BBLs, then coincident copies of a few points under new BBLs (sometimes lower, sometimes higher).
    const base = xys.map(([x, y], i) => lotPoint(`1${String(100_000_000 + i * 7919).padStart(9, "0")}`, x, y));
    const copies =
      base.length === 0
        ? []
        : copyPicks.map((pick, j) => {
            const src = base[pick % base.length];
            const salt = bblPicks[j] ?? j;
            const bbl = `1${String((salt * 104_729 + j) % 1_000_000_000).padStart(9, "0")}`;
            return { ...src, bbl, entry: { ...src.entry, bbl } };
          });
    const points = [...base, ...copies];
    const localOf = (p: LotPoint) => ({
      x: (p.lon - LON0) * KX,
      y: (p.lat - LAT0) * METRES_PER_DEGREE_LAT,
    });

    // Queries: offsets from a point that land on or near the 50 m circle, anywhere around a cluster (its empty
    // neighbour cells included), on a cluster's cell borders, and well outside the bounds.
    const nearPoint =
      points.length === 0
        ? fc.constant({ x: 0, y: 0 })
        : fc
            .tuple(
              fc.nat({ max: points.length - 1 }),
              fc.oneof(
                fc.constantFrom<[number, number]>([0, 0], [50, 0], [-50, 0], [0, 50], [30, 40], [-30, -40], [50.001, 0], [0, -49.999], [40, 30.0001]),
                fc.tuple(fc.double({ min: -70, max: 70, noNaN: true }), fc.double({ min: -70, max: 70, noNaN: true })),
              ),
            )
            .map(([i, [dx, dy]]) => {
              const q = localOf(points[i]);
              return { x: q.x + dx, y: q.y + dy };
            });
    const aroundCluster = fc
      .tuple(fc.constantFrom(...clusters), fc.integer({ min: -2, max: 2 }), fc.integer({ min: -2, max: 2 }))
      .chain(([[cc, cr], dc, dr]) => fc.tuple(coordIn(cc + dc), coordIn(cr + dr)))
      .map(([x, y]) => ({ x, y }));
    const outside = fc
      .tuple(
        fc.double({ min: -2_000, max: GRID_COLS * CELL_M + 2_000, noNaN: true }),
        fc.constantFrom(-2_000, -150, -60, -1e-6, GRID_ROWS * CELL_M + 1e-6, GRID_ROWS * CELL_M + 60, GRID_ROWS * CELL_M + 2_000),
        fc.boolean(),
      )
      .map(([a, b, swap]) => (swap ? { x: (b / GRID_ROWS) * GRID_COLS, y: (a / GRID_COLS) * GRID_ROWS } : { x: a, y: b }));
    const query = fc.oneof(
      { arbitrary: nearPoint, weight: 4 },
      { arbitrary: aroundCluster, weight: 3 },
      { arbitrary: outside, weight: 1 },
    );
    return fc.tuple(fc.constant(points), fc.array(query, { minLength: 1, maxLength: 25 }));
  })
  .map(([points, queries]) => ({ points, queries }));

// ---------- property ----------

describe("Property 19: Reverse lookup finds the nearest lot within 50 m, or none, exactly as brute force does", () => {
  it("nearestLot equals nearestLotBrute and the independent nearest-within-50-m scan", () => {
    fc.assert(
      fc.property(scenarioArb, ({ points, queries }) => {
        const grid = buildGrid(points);
        for (const { x, y } of queries) {
          const { lat, lon } = at(x, y);
          const got = nearestLot(grid, lat, lon);
          const brute = nearestLotBrute(points, lat, lon);
          expect(got).toBe(brute);

          // Independent scan: the smallest distance, and the lowest BBL among the points at it.
          let minD = Infinity;
          for (const p of points) minD = Math.min(minD, groundDistanceM(lat, lon, p.lat, p.lon));
          if (got === null) {
            expect(minD > REVERSE_RADIUS_M).toBe(true);
            continue;
          }
          const d = groundDistanceM(lat, lon, got.lat, got.lon);
          expect(d).toBeLessThanOrEqual(REVERSE_RADIUS_M);
          expect(d).toBe(minD);
          const tied = points.filter((p) => groundDistanceM(lat, lon, p.lat, p.lon) === minD).map((p) => p.bbl);
          expect(got.bbl).toBe(tied.sort()[0]);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
