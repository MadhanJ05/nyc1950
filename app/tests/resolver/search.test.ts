import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadDataset, type CityDataset, type Outline } from "../../src/lib/resolver/dataset";
import { haversine, M_PER_DEG_LAT, pointInPolygon, pointVsRing } from "../../src/lib/resolver/geometry";
import { MAX_CANDIDATES, nearby, search, topCandidates } from "../../src/lib/resolver/search";

// Test world: squares of 0.001 x 0.001 deg (about 111 m x 84 m) with the south-west corner at
// (LON, LAT). Points "d metres south" of the square sit at LAT - d / 111,320, the same scale
// geometry.ts uses for latitude.
const LON = -73.99;
const LAT = 40.72;
const SIZE = 0.001;
const mid = { lon: LON + SIZE / 2, lat: LAT + SIZE / 2 };

function ring(lon = LON, lat = LAT, size = SIZE): number[][][] {
  return [[[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]]];
}

interface Spec {
  ed: string;
  quality?: "exact" | "approximate" | "unresolved";
  at?: [number, number];
  size?: number;
}

function feature(s: Spec): object {
  const quality = s.quality ?? "exact";
  return {
    type: "Feature",
    properties: {
      ed: s.ed,
      city: "manhattan",
      quality,
      reason: quality === "exact" ? null : "too_few_corners",
      sides: [],
      house_number_ranges: [],
      notes: [],
    },
    geometry: quality === "unresolved" ? null : { type: "Polygon", coordinates: ring(...(s.at ?? [LON, LAT]), s.size ?? SIZE) },
  };
}

async function city(specs: Spec[]): Promise<CityDataset> {
  const doc = (c: string, features: object[]) => JSON.stringify({ type: "FeatureCollection", schema_version: 1, city: c, features });
  const ds = await loadDataset({
    dataRoot: "/virtual",
    readText: async (p) => (p.endsWith("manhattan.geojson") ? doc("manhattan", specs.map(feature)) : doc("boston", [])),
  });
  return ds.cities.manhattan;
}

const south = (d: number) => ({ lon: mid.lon, lat: LAT - d / M_PER_DEG_LAT });
const eds = (f: { outline: Outline }[]) => f.map((x) => x.outline.ed);

describe("geometry", () => {
  const sq = ring()[0];

  it("counts interior, edge and vertex points as inside, with distance exactly 0", () => {
    expect(pointVsRing(mid, sq)).toEqual({ contains: true, distance: 0 });
    expect(pointVsRing({ lon: mid.lon, lat: LAT }, sq)).toEqual({ contains: true, distance: 0 }); // on the south edge
    expect(pointVsRing({ lon: LON, lat: LAT }, sq)).toEqual({ contains: true, distance: 0 }); // on a vertex
    expect(pointInPolygon({ lon: LON + SIZE, lat: mid.lat }, sq)).toBe(true); // on the east edge
  });

  it("measures the distance to the boundary in metres from outside", () => {
    const r = pointVsRing(south(25), sq);
    expect(r.contains).toBe(false);
    expect(r.distance).toBeCloseTo(25, 6);
    // Diagonal from the south-west vertex: 30 m south and 40 m west is 50 m.
    const kx = M_PER_DEG_LAT * Math.cos((LAT * Math.PI) / 180);
    const diag = pointVsRing({ lon: LON - 40 / kx, lat: LAT - 30 / M_PER_DEG_LAT }, sq);
    expect(diag.distance).toBeCloseTo(50, 3);
  });

  it("haversine agrees with the sphere: 0.001 deg of latitude is about 111.2 m", () => {
    expect(haversine({ lat: LAT, lon: LON }, { lat: LAT, lon: LON })).toBe(0);
    expect(haversine({ lat: LAT, lon: LON }, { lat: LAT + 0.001, lon: LON })).toBeCloseTo(111.19, 1);
  });

  it("treats a degenerate ring as containing nothing", () => {
    expect(pointVsRing(mid, [])).toEqual({ contains: false, distance: Infinity });
  });
});

describe("search: contains and the boundary (13.1, 13.9)", () => {
  it("returns Basis contains with distance 0 for an interior point", async () => {
    const cd = await city([{ ed: "31-1" }]);
    const f = search(cd, mid);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ basis: "contains", distance_m: 0 });
    expect(f[0].outline.ed).toBe("31-1");
  });

  it("counts a point on the boundary and on a vertex as contained, at distance exactly 0", async () => {
    const cd = await city([{ ed: "31-1" }]);
    for (const p of [{ lon: mid.lon, lat: LAT }, { lon: LON, lat: LAT + SIZE }, { lon: LON, lat: mid.lat }]) {
      const f = search(cd, p);
      expect(f).toHaveLength(1);
      expect(f[0].basis).toBe("contains");
      expect(f[0].distance_m).toBe(0);
    }
  });

  it("gives the shared boundary of two adjacent outlines to both", async () => {
    const cd = await city([{ ed: "31-1" }, { ed: "31-2", at: [LON + SIZE, LAT] }]);
    const f = search(cd, { lon: LON + SIZE, lat: mid.lat });
    expect(eds(f)).toEqual(["31-1", "31-2"]);
    expect(f.every((x) => x.basis === "contains" && x.distance_m === 0)).toBe(true);
  });

  it("returns nothing when the point is far from every outline", async () => {
    const cd = await city([{ ed: "31-1" }]);
    expect(search(cd, south(500))).toEqual([]);
  });
});

describe("search: inclusive tolerance edges (13.2, 13.3)", () => {
  it("accepts an exact outline at 20 m and rejects it just beyond", async () => {
    const cd = await city([{ ed: "31-1", quality: "exact" }]);
    expect(search(cd, south(19.99))).toHaveLength(1);
    const at20 = search(cd, south(20));
    expect(at20).toHaveLength(1);
    expect(at20[0].basis).toBe("within_tolerance");
    expect(at20[0].distance_m).toBeCloseTo(20, 6);
    expect(search(cd, south(20.01))).toEqual([]);
  });

  it("accepts an approximate outline at 60 m and rejects it just beyond", async () => {
    const cd = await city([{ ed: "31-1", quality: "approximate" }]);
    expect(search(cd, south(59.99))).toHaveLength(1);
    const at60 = search(cd, south(60));
    expect(at60).toHaveLength(1);
    expect(at60[0].basis).toBe("within_tolerance");
    expect(search(cd, south(60.01))).toEqual([]);
  });

  it("uses 20 m for exact and 60 m for approximate side by side", async () => {
    const cd = await city([
      { ed: "31-1", quality: "exact" },
      { ed: "31-2", quality: "approximate" },
    ]);
    // Both squares are identical; 40 m south is outside the exact tolerance only.
    expect(eds(search(cd, south(40)))).toEqual(["31-2"]);
  });
});

describe("search: unresolved outlines are hidden (13.4)", () => {
  it("never returns an unresolved Feature, in search or nearby", async () => {
    const cd = await city([{ ed: "31-1", quality: "unresolved" }, { ed: "31-2", at: [LON + 0.01, LAT] }]);
    expect(search(cd, mid)).toEqual([]);
    expect(eds(nearby(cd, mid))).not.toContain("31-1");
  });

  it("skips an unresolved Outline even if one wrongly carried a geometry", async () => {
    const cd = await city([{ ed: "31-1" }]);
    const ghost: Outline = { ...cd.indexed[0], ed: "31-9", quality: "unresolved" };
    const wrapped: CityDataset = { ...cd, outlinesInBox: () => [ghost] };
    expect(search(wrapped, mid)).toEqual([]);
    expect(nearby(wrapped, mid)).toEqual([]);
  });
});

describe("search: ordering (13.5)", () => {
  it("ranks exact before approximate, even when the approximate one contains the point", async () => {
    const cd = await city([
      { ed: "31-1", quality: "approximate" },
      { ed: "31-2", quality: "exact", at: [LON, LAT + SIZE + 10 / M_PER_DEG_LAT] }, // 10 m gap north of 31-1
    ]);
    const p = { lon: mid.lon, lat: LAT + SIZE - 1 / M_PER_DEG_LAT }; // 1 m inside 31-1, 11 m from 31-2
    expect(search(cd, p).map((x) => [x.outline.ed, x.basis])).toEqual([
      ["31-2", "within_tolerance"],
      ["31-1", "contains"],
    ]);
  });

  it("ranks contains before within_tolerance among exact outlines", async () => {
    const gap = 5 / M_PER_DEG_LAT;
    const cd = await city([
      { ed: "31-1", at: [LON, LAT + SIZE + gap] }, // north neighbour, 5 m away: within tolerance
      { ed: "31-9" }, // contains
    ]);
    const p = { lon: mid.lon, lat: LAT + SIZE - 1 / M_PER_DEG_LAT };
    expect(search(cd, p).map((x) => [x.outline.ed, x.basis])).toEqual([
      ["31-9", "contains"],
      ["31-1", "within_tolerance"],
    ]);
  });

  it("ranks within_tolerance by ascending distance before ED", async () => {
    // Two exact squares north of the point: 31-9 at 5 m, 31-1 at 15 m.
    const cd = await city([
      { ed: "31-1", at: [LON, LAT - SIZE - 15 / M_PER_DEG_LAT] },
      { ed: "31-9", at: [LON, LAT - SIZE - 5 / M_PER_DEG_LAT] },
    ]);
    // Their north edges are at LAT - 15 m and LAT - 5 m; a point at LAT sits 15 m and 5 m above them.
    const f = search(cd, { lon: mid.lon, lat: LAT });
    expect(f.map((x) => x.outline.ed)).toEqual(["31-9", "31-1"]);
    expect(f[0].distance_m).toBeCloseTo(5, 6);
    expect(f[1].distance_m).toBeCloseTo(15, 6);
  });

  it("breaks exact ties by ED compared as a string", async () => {
    // Identical squares: both contain the point at distance 0. As strings "31-10" < "31-9".
    const cd = await city([{ ed: "31-9" }, { ed: "31-10" }, { ed: "31-100" }]);
    expect(eds(search(cd, mid))).toEqual(["31-10", "31-100", "31-9"]);
  });

  it("breaks within_tolerance distance ties by ED too", async () => {
    const cd = await city([{ ed: "31-9" }, { ed: "31-10" }]);
    const f = search(cd, south(10));
    expect(eds(f)).toEqual(["31-10", "31-9"]);
    expect(f[0].distance_m).toBe(f[1].distance_m);
  });
});

describe("candidate_total before the top-4 cut (13.6)", () => {
  it("reports 7 when 7 are found and 4 are returned", async () => {
    const cd = await city(Array.from({ length: 7 }, (_, i) => ({ ed: `31-${i + 1}` })));
    const found = search(cd, mid);
    expect(found).toHaveLength(7);
    const top = topCandidates(found);
    expect(top.candidate_total).toBe(7);
    expect(top.candidates).toHaveLength(MAX_CANDIDATES);
    expect(eds(top.candidates)).toEqual(eds(found).slice(0, 4));
  });

  it("reports 2 when 2 are found, and 0 for none (13.11)", async () => {
    const cd = await city([{ ed: "31-1" }, { ed: "31-2" }]);
    expect(topCandidates(search(cd, mid))).toMatchObject({ candidate_total: 2 });
    expect(topCandidates(search(cd, mid)).candidates).toHaveLength(2);
    expect(topCandidates([])).toEqual({ candidates: [], candidate_total: 0 });
  });
});

describe("nearby (13.7)", () => {
  it("includes an Outline at 400 m and excludes one just beyond", async () => {
    const cd = await city([{ ed: "31-1" }]);
    const f = nearby(cd, south(400));
    expect(f).toHaveLength(1);
    expect(f[0].basis).toBe("nearby");
    expect(f[0].distance_m).toBeCloseTo(400, 6);
    expect(nearby(cd, south(400.5))).toEqual([]);
  });

  it("orders by ascending distance then ED, and counts everything within 400 m", async () => {
    const step = (m: number) => m / M_PER_DEG_LAT;
    // Squares north of the query point at LAT; their south edges are 100, 100, 200, 300, 350, 390 m away.
    const cd = await city([
      { ed: "31-5", at: [LON, LAT + step(300)] },
      { ed: "31-2", at: [LON, LAT + step(100)] },
      { ed: "31-10", at: [LON, LAT + step(100)] },
      { ed: "31-4", at: [LON, LAT + step(200)] },
      { ed: "31-6", at: [LON, LAT + step(350)] },
      { ed: "31-7", at: [LON, LAT + step(390)] },
      { ed: "31-8", at: [LON, LAT + step(450)] }, // too far
    ]);
    const f = nearby(cd, { lon: mid.lon, lat: LAT });
    expect(eds(f)).toEqual(["31-10", "31-2", "31-4", "31-5", "31-6", "31-7"]);
    const top = topCandidates(f);
    expect(top.candidate_total).toBe(6);
    expect(top.candidates).toHaveLength(4);
  });
});

describe("shipped dataset", () => {
  const dataRoot = path.resolve(import.meta.dirname, "..", "..", "..", "data");

  it("finds the Outline of every vertex of the first 40 indexed Outlines, at distance 0", async () => {
    const ds = await loadDataset({ dataRoot });
    for (const name of ["manhattan", "boston"] as const) {
      const cd = ds.cities[name];
      for (const o of cd.indexed.slice(0, 40)) {
        const v = o.geometry!.coordinates[0][0];
        const f = search(cd, { lon: v[0], lat: v[1] }).find((x) => x.outline.ed === o.ed);
        expect(f, `${name} ${o.ed}`).toBeDefined();
        expect(f).toMatchObject({ basis: "contains", distance_m: 0 });
      }
    }
  });
});
