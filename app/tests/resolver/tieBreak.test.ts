import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { loadDataset, type Dataset } from "../../src/lib/resolver/dataset";
import type { GeocodeMatch } from "../../src/lib/resolver/geocoder";
import { haversine, M_PER_DEG_LAT, pointVsRing, type LatLon } from "../../src/lib/resolver/geometry";
import { decideFromGeocode } from "../../src/lib/resolver/resolve";
import { search } from "../../src/lib/resolver/search";
import { SIDE_POINT_MAX_M, sidePointTieBreak } from "../../src/lib/resolver/tieBreak";
import type { ValidRequest } from "../../src/lib/resolver/validate";

// Test world. Rectangles are described by their south-west corner and size in degrees.
// A is 0.001 x 0.001 deg (about 111 m x 84 m) at (LON, LAT). B is its north neighbour: the two
// share the edge at LAT + SIZE, which stands for the boundary street.
const LON = -73.99;
const LAT = 40.72;
const SIZE = 0.001;
const BOUNDARY_LAT = LAT + SIZE;
const m = (metres: number): number => metres / M_PER_DEG_LAT;

interface Spec {
  ed: string;
  quality?: "exact" | "approximate" | "unresolved";
  lon?: number;
  lat?: number;
  w?: number;
  h?: number;
}

function feature(s: Spec): object {
  const quality = s.quality ?? "exact";
  const lon = s.lon ?? LON;
  const lat = s.lat ?? LAT;
  const w = s.w ?? SIZE;
  const h = s.h ?? SIZE;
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
    geometry:
      quality === "unresolved"
        ? null
        : { type: "Polygon", coordinates: [[[lon, lat], [lon + w, lat], [lon + w, lat + h], [lon, lat + h], [lon, lat]]] },
  };
}

async function world(specs: Spec[]): Promise<Dataset> {
  const doc = (c: string, list: Spec[]) =>
    JSON.stringify({ type: "FeatureCollection", schema_version: 1, city: c, features: list.map(feature) });
  return loadDataset({
    dataRoot: "/virtual",
    readText: async (p) => (p.endsWith("manhattan.geojson") ? doc("manhattan", specs) : doc("boston", [])),
  });
}

const REQ: ValidRequest = {
  address: "74 E 7th St",
  house_number: "74",
  street: "E 7th St",
  city: "New York",
  zip: null,
};
const MAN = { covered: true, city: "manhattan", state: "NY" } as const;

function gm(p: LatLon, side: LatLon | null, extra: Partial<GeocodeMatch> = {}): GeocodeMatch {
  return {
    matched: "74 E 7TH ST, NEW YORK, NY, 10003",
    zip: "10003",
    pre: "e",
    lat: p.lat,
    lon: p.lon,
    side_point: side,
    tiger_side: side === null ? null : "L",
    tiger_line_id: side === null ? null : "59653001",
    block_geoid: null,
    ...extra,
  };
}

const A: Spec = { ed: "31-1" };
const B: Spec = { ed: "31-2", lat: BOUNDARY_LAT };
const ON_BOUNDARY: LatLon = { lon: LON + SIZE / 2, lat: BOUNDARY_LAT };
const IN_A: LatLon = { lon: LON + SIZE / 2, lat: BOUNDARY_LAT - m(30) };
const IN_B: LatLon = { lon: LON + SIZE / 2, lat: BOUNDARY_LAT + m(30) };
/** Far from every test rectangle. */
const NOWHERE: LatLon = { lon: LON + 0.05, lat: LAT + 0.05 };

const run = (ds: Dataset, match: GeocodeMatch) => decideFromGeocode(REQ, MAN, { matches: [match] }, ds);

describe("tie-break 14.2 / 14.3: boundary street, Side_Point in exactly one Outline", () => {
  it("ranks the Outline that holds the Side_Point first and makes it the confident choice", async () => {
    const ds = await world([A, B]);
    const noSide = run(ds, gm(ON_BOUNDARY, null));
    expect(noSide.candidates.map((c) => c.ed)).toEqual(["31-1", "31-2"]); // 13.5: ED order
    const r = run(ds, gm(ON_BOUNDARY, IN_B));
    expect(r.status).toBe("confident");
    expect(r.tie_break).toBe("side_point");
    expect(r.candidates.map((c) => [c.ed, c.confidence])).toEqual([["31-2", "high"]]);
    expect(r.candidate_total).toBe(2);
  });

  it("works when the Side_Point is in the Outline that already ranked first", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(ON_BOUNDARY, IN_A));
    expect(r.status).toBe("confident");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1"]);
    expect(r.tie_break).toBe("side_point");
  });

  it("accepts a Side_Point exactly 150 m or less from the address point, and rejects farther", async () => {
    const tall = { ...B, h: 0.004 }; // about 445 m tall
    const ds = await world([A, tall]);
    const cd = ds.cities.manhattan;
    const found = search(cd, ON_BOUNDARY);
    expect(found).toHaveLength(2);

    const near: LatLon = { lon: ON_BOUNDARY.lon, lat: BOUNDARY_LAT + m(149) };
    expect(haversine(near, ON_BOUNDARY)).toBeLessThanOrEqual(SIDE_POINT_MAX_M);
    expect(sidePointTieBreak(cd, ON_BOUNDARY, near, found).outcome.choice?.outline.ed).toBe("31-2");

    const far: LatLon = { lon: ON_BOUNDARY.lon, lat: BOUNDARY_LAT + m(151) };
    expect(haversine(far, ON_BOUNDARY)).toBeGreaterThan(SIDE_POINT_MAX_M);
    expect(sidePointTieBreak(cd, ON_BOUNDARY, far, found).outcome.choice).toBeNull();
  });

  it("14.8: an `approximate` winner stays first with tie_break side_point and no confident answer", async () => {
    const ds = await world([A, { ...B, quality: "approximate" }]);
    const r = run(ds, gm(ON_BOUNDARY, IN_B));
    expect(r.status).toBe("candidates");
    expect(r.tie_break).toBe("side_point");
    expect(r.candidates.map((c) => [c.ed, c.confidence])).toEqual([
      ["31-2", "low"],
      ["31-1", "medium"],
    ]);
    expect(r.candidates.some((c) => c.confidence === "high")).toBe(false);
  });

  it("14.8: a Side_Point more than 150 m away keeps the winner first, with no confident answer", async () => {
    const ds = await world([A, { ...B, h: 0.004 }]);
    const side: LatLon = { lon: ON_BOUNDARY.lon, lat: BOUNDARY_LAT + m(200) };
    const r = run(ds, gm(ON_BOUNDARY, side));
    expect(r.status).toBe("candidates");
    expect(r.tie_break).toBe("side_point");
    expect(r.candidates.map((c) => [c.ed, c.confidence])).toEqual([
      ["31-2", "medium"],
      ["31-1", "medium"],
    ]);
  });

  it("applies the reorder before the top-4 cut", async () => {
    // Four squares hold the point and tie on 13.5 (ED order). A narrow fifth, last in ED order,
    // holds the Side_Point alone. Without the reorder it would be cut from the top 4.
    const tied = [1, 2, 3, 4].map((i) => ({ ed: `31-${i}`, lat: LAT - m(i) }));
    const fifth: Spec = { ed: "31-5", lon: LON + 0.0003, lat: BOUNDARY_LAT - m(2), w: 0.0004, h: 0.002 };
    const ds = await world([...tied, fifth]);
    const point: LatLon = { lon: LON + 0.0005, lat: BOUNDARY_LAT - m(10) };
    const side: LatLon = { lon: LON + 0.0005, lat: BOUNDARY_LAT + m(20) }; // inside 31-5 only
    const found = search(ds.cities.manhattan, point);
    expect(found.map((f) => f.outline.ed)).toEqual(["31-1", "31-2", "31-3", "31-4", "31-5"]);
    const r = run(ds, gm(point, side));
    expect(r.tie_break).toBe("side_point");
    expect(r.candidate_total).toBe(5);
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-5"]);
    const noChoice = run(ds, gm(point, { lon: side.lon, lat: point.lat + m(160) }));
    expect(noChoice.candidates).toHaveLength(4);
    expect(noChoice.candidates[0].ed).toBe("31-5");
  });
});

describe("tie-break choice and ambiguous matches (15.1, 12.1, 12.7)", () => {
  it("two places with different ED sets: needs_disambiguation, no side-point choice, never confident", async () => {
    const ds = await world([A, B, { ed: "31-9", lon: LON + 0.01 }]);
    const other = gm({ lon: LON + 0.0105, lat: LAT + SIZE / 2 }, null, { zip: "10009" });
    const r = decideFromGeocode(REQ, MAN, { matches: [gm(ON_BOUNDARY, IN_B), other] }, ds);
    expect(r.status).toBe("needs_disambiguation");
    expect(r.tie_break).toBe("none");
    expect(r.side_point).toBeNull();
    expect(r.candidates.map((c) => c.ed).sort()).toEqual(["31-1", "31-2", "31-9"]);
    expect(r.candidates.some((c) => c.confidence === "high")).toBe(false);
  });

  it("two matches with the same ED set: the side-point choice stands and the answer is confident", async () => {
    const ds = await world([A, B]);
    const other = gm({ lon: LON + 0.0007, lat: BOUNDARY_LAT }, null, { zip: "10009" });
    const r = decideFromGeocode(REQ, MAN, { matches: [gm(ON_BOUNDARY, IN_B), other] }, ds);
    expect(r.status).toBe("confident");
    expect(r.tie_break).toBe("side_point");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-2"]);
  });
});

describe("tie-break 14.4: point clearly in A, Side_Point clearly in B", () => {
  it("keeps A first, adds B as nearby/low, and never returns confident", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(IN_A, IN_B));
    expect(r.status).toBe("candidates");
    expect(r.tie_break).toBe("side_point_conflict");
    expect(r.candidates.map((c) => [c.ed, c.basis, c.confidence])).toEqual([
      ["31-1", "contains", "medium"],
      ["31-2", "nearby", "low"],
    ]);
    expect(r.candidate_total).toBe(2);
    expect(r.candidates[1].distance_m).toBe(30);
  });

  it("is a no-op when the Side_Point is inside A as well", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(IN_A, { lon: IN_A.lon, lat: IN_A.lat - m(10) }));
    expect(r.status).toBe("confident");
    expect(r.tie_break).toBe("none");
  });

  it("is a no-op when the Side_Point is inside no Outline", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(IN_A, NOWHERE));
    expect(r.status).toBe("confident");
    expect(r.tie_break).toBe("none");
  });

  it("is a no-op when B is unresolved (it has no Outline)", async () => {
    const ds = await world([A, { ...B, quality: "unresolved" }]);
    const r = run(ds, gm(IN_A, IN_B));
    expect(r.tie_break).toBe("none");
    expect(r.status).toBe("confident");
  });

  it("is a no-op when the Side_Point is inside two Outlines other than A", async () => {
    const ds = await world([A, B, { ed: "31-3", lat: BOUNDARY_LAT }]);
    const r = run(ds, gm(IN_A, IN_B));
    expect(r.tie_break).toBe("none");
  });

  it("does not apply when another Outline is within tolerance of the point (that is the 14.2 case)", async () => {
    const ds = await world([A, B]);
    const nearBoundary: LatLon = { lon: ON_BOUNDARY.lon, lat: BOUNDARY_LAT - m(10) }; // 10 m from B
    const r = run(ds, gm(nearBoundary, IN_B));
    expect(r.tie_break).toBe("side_point");
  });
});

describe("tie-break 14.5: no tie-break", () => {
  it("without a Side_Point, the answer is the plain 13.5 ranking", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(ON_BOUNDARY, null));
    expect(r.status).toBe("candidates");
    expect(r.tie_break).toBe("none");
    expect(r.side_point).toBeNull();
  });

  it("with the Side_Point in none of the tied Outlines", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(ON_BOUNDARY, NOWHERE));
    expect(r.status).toBe("candidates");
    expect(r.tie_break).toBe("none");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1", "31-2"]);
  });

  it("with the Side_Point in both tied Outlines (on their shared edge)", async () => {
    const ds = await world([A, B]);
    const r = run(ds, gm(ON_BOUNDARY, ON_BOUNDARY));
    expect(r.tie_break).toBe("none");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1", "31-2"]);
  });

  it("with a single Candidate that is only within tolerance", async () => {
    const ds = await world([A]);
    const p: LatLon = { lon: LON + SIZE / 2, lat: LAT - m(10) };
    const r = run(ds, gm(p, { lon: p.lon, lat: p.lat + m(5) }));
    expect(r.tie_break).toBe("none");
  });

  it("with no Candidate at all (the nearby list is not tie-broken)", async () => {
    const ds = await world([A, B]);
    const p: LatLon = { lon: LON + SIZE / 2, lat: LAT - m(100) };
    const r = run(ds, gm(p, IN_B));
    expect(r.tie_break).toBe("none");
    expect(r.candidates.every((c) => c.basis === "nearby")).toBe(true);
  });

  it("returns the same status, candidates and candidate_total as a response with no Side_Point (14.6 no-op)", async () => {
    const ds = await world([A, B]);
    const withSide = run(ds, gm(IN_A, NOWHERE));
    const without = run(ds, gm(IN_A, null));
    expect(withSide.tie_break).toBe("none");
    expect({ ...withSide, side_point: null }).toEqual(without);
  });
});

describe("side_point in the response (14.7)", () => {
  it("carries the rounded Side_Point with tigerLine side and id", async () => {
    const ds = await world([A, B]);
    const side: LatLon = { lat: 40.7213456789, lon: -73.9894123456 };
    const r = run(ds, gm(ON_BOUNDARY, { lat: BOUNDARY_LAT + m(30), lon: ON_BOUNDARY.lon }));
    expect(r.side_point).toEqual({
      lat: Math.round((BOUNDARY_LAT + m(30)) * 1e6) / 1e6,
      lon: Math.round(ON_BOUNDARY.lon * 1e6) / 1e6,
      tiger_side: "L",
      tiger_line_id: "59653001",
    });
    const r2 = run(ds, gm(IN_A, side, { tiger_side: null, tiger_line_id: null }));
    expect(r2.side_point).toEqual({ lat: 40.721346, lon: -73.989412, tiger_side: null, tiger_line_id: null });
  });

  it("is reported even when tie_break is none, and is null when the match has none", async () => {
    const ds = await world([A, B]);
    expect(run(ds, gm(IN_A, { lon: IN_A.lon, lat: IN_A.lat - m(10) })).side_point).not.toBeNull();
    expect(run(ds, gm(IN_A, null)).side_point).toBeNull();
  });

  it("is reported with not_placed when a match exists but no Outline is near (14.7)", async () => {
    const ds = await world([A, { ed: "31-9", lon: LON + 0.02 }]); // the point is inside the city box, 750 m+ from both
    const between: LatLon = { lon: LON + 0.0105, lat: LAT + SIZE / 2 };
    const r = run(ds, gm(between, IN_A));
    expect(r.status).toBe("not_placed");
    expect(r.tie_break).toBe("none");
    expect(r.side_point).toMatchObject({ lat: Math.round(IN_A.lat * 1e6) / 1e6, tiger_side: "L" });
  });
});

describe("sidePointTieBreak: permutation (14.6)", () => {
  it("14.2 returns the same Outlines in a new order", async () => {
    const wide: Spec = { ed: "31-3", lon: LON - 0.0003, lat: LAT, w: SIZE + 0.0006 }; // south side, touches the boundary
    const ds = await world([A, B, wide]);
    const cd = ds.cities.manhattan;
    const found = search(cd, ON_BOUNDARY);
    expect(found.map((f) => f.outline.ed)).toEqual(["31-1", "31-2", "31-3"]);
    const tb = sidePointTieBreak(cd, ON_BOUNDARY, IN_B, found);
    expect(tb.found.map((f) => f.outline.ed)).toEqual(["31-2", "31-1", "31-3"]);
    expect(found.map((f) => f.outline.ed)).toEqual(["31-1", "31-2", "31-3"]); // input not mutated
  });

  it("14.4 adds exactly one Candidate and keeps A", async () => {
    const ds = await world([A, B]);
    const cd = ds.cities.manhattan;
    const only = search(cd, IN_A);
    const tb = sidePointTieBreak(cd, IN_A, IN_B, only);
    expect(tb.outcome).toEqual({ tie_break: "side_point_conflict", choice: null, forceCandidates: true });
    expect(tb.found.map((f) => f.outline.ed)).toEqual(["31-1", "31-2"]);
  });

  it("14.5 returns the list unchanged", async () => {
    const ds = await world([A, B]);
    const cd = ds.cities.manhattan;
    const found = search(cd, ON_BOUNDARY);
    const tb = sidePointTieBreak(cd, ON_BOUNDARY, null, found);
    expect(tb.found).toEqual(found);
    expect(tb.outcome.tie_break).toBe("none");
  });
});

// ---------------------------------------------------------------------------------------------
// Property 26: Side-point tie-break permutes and never invents
// **Validates: Requirements 14.2, 14.5, 14.6**
// ---------------------------------------------------------------------------------------------

/**
 * A tiny world on a coarse grid: up to 6 squares, 1 or 2 grid steps wide, at 6 x 6 positions. Squares
 * often share edges or overlap, so boundary-street ties (14.2), single-Outline hits (14.4) and
 * every no-op case (14.5) are all common. One grid step is 0.0003 deg (about 33 m), wider than the 20 m tolerance, so isolated squares occur too.
 */
const STEP = 0.0003;
const worldSpecsArb: fc.Arbitrary<Spec[]> = fc
  .array(
    fc.record({
      x: fc.integer({ min: 0, max: 5 }),
      y: fc.integer({ min: 0, max: 5 }),
      w: fc.integer({ min: 1, max: 2 }),
      h: fc.integer({ min: 1, max: 2 }),
      quality: fc.constantFrom<"exact" | "approximate" | "unresolved">("exact", "exact", "approximate", "unresolved"),
    }),
    { maxLength: 6 },
  )
  .map((rs) =>
    rs.map((r, i) => ({
      ed: `31-${i + 1}`,
      quality: r.quality,
      lon: LON + r.x * STEP,
      lat: LAT + r.y * STEP,
      w: r.w * STEP,
      h: r.h * STEP,
    })),
  );

/** Half-step grid from 1 step outside the squares to 1 step beyond the largest one. */
const gridPointArb: fc.Arbitrary<LatLon> = fc
  .record({ kx: fc.integer({ min: -2, max: 14 }), ky: fc.integer({ min: -2, max: 14 }) })
  .map(({ kx, ky }) => ({ lon: LON + (kx * STEP) / 2, lat: LAT + (ky * STEP) / 2 }));

const sideArb = fc.option(gridPointArb, { nil: null });

/**
 * Points and Side_Points biased towards the generated squares (a half-step grid point inside or on
 * the edge of a random square), mixed with arbitrary grid points. Without the bias, a point and a
 * Side_Point that fall in different squares, or in exactly one of several touching squares, are rare.
 */
const anchoredArb = (specs: Spec[]): fc.Arbitrary<LatLon> => {
  if (specs.length === 0) return gridPointArb;
  const inSquare = fc
    .record({ i: fc.nat(specs.length - 1), fx: fc.integer({ min: 0, max: 4 }), fy: fc.integer({ min: 0, max: 4 }) })
    .map(({ i, fx, fy }) => {
      const s = specs[i];
      return { lon: s.lon! + (s.w! * fx) / 4, lat: s.lat! + (s.h! * fy) / 4 };
    });
  return fc.oneof(inSquare, inSquare, gridPointArb);
};

const scenarioArb = worldSpecsArb.chain((specs) =>
  fc.tuple(fc.constant(specs), anchoredArb(specs), fc.option(anchoredArb(specs), { nil: null })),
);

const edsOf = (list: readonly { outline: { ed: string } }[]): string[] => list.map((f) => f.outline.ed);

describe("Property 26: Side-point tie-break permutes and never invents", () => {
  // Feature: district-resolver, Property 26: Side-point tie-break permutes and never invents
  it("sidePointTieBreak reorders, adds one `nearby` Candidate under conflict, or returns the list unchanged", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ([specs, point, side]) => {
        const ds = await world(specs);
        const cd = ds.cities.manhattan;
        const found = search(cd, point);
        const before = edsOf(found);
        const tb = sidePointTieBreak(cd, point, side, found);
        seen.add(tb.outcome.tie_break);
        expect(edsOf(found)).toEqual(before); // the input list is not mutated

        // Independent of tieBreak.ts: which found Outlines contain the Side_Point (boundary counts).
        const holding =
          side === null
            ? []
            : found.filter((f) => f.outline.geometry !== null && pointVsRing(side, f.outline.geometry.coordinates[0]).contains);

        switch (tb.outcome.tie_break) {
          case "none":
            // 14.5: the list is returned as it came in, and nothing is chosen.
            expect(edsOf(tb.found)).toEqual(before);
            expect(tb.outcome.choice).toBeNull();
            expect(tb.outcome.forceCandidates).toBe(false);
            break;
          case "side_point": {
            // 14.2 / 14.6: a permutation of the same Outlines, led by the only one that holds the Side_Point.
            expect(found.length).toBeGreaterThanOrEqual(2);
            expect(holding).toHaveLength(1);
            expect(tb.found).toHaveLength(found.length);
            expect([...edsOf(tb.found)].sort()).toEqual([...before].sort());
            expect(tb.found[0].outline.ed).toBe(holding[0].outline.ed);
            expect(edsOf(tb.found.slice(1))).toEqual(before.filter((ed) => ed !== holding[0].outline.ed)); // 13.5 order kept
            expect(tb.found.every((f, i) => i === 0 || !holding.includes(f))).toBe(true);
            expect(tb.outcome.forceCandidates).toBe(false);
            if (tb.outcome.choice !== null) expect(tb.outcome.choice).toBe(tb.found[0]);
            break;
          }
          case "side_point_conflict": {
            // 14.4 / 14.6: the only change is one added `nearby` Candidate, which was not found before.
            expect(found).toHaveLength(1);
            expect(tb.found).toHaveLength(2);
            expect(tb.found[0]).toBe(found[0]);
            expect(tb.found[1].basis).toBe("nearby");
            expect(before).not.toContain(tb.found[1].outline.ed);
            expect(tb.found[1].outline.quality).not.toBe("unresolved");
            expect(tb.outcome.choice).toBeNull();
            expect(tb.outcome.forceCandidates).toBe(true);
            break;
          }
        }
        if (side === null) expect(tb.outcome.tie_break).toBe("none");
      }),
      { numRuns: 500 },
    );
    // The generators must reach all three outcomes, or the property would be vacuous.
    for (const k of ["none", "side_point", "side_point_conflict"]) expect([k, seen.has(k)]).toEqual([k, true]);
  });

  // Feature: district-resolver, Property 26: Side-point tie-break permutes and never invents
  it("decideFromGeocode: same Candidate set and total as without the Side_Point, and a no-op when tie_break is none", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ([specs, point, side]) => {
        const ds = await world(specs);
        const cd = ds.cities.manhattan;
        const withSide = run(ds, gm(point, side));
        const without = run(ds, gm(point, null));
        seen.add(withSide.tie_break);
        expect(without.tie_break).toBe("none");

        const found = search(cd, point);
        const foundEds = edsOf(found);
        switch (withSide.tie_break) {
          case "none":
            // 14.5 / 14.6: identical status, candidates and candidate_total to the entry with no Side_Point.
            expect(withSide.status).toBe(without.status);
            expect(withSide.candidates).toEqual(without.candidates);
            expect(withSide.candidate_total).toBe(without.candidate_total);
            break;
          case "side_point": {
            // 14.2: nothing is added, so the total and the pool of ED IDs are those of the plain search.
            expect(withSide.candidate_total).toBe(without.candidate_total);
            expect(withSide.candidate_total).toBe(found.length);
            expect(withSide.candidates.length).toBeGreaterThanOrEqual(1);
            for (const c of withSide.candidates) expect(foundEds).toContain(c.ed);
            expect(new Set(withSide.candidates.map((c) => c.ed)).size).toBe(withSide.candidates.length);
            // The first Candidate is the only found Outline that holds the Side_Point.
            const holding = found.filter(
              (f) => f.outline.geometry !== null && side !== null && pointVsRing(side, f.outline.geometry.coordinates[0]).contains,
            );
            expect(holding).toHaveLength(1);
            expect(withSide.candidates[0].ed).toBe(holding[0].outline.ed);
            break;
          }
          case "side_point_conflict": {
            // 14.4: the plain search found one Outline, and the only addition is one `nearby` Candidate.
            // (The response may already pad a lone Candidate with a `nearby` one, so compare with `found`.)
            expect(found).toHaveLength(1);
            expect(withSide.candidate_total).toBe(2);
            expect(withSide.candidates.map((c) => [c.ed, c.basis])).toEqual([
              [found[0].outline.ed, "contains"],
              [withSide.candidates[1].ed, "nearby"],
            ]);
            expect(withSide.candidates[1].ed).not.toBe(found[0].outline.ed);
            expect(withSide.status).toBe("candidates");
            break;
          }
        }
      }),
      { numRuns: 500 },
    );
    for (const k of ["none", "side_point", "side_point_conflict"]) expect([k, seen.has(k)]).toEqual([k, true]);
  });
});
