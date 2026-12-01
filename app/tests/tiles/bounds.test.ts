// Bounds recompute test (nyc-map task 2.9; Req 7.6, 8.3).
// The Manhattan_Tile_Bounds constants must equal a recompute from the committed outlines, and tileExtent must
// round-trip known XYZ tiles through the standard slippy-map lon/lat -> tile formula.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOUNDS_GROWTH_M,
  CITY_TILE_BOUNDS,
  computeTileBounds,
  intersectsBounds,
  MANHATTAN_TILE_BOUNDS,
  METRES_PER_DEGREE,
  type OutlineCollection,
  PROXIED_ZOOM,
  tileExtent,
} from "@/lib/tiles/bounds";

const OUTLINES = path.join(import.meta.dirname, "..", "..", "..", "data", "outlines", "manhattan.geojson");
const BOROUGHS = path.join(import.meta.dirname, "..", "..", "..", "data", "ref", "nyc_boroughs.json");

/** Standard slippy-map formula: the XYZ tile at zoom z that contains (lon, lat). */
function lonLatToTile(z: number, lon: number, lat: number): [number, number] {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n)];
}

describe("Manhattan_Tile_Bounds recompute", () => {
  it("is computed from the committed outline file, which must exist", () => {
    // Committed file: a missing outline is a failure, never a skip.
    expect(existsSync(OUTLINES), `${OUTLINES} is committed and must exist`).toBe(true);
  });

  it("equals the committed constants to 6 decimals", () => {
    const geojson = JSON.parse(readFileSync(OUTLINES, "utf8")) as OutlineCollection;
    expect(geojson.features.length).toBeGreaterThan(0);
    const got = computeTileBounds(geojson);
    expect(got.map((v) => v.toFixed(6))).toEqual(MANHATTAN_TILE_BOUNDS.map((v) => v.toFixed(6)));
  });

  it("keeps the bounds a proper west < east, south < north box over Manhattan", () => {
    const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;
    expect(w).toBeLessThan(e);
    expect(s).toBeLessThan(n);
    // 74 E 7th St and Inwood both lie inside.
    for (const [lon, lat] of [[-73.9874, 40.7272], [-73.92, 40.868]]) {
      expect(w < lon && lon < e && s < lat && lat < n).toBe(true);
    }
  });

  it("grows a one-point outline by 1,000 m per side and skips null geometries", () => {
    const [w, s, e, n] = computeTileBounds({
      features: [
        { geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 0], [0, 0]]] } },
        { geometry: null },
      ],
    });
    const d = BOUNDS_GROWTH_M / METRES_PER_DEGREE;
    expect(n).toBeCloseTo(d, 6);
    expect(e).toBeCloseTo(d, 6);
    expect(s).toBe(-n);
    expect(w).toBe(-e);
  });

  it("reads MultiPolygon vertices too", () => {
    const got = computeTileBounds({
      features: [{ geometry: { type: "MultiPolygon", coordinates: [[[[1, 1], [2, 2], [1, 1]]], [[[3, -1], [3, -1], [3, -1]]]] } }],
    });
    const dLat = BOUNDS_GROWTH_M / METRES_PER_DEGREE;
    expect(got[1]).toBeCloseTo(-1 - dLat, 6);
    expect(got[3]).toBeCloseTo(2 + dLat, 6);
    expect(got[0]).toBeLessThan(1);
    expect(got[2]).toBeGreaterThan(3);
  });

  it("rejects an outline set with no vertex", () => {
    expect(() => computeTileBounds({ features: [{ geometry: null }] })).toThrow(/no outline vertex/);
  });
});

describe("Proxied_Zoom_Range", () => {
  it("serves zooms 10 to 18 (10 since the whole city, nyc-map task 25)", () => {
    expect(PROXIED_ZOOM).toEqual({ min: 10, max: 18 });
  });
});

describe("City_Tile_Bounds recompute (nyc-map task 25)", () => {
  it("equals the bbox of the committed five boroughs grown by 1,000 m, to 6 decimals", () => {
    expect(existsSync(BOROUGHS), `${BOROUGHS} is committed and must exist`).toBe(true);
    const doc = JSON.parse(readFileSync(BOROUGHS, "utf8")) as { boroughs: { name: string; rings: number[][][] }[] };
    expect(doc.boroughs.map((b) => b.name).sort()).toEqual(["Bronx", "Brooklyn", "Manhattan", "Queens", "Staten Island"]);
    const geojson: OutlineCollection = {
      features: doc.boroughs.map((b) => ({ geometry: { type: "Polygon" as const, coordinates: b.rings } })),
    };
    expect(computeTileBounds(geojson).map((v) => v.toFixed(6))).toEqual(CITY_TILE_BOUNDS.map((v) => v.toFixed(6)));
  });

  it("holds the Manhattan_Tile_Bounds and a spot in every outer borough", () => {
    const [w, s, e, n] = CITY_TILE_BOUNDS;
    const [mw, ms, me, mn] = MANHATTAN_TILE_BOUNDS;
    expect(w < mw && s < ms && e > me && n > mn).toBe(true);
    // Park Slope, Jackson Heights, the Grand Concourse, St. George, Tottenville.
    for (const [lon, lat] of [[-73.98, 40.672], [-73.883, 40.752], [-73.917, 40.835], [-74.077, 40.643], [-74.24, 40.51]]) {
      expect(w < lon && lon < e && s < lat && lat < n).toBe(true);
    }
  });
});

describe("tileExtent round-trips known tiles", () => {
  // [z, x, y, a point known to lie in that tile]
  const known: [number, number, number, [number, number]][] = [
    [0, 0, 0, [-73.97, 40.78]],
    [11, 603, 769, [-73.97, 40.78]], // Central Park
    [18, 77196, 98547, [-73.9874, 40.7272]], // 74 E 7th St
  ];

  it.each(known)("z%i/%i/%i: the tile holding the extent's centre is the same tile", (z, x, y, [lon, lat]) => {
    const [w, s, e, n] = tileExtent(z, x, y);
    expect(w).toBeLessThan(e);
    expect(s).toBeLessThan(n);
    expect(lonLatToTile(z, (w + e) / 2, (s + n) / 2)).toEqual([x, y]);
    // The known point lies inside, and the forward formula finds the same tile for it.
    expect(w <= lon && lon <= e && s <= lat && lat <= n).toBe(true);
    expect(lonLatToTile(z, lon, lat)).toEqual([x, y]);
  });

  it("gives the whole Web Mercator world at z0 and the north-west quarter at 1/0/0", () => {
    const [w, s, e, n] = tileExtent(0, 0, 0);
    expect([w, e]).toEqual([-180, 180]);
    expect(n).toBeCloseTo(85.0511288, 6);
    expect(s).toBeCloseTo(-85.0511288, 6);
    const q = tileExtent(1, 0, 0);
    expect(q[0]).toBe(-180);
    expect(q[2]).toBe(0);
    expect(q[1]).toBeCloseTo(0, 12);
  });

  it("makes neighbouring tiles share their edges exactly", () => {
    const [, , e] = tileExtent(18, 77196, 98547);
    const [w2] = tileExtent(18, 77197, 98547);
    const [, s] = tileExtent(18, 77196, 98547);
    const [, , , n2] = tileExtent(18, 77196, 98548);
    expect(w2).toBe(e);
    expect(n2).toBe(s);
  });
});

describe("intersectsBounds", () => {
  it("accepts the known Manhattan tiles and rejects far and off-island ones", () => {
    expect(intersectsBounds(tileExtent(11, 603, 769))).toBe(true);
    expect(intersectsBounds(tileExtent(18, 77196, 98547))).toBe(true);
    expect(intersectsBounds(tileExtent(11, 0, 0))).toBe(false);
    // Statue of Liberty, z15: west of the bounds.
    expect(lonLatToTile(15, -74.0445, 40.6892)).toEqual([9644, 12322]);
    expect(intersectsBounds(tileExtent(15, 9644, 12322))).toBe(false);
  });

  it("does not count an extent that only touches the edge", () => {
    const [bw, bs, , bn] = MANHATTAN_TILE_BOUNDS;
    expect(intersectsBounds([bw - 1, bs, bw, bn])).toBe(false);
    expect(intersectsBounds([bw - 1, bs, bw + 1e-6, bn])).toBe(true);
  });
});
