import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { notCoveredResponse } from "../../src/lib/resolver/coverage";
import { loadDataset, type CityDataset, type Dataset } from "../../src/lib/resolver/dataset";
import { decide, NO_TIE_BREAK, type Decision } from "../../src/lib/resolver/decide";
import type { GeocodeMatch } from "../../src/lib/resolver/geocoder";
import { M_PER_DEG_LAT, pointVsRing, type LatLon } from "../../src/lib/resolver/geometry";
import { analyseMatch, chooseResolved } from "../../src/lib/resolver/disambiguate";
import { decideFromGeocode, insideBbox } from "../../src/lib/resolver/resolve";
import { nearby, search, type Found } from "../../src/lib/resolver/search";
import {
  CANDIDATE_KEYS,
  MESSAGES,
  orderCandidates,
  RESPONSE_KEYS,
  shapeDecision,
  STREET_FALLBACK_REASONS,
  VANISHED_MESSAGE,
} from "../../src/lib/resolver/shape";
import type { Candidate, CoveredCity, ResolveResponse } from "../../src/lib/resolver/types";
import type { ValidRequest } from "../../src/lib/resolver/validate";

// Test world: squares of 0.001 x 0.001 deg (about 111 m x 84 m) with the south-west corner at
// (LON, LAT). Points "d metres south" of the square sit at LAT - d / 111,320, the scale
// geometry.ts uses for latitude.
const LON = -73.99;
const LAT = 40.72;
const SIZE = 0.001;
const mid: LatLon = { lon: LON + SIZE / 2, lat: LAT + SIZE / 2 };
const south = (d: number): LatLon => ({ lon: mid.lon, lat: LAT - d / M_PER_DEG_LAT });
/** A point `d` metres inside the south edge of the base square. */
const inside = (d: number): LatLon => ({ lon: mid.lon, lat: LAT + d / M_PER_DEG_LAT });

interface Spec {
  ed: string;
  quality?: "exact" | "approximate" | "unresolved";
  at?: [number, number];
  sides?: string[];
}

function feature(s: Spec, city: string): object {
  const quality = s.quality ?? "exact";
  const [lon, lat] = s.at ?? [LON, LAT];
  return {
    type: "Feature",
    properties: {
      ed: s.ed,
      city,
      quality,
      reason: quality === "exact" ? null : "too_few_corners",
      sides: s.sides ?? [],
      house_number_ranges: [],
      notes: [],
    },
    geometry:
      quality === "unresolved"
        ? null
        : {
            type: "Polygon",
            coordinates: [[[lon, lat], [lon + SIZE, lat], [lon + SIZE, lat + SIZE], [lon, lat + SIZE], [lon, lat]]],
          },
  };
}

async function world(manhattan: Spec[], boston: Spec[] = []): Promise<Dataset> {
  const doc = (c: string, specs: Spec[]) =>
    JSON.stringify({ type: "FeatureCollection", schema_version: 1, city: c, features: specs.map((s) => feature(s, c)) });
  return loadDataset({
    dataRoot: "/virtual",
    readText: async (p) => (p.endsWith("manhattan.geojson") ? doc("manhattan", manhattan) : doc("boston", boston)),
  });
}

/** Run search (or nearby when empty) and decide, as decideFromGeocode does. */
function run(ds: Dataset, p: LatLon, city: CoveredCity = "manhattan"): Decision {
  const cd = ds.cities[city];
  let found = search(cd, p);
  if (found.length === 0) found = nearby(cd, p);
  return decide(cd, p, found);
}

const eds = (d: Decision) => d.candidates.map((c) => c.outline.ed);

// Far away from the base square: 0.01 deg of longitude is about 840 m.
const EAST_FAR: Spec = { ed: "31-90", at: [LON + 0.01, LAT] };
// About 500 m north of the base square.
const NORTH: Spec = { ed: "31-50", at: [LON, LAT + 0.005] };
// About 445 m south of the base square (its north edge is at LAT - 0.004).
const SOUTH: Spec = { ed: "31-60", at: [LON, LAT - 0.005] };
// About 1.7 km east of the base square, with a point between the two that is more than 700 m from both.
const VERY_FAR: Spec = { ed: "31-91", at: [LON + 0.02, LAT] };
const BETWEEN: LatLon = { lon: LON + 0.0105, lat: LAT + SIZE / 2 };
/** A coordinate as the response writes it (6 dp). */
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;

describe("decide: confident (15.1, 15.2, 15.8)", () => {
  it("is confident for a single exact Outline that contains the point", async () => {
    const ds = await world([{ ed: "31-1" }, EAST_FAR]);
    const d = run(ds, mid);
    expect(d.status).toBe("confident");
    expect(d.candidates).toHaveLength(1);
    expect(d.candidates[0]).toMatchObject({ basis: "contains", confidence: "high", distance_m: 0 });
    expect(d.candidates[0].outline.ed).toBe("31-1");
    expect(d.candidate_total).toBe(1);
    expect(d.tie_break).toBe("none");
  });

  it("stays confident when another exact Outline lies just beyond the 20 m tolerance", async () => {
    // B's north edge is 25 m south of A's south edge; the point is 5 m inside A, so B is 30 m away.
    const b: Spec = { ed: "31-2", at: [LON, LAT - 25 / M_PER_DEG_LAT - SIZE] };
    const ds = await world([{ ed: "31-1" }, b]);
    expect(run(ds, inside(5)).status).toBe("confident");
  });

  it("is not confident when another exact Outline is within 20 m (both are candidates)", async () => {
    const b: Spec = { ed: "31-2", at: [LON, LAT - 10 / M_PER_DEG_LAT - SIZE] }; // 15 m from the point
    const ds = await world([{ ed: "31-1" }, b]);
    const d = run(ds, inside(5));
    expect(d.status).toBe("candidates");
    expect(eds(d)).toEqual(["31-1", "31-2"]);
    expect(d.candidates.map((c) => c.confidence)).toEqual(["medium", "medium"]);
    expect(d.candidate_total).toBe(2);
  });

  it("is not confident when the caller's list is a single Outline but another is within tolerance", async () => {
    const b: Spec = { ed: "31-2", at: [LON, LAT - 10 / M_PER_DEG_LAT - SIZE] };
    const ds = await world([{ ed: "31-1" }, b]);
    const cd = ds.cities.manhattan;
    const p = inside(5);
    const onlyA = search(cd, p).filter((f) => f.outline.ed === "31-1");
    const d = decide(cd, p, onlyA);
    expect(d.status).toBe("candidates");
  });

  it("is never confident for an approximate Outline, even when it alone contains the point", async () => {
    const ds = await world([{ ed: "31-1", quality: "approximate" }, EAST_FAR]);
    const d = run(ds, mid);
    expect(d.status).toBe("candidates");
    expect(d.candidates[0]).toMatchObject({ confidence: "low", basis: "contains" });
  });

  it("is never confident for within_tolerance or nearby Candidates", async () => {
    const ds = await world([{ ed: "31-1" }, NORTH]);
    expect(run(ds, south(15)).status).toBe("candidates"); // within_tolerance
    expect(run(ds, south(200)).status).toBe("candidates"); // nearby
  });

  it("is confident with the side-point choice even when several Outlines were found, counting all found", async () => {
    const ds = await world([{ ed: "31-1" }, { ed: "31-2" }]); // identical squares: both contain mid
    const cd = ds.cities.manhattan;
    const found = search(cd, mid);
    expect(found).toHaveLength(2);
    const d = decide(cd, mid, found, { tie_break: "side_point", choice: found[1], forceCandidates: false });
    expect(d.status).toBe("confident");
    expect(eds(d)).toEqual(["31-2"]);
    expect(d.candidates[0].confidence).toBe("high");
    expect(d.candidate_total).toBe(2);
    expect(d.tie_break).toBe("side_point");
  });

  it("returns candidates, never confident, when the tie-break forces it", async () => {
    const ds = await world([{ ed: "31-1" }, NORTH]);
    const cd = ds.cities.manhattan;
    const found = search(cd, mid);
    const d = decide(cd, mid, found, { tie_break: "side_point_conflict", choice: null, forceCandidates: true });
    expect(d.status).toBe("candidates");
    expect(d.tie_break).toBe("side_point_conflict");
  });
});

describe("decide: candidates, confidence and padding (15.3 to 15.6, 15.9)", () => {
  it("gives medium to exact Candidates and low to approximate ones", async () => {
    const ds = await world([{ ed: "31-1" }, { ed: "31-2", quality: "approximate" }]);
    const d = run(ds, mid);
    expect(d.status).toBe("candidates");
    expect(d.candidates.map((c) => [c.outline.ed, c.confidence])).toEqual([
      ["31-1", "medium"],
      ["31-2", "low"],
    ]);
  });

  it("gives high only in a confident response", async () => {
    const ds = await world([{ ed: "31-1" }, { ed: "31-2" }, NORTH]);
    const d = run(ds, mid);
    expect(d.status).toBe("candidates");
    expect(d.candidates.every((c) => c.confidence !== "high")).toBe(true);
  });

  it("pads a single exact within_tolerance Candidate with the nearest other Outline as nearby/low", async () => {
    const ds = await world([{ ed: "31-1" }, NORTH, EAST_FAR, { ed: "31-100", quality: "unresolved" }]);
    const d = run(ds, south(15));
    expect(d.status).toBe("candidates");
    expect(d.candidates.map((c) => [c.outline.ed, c.basis, c.confidence])).toEqual([
      ["31-1", "within_tolerance", "medium"],
      ["31-50", "nearby", "low"],
    ]);
    expect(d.candidates[1].distance_m).toBeGreaterThan(400);
    expect(d.candidate_total).toBe(2);
  });

  it("pads a single approximate Candidate", async () => {
    const ds = await world([{ ed: "31-1", quality: "approximate" }, NORTH]);
    const d = run(ds, mid);
    expect(d.candidates.map((c) => [c.outline.ed, c.basis, c.confidence])).toEqual([
      ["31-1", "contains", "low"],
      ["31-50", "nearby", "low"],
    ]);
  });

  it("returns one Candidate and invents no second when the city has no other Outline (15.9)", async () => {
    const ds = await world([{ ed: "31-1", quality: "approximate" }, { ed: "31-100", quality: "unresolved" }]);
    const d = run(ds, mid);
    expect(d.status).toBe("candidates");
    expect(eds(d)).toEqual(["31-1"]);
    expect(d.candidate_total).toBe(1);
  });

  it("does not pad from the other city", async () => {
    const ds = await world([{ ed: "31-1", quality: "approximate" }], [{ ed: "15-1", at: [LON + 0.002, LAT] }]);
    const d = run(ds, mid);
    expect(eds(d)).toEqual(["31-1"]);
  });

  it("gives nearby Candidates low confidence, with a padded second Candidate for a single one", async () => {
    const ds = await world([{ ed: "31-1" }, NORTH]);
    const d = run(ds, south(200));
    expect(d.status).toBe("candidates");
    expect(d.candidates.map((c) => [c.outline.ed, c.basis, c.confidence])).toEqual([
      ["31-1", "nearby", "low"],
      ["31-50", "nearby", "low"],
    ]);
    expect(d.candidates[0].distance_m).toBeCloseTo(200, 3);
  });

  it("returns the first 4 of 7 found and the full count (15.5, 13.6)", async () => {
    const specs = Array.from({ length: 7 }, (_, i) => ({ ed: `31-${i + 1}` }));
    const ds = await world(specs);
    const d = run(ds, mid);
    expect(d.status).toBe("candidates");
    expect(eds(d)).toEqual(["31-1", "31-2", "31-3", "31-4"]);
    expect(d.candidate_total).toBe(7);
  });

  it("keeps the highest-confidence 4 when exact and approximate Outlines compete", async () => {
    const specs: Spec[] = [
      { ed: "31-1", quality: "approximate" },
      { ed: "31-2", quality: "approximate" },
      { ed: "31-3" },
      { ed: "31-4" },
      { ed: "31-5" },
      { ed: "31-6", quality: "approximate" },
    ];
    const d = run(await world(specs), mid);
    expect(eds(d)).toEqual(["31-3", "31-4", "31-5", "31-1"]);
    expect(d.candidates.map((c) => c.confidence)).toEqual(["medium", "medium", "medium", "low"]);
    expect(d.candidate_total).toBe(6);
  });
});

describe("decide: not_placed (15.7, 13.11)", () => {
  it("returns no Candidates when nothing is found", async () => {
    const ds = await world([{ ed: "31-1" }, VERY_FAR]);
    const d = run(ds, BETWEEN);
    expect(d.status).toBe("not_placed");
    expect(d.candidates).toEqual([]);
    expect(d.candidate_total).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------

const REQ: ValidRequest = {
  address: "74 E 7th St",
  house_number: "74",
  street: "E 7th St",
  city: "New York",
  zip: null,
};
const MAN = { covered: true, city: "manhattan", state: "NY" } as const;
const BOS = { covered: true, city: "boston", state: "MA" } as const;

function gm(p: LatLon, pre = "e", extra: Partial<GeocodeMatch> = {}): GeocodeMatch {
  return {
    matched: "74 E 7TH ST, NEW YORK, NY, 10003",
    zip: "10003",
    pre,
    lat: p.lat,
    lon: p.lon,
    side_point: null,
    tiger_side: null,
    tiger_line_id: null,
    block_geoid: null,
    ...extra,
  };
}

describe("decideFromGeocode", () => {
  it("returns a confident response with the full envelope", async () => {
    const ds = await world([{ ed: "31-1", sides: ["E. 7th", "1st Ave"] }, EAST_FAR]);
    const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds);
    expect(r.status).toBe("confident");
    expect(r.city).toBe("manhattan");
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({
      ed: "31-1",
      quality: "exact",
      reason: null,
      basis: "contains",
      confidence: "high",
      distance_m: 0,
      sides: ["E. 7th", "1st Ave"],
      notes: [],
    });
    expect(r.candidates[0].geometry?.type).toBe("Polygon");
    expect(r.candidate_total).toBe(1);
    expect(r.side_point).toBeNull();
    expect(r.tie_break).toBe("none");
    expect(r.address_exists_today).toBe(true);
    expect(r.map_position).toEqual({ kind: "point", lat: r6(mid.lat), lon: r6(mid.lon) });
    expect(r.message).toBe(MESSAGES.confident);
  });

  it("returns candidates when two exact Outlines contain the point", async () => {
    const ds = await world([{ ed: "31-1" }, { ed: "31-2" }]);
    const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds);
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1", "31-2"]);
    expect(r.candidate_total).toBe(2);
    expect(r.message).toBe(MESSAGES.candidates);
  });

  it("resolves a Boston request against the Boston Outlines", async () => {
    const ds = await world([{ ed: "31-1" }], [{ ed: "15-7" }]);
    const r = decideFromGeocode({ ...REQ, street: "Beacon St", address: "1 Beacon St" }, BOS, { matches: [gm(mid, "")] }, ds);
    expect(r.status).toBe("confident");
    expect(r.city).toBe("boston");
    expect(r.candidates[0].ed).toBe("15-7");
  });

  it("rounds the reported distance to whole metres", async () => {
    const ds = await world([{ ed: "31-1" }, SOUTH]);
    const r = decideFromGeocode(REQ, MAN, { matches: [gm(south(15.4))] }, ds);
    expect(r.candidates[0]).toMatchObject({ ed: "31-1", basis: "within_tolerance", distance_m: 15, confidence: "medium" });
  });

  describe("flip filter (11.2, 11.3)", () => {
    it("skips a flipped first match and resolves the first match with the requested direction", async () => {
      const a: Spec = { ed: "31-1" };
      const b: Spec = { ed: "31-2", at: [LON + 0.003, LAT] };
      const ds = await world([a, b]);
      const flipped = gm(mid, "w");
      const right = gm({ lon: mid.lon + 0.003, lat: mid.lat }, "e");
      const r = decideFromGeocode(REQ, MAN, { matches: [flipped, right] }, ds);
      expect(r.candidates[0].ed).toBe("31-2");
      expect(r.map_position).toEqual({ kind: "point", lat: r6(right.lat), lon: r6(right.lon) });
    });

    it("keeps a match with an empty pre-direction for an E request", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid, "")] }, ds);
      expect(r.status).toBe("confident");
    });

    it("keeps every pre-direction when the request has none", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const req = { ...REQ, address: "5 Broadway", street: "Broadway" };
      expect(decideFromGeocode(req, MAN, { matches: [gm(mid, "w")] }, ds).status).toBe("confident");
    });

    it("returns not_placed, naming no district, when every match is a flip", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid, "w")] }, ds);
      expect(r.status).toBe("not_placed");
      expect(r.candidates).toEqual([]);
      expect(r.candidate_total).toBe(0);
      expect(r.address_exists_today).toBe(false);
      expect(r.map_position).toBeNull();
      // 74 E 7th St is a Vanished_Address (16.1): no block rule here, so the street-name fallback runs (17.2) and
      // the 16.7 message is kept (16.8). The test world has no district that names the street.
      expect(r.message).toBe(`${VANISHED_MESSAGE} ${MESSAGES.not_placed} ${STREET_FALLBACK_REASONS.none}`);
      expect(r.message).not.toMatch(/\d+-\d+/); // names no ED
    });

    it("returns not_placed when the geocoder returned no match", async () => {
      const ds = await world([{ ed: "31-1" }]);
      const r = decideFromGeocode(REQ, MAN, { matches: [] }, ds);
      expect(r.status).toBe("not_placed");
      expect(r.city).toBe("manhattan");
    });
  });

  describe("bounding box (10.11)", () => {
    it("returns not_covered when every match lies outside the union bbox", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm({ lon: -74.5, lat: 41.5 })] }, ds);
      expect(r.status).toBe("not_covered");
      expect(r.candidates).toEqual([]);
      expect(r.candidate_total).toBe(0);
      expect(r.message).toBe(MESSAGES.not_covered);
      expect(r.message).toBe(notCoveredResponse().message);
    });

    it("counts a point exactly on a bbox edge as inside", async () => {
      const ds = await world([{ ed: "31-1" }]);
      const cd = ds.cities.manhattan;
      expect(cd.bbox).not.toBeNull();
      expect(insideBbox(cd.bbox, { lon: LON, lat: LAT })).toBe(true); // south-west corner
      expect(insideBbox(cd.bbox, { lon: LON + SIZE, lat: LAT + SIZE })).toBe(true); // north-east corner
      expect(insideBbox(cd.bbox, { lon: LON - 1e-6, lat: LAT })).toBe(false);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm({ lon: LON, lat: LAT })] }, ds);
      expect(r.status).toBe("confident");
    });

    it("skips an outside match and uses the first match inside the bbox", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm({ lon: -74.5, lat: 41.5 }), gm(mid)] }, ds);
      expect(r.status).toBe("confident");
      expect(r.candidates[0].ed).toBe("31-1");
    });

    it("uses the bbox of the requested city only", async () => {
      const ds = await world([{ ed: "31-1" }], [{ ed: "15-1", at: [-71.1, 42.3] }]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm({ lon: -71.095, lat: 42.305 })] }, ds);
      expect(r.status).toBe("not_covered");
    });

    it("uses the plain union bbox, with no tolerance margin (10.11 read literally)", async () => {
      const ds = await world([{ ed: "31-1" }]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(south(15))] }, ds); // 15 m outside A, within its tolerance
      expect(r.status).toBe("not_covered");
    });

    it("treats a city without any non-null Outline as having no bbox, so not_covered", async () => {
      const ds = await world([{ ed: "31-1", quality: "unresolved" }]);
      expect(decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds).status).toBe("not_covered");
    });
  });

  describe("status branches", () => {
    it("falls back to nearby Candidates when nothing contains the point", async () => {
      // The point is south of A, so the city's bbox must reach it: SOUTH extends the bbox (10.11 has no margin).
      const ds = await world([{ ed: "31-1" }, SOUTH]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(south(200))] }, ds);
      expect(r.status).toBe("candidates");
      expect(r.candidates.map((c) => [c.ed, c.basis, c.confidence])).toEqual([
        ["31-1", "nearby", "low"],
        ["31-60", "nearby", "low"],
      ]);
      expect(r.candidate_total).toBe(2);
    });

    it("returns not_placed inside the bbox when no Outline is within 400 m", async () => {
      const ds = await world([{ ed: "31-1" }, VERY_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(BETWEEN)] }, ds);
      expect(r.status).toBe("not_placed");
      expect(r.candidates).toEqual([]);
      expect(r.candidate_total).toBe(0);
      expect(r.address_exists_today).toBe(true);
      expect(r.message).toBe(MESSAGES.not_placed);
    });

    it("never returns an unresolved Outline as a Candidate", async () => {
      const ds = await world([{ ed: "31-1", quality: "approximate" }, { ed: "31-100", quality: "unresolved" }]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds);
      expect(r.candidates.map((c) => c.ed)).toEqual(["31-1"]);
    });
  });

  describe("response shape (13.8, 10.13)", () => {
    it("writes every envelope key in the fixed order, leaving out the optional keys", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds);
      const expected = RESPONSE_KEYS.filter((k) => !["matches", "match_total", "places", "place_total", "invalid_fields"].includes(k));
      expect(Object.keys(r)).toEqual(expected);
      expect(Object.keys(r.candidates[0])).toEqual([...CANDIDATE_KEYS]);
    });

    it("has the same key order for every status", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const keys = (r: object) => Object.keys(r).join(",");
      const confident = decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds);
      const notPlaced = decideFromGeocode(REQ, MAN, { matches: [] }, ds);
      const notCovered = decideFromGeocode(REQ, MAN, { matches: [gm({ lon: 0, lat: 0 })] }, ds);
      expect(keys(notPlaced)).toBe(keys(confident));
      expect(keys(notCovered)).toBe(keys(confident));
      expect(["confident", "not_placed", "not_covered"]).toEqual([confident.status, notPlaced.status, notCovered.status]);
    });

    it("always has a candidates list", async () => {
      const ds = await world([{ ed: "31-1" }]);
      for (const matches of [[], [gm(mid, "w")], [gm({ lon: 0, lat: 0 })], [gm(mid)]]) {
        expect(Array.isArray(decideFromGeocode(REQ, MAN, { matches }, ds).candidates)).toBe(true);
      }
    });

    it("serializes to identical bytes for the same input and for a different Feature order", async () => {
      const specs: Spec[] = [{ ed: "31-1" }, { ed: "31-2" }, { ed: "31-3", quality: "approximate" }, NORTH];
      const a = await world(specs);
      const b = await world([...specs].reverse());
      const geo = { matches: [gm(mid)] };
      const first = JSON.stringify(decideFromGeocode(REQ, MAN, geo, a));
      expect(JSON.stringify(decideFromGeocode(REQ, MAN, geo, a))).toBe(first);
      expect(JSON.stringify(decideFromGeocode(REQ, MAN, geo, b))).toBe(first);
    });

    it("copies the Outline geometry instead of sharing it with the dataset", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const r = decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds);
      const shipped = ds.cities.manhattan.byEd.get("31-1")?.geometry;
      expect(r.candidates[0].geometry).toEqual(shipped);
      expect(r.candidates[0].geometry).not.toBe(shipped);
    });

    it("carries no person-data fields", async () => {
      const ds = await world([{ ed: "31-1" }, EAST_FAR]);
      const text = JSON.stringify(decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, ds));
      expect(text).not.toMatch(/"(name|age|occupation|race)"/i);
    });
  });
});

describe("orderCandidates (18.5)", () => {
  const cand = (ed: string, confidence: Candidate["confidence"], distance_m: number | null): Candidate => ({
    ed,
    quality: "exact",
    reason: null,
    basis: "contains",
    confidence,
    distance_m,
    sides: [],
    geometry: null,
    notes: [],
  });

  it("sorts by confidence, then ascending distance with null last, and is stable", () => {
    const list = [
      cand("a", "low", 5),
      cand("b", "medium", 30),
      cand("c", "low", null),
      cand("d", "medium", 10),
      cand("e", "low", 5),
      cand("f", "high", 99),
    ];
    expect(orderCandidates(list, "none").map((c) => c.ed)).toEqual(["f", "d", "b", "a", "e", "c"]);
  });

  it("keeps the first Candidate first for a side-point tie-break and sorts the rest", () => {
    const list = [cand("a", "low", 50), cand("b", "medium", 5), cand("c", "medium", 1)];
    expect(orderCandidates(list, "side_point").map((c) => c.ed)).toEqual(["a", "c", "b"]);
    expect(orderCandidates(list, "side_point_conflict").map((c) => c.ed)).toEqual(["a", "c", "b"]);
    expect(orderCandidates(list, "none").map((c) => c.ed)).toEqual(["c", "b", "a"]);
  });

  it("does not modify its input", () => {
    const list = [cand("a", "low", 1), cand("b", "medium", 2)];
    orderCandidates(list, "none");
    expect(list.map((c) => c.ed)).toEqual(["a", "b"]);
  });
});

describe("NO_TIE_BREAK", () => {
  it("is the neutral outcome", () => {
    expect(NO_TIE_BREAK).toEqual({ tie_break: "none", choice: null, forceCandidates: false });
  });
});

// ---------------------------------------------------------------------------------------------
// Property 28: Status and confidence invariants
// **Validates: Requirements 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 18.5**
// ---------------------------------------------------------------------------------------------

const BROADWAY: ValidRequest = { address: "5 Broadway", house_number: "5", street: "Broadway", city: "New York", zip: null };
const CONF_RANK = { high: 0, medium: 1, low: 2 } as const;

/**
 * Squares of 0.001 deg (about 111 m) spread over about 1.3 km east-west and 0.9 km north-south in
 * 0.0002 deg steps, so generated Outlines overlap, touch, sit within tolerance of each other, and
 * leave gaps wider than 400 m. ED IDs are unique per city.
 */
const specsArb = (prefix: string, maxLength: number): fc.Arbitrary<Spec[]> =>
  fc
    .array(
      fc.record({
        quality: fc.constantFrom<"exact" | "approximate" | "unresolved">("exact", "exact", "approximate", "unresolved"),
        dx: fc.integer({ min: 0, max: 60 }),
        dy: fc.integer({ min: 0, max: 40 }),
      }),
      { maxLength },
    )
    .map((a) =>
      a.map((s, i): Spec => ({ ed: `${prefix}-${i + 1}`, quality: s.quality, at: [LON + s.dx * 0.0002, LAT + s.dy * 0.0002] })),
    );

/** Points from about 100 m west/south of the base square to about 1.2 km east and 1 km north, on a roughly 1 m grid. */
const pointArb: fc.Arbitrary<LatLon> = fc
  .record({ px: fc.integer({ min: -100, max: 1400 }), py: fc.integer({ min: -100, max: 900 }) })
  .map(({ px, py }) => ({ lon: LON + px * 1e-5, lat: LAT + py * 1e-5 }));

const farPointArb: fc.Arbitrary<LatLon> = fc.constantFrom({ lon: -74.5, lat: 41.5 }, { lon: 0, lat: 0 });

const worldArb = fc.record({
  manhattan: specsArb("31", 7),
  boston: specsArb("15", 3),
  city: fc.constantFrom<CoveredCity>("manhattan", "boston"),
});

const rank = (c: Candidate): number => CONF_RANK[c.confidence];

/** True when `list` is sorted by Confidence, then ascending distance with null last (18.5). */
function isSorted(list: readonly Candidate[]): boolean {
  for (let i = 1; i < list.length; i += 1) {
    const a = list[i - 1];
    const b = list[i];
    if (rank(a) !== rank(b)) {
      if (rank(a) > rank(b)) return false;
      continue;
    }
    if (b.distance_m === null) continue;
    if (a.distance_m === null || a.distance_m > b.distance_m) return false;
  }
  return true;
}

interface Oracle {
  cd: CityDataset;
  point: LatLon;
  /** The ranked list `decide` was given (search, or nearby when search was empty). */
  found: readonly Found[];
  /** Which Candidate may be confident through the side-point choice (14.3): its ED, "any", or none. */
  choice: string | "any" | null;
  /** Whether a single found Candidate must have been padded (15.6, 15.9). */
  checkPadding: boolean;
  /** ED IDs of the dataset (the `not_placed` message must name none of them). */
  allEds: readonly string[];
}

/** Every invariant of Property 28 for one response. */
function expectInvariants(r: ResolveResponse, o: Oracle): void {
  const cs = r.candidates;
  const confidentCount = cs.filter((c) => c.confidence === "high").length;

  // 15.8 and 15.2: confident iff exactly one Candidate and it is `high`; `high` nowhere else.
  expect(r.status === "confident").toBe(cs.length === 1 && cs[0].confidence === "high");
  if (r.status !== "confident") expect(confidentCount).toBe(0);
  if (r.status === "confident") expect(cs).toHaveLength(1);

  // Statuses without Candidates (15.7); the not_placed message names no district.
  if (r.status === "not_placed" || r.status === "not_covered") {
    expect(cs).toEqual([]);
    expect(r.candidate_total).toBe(0);
  }
  if (r.status === "not_placed") {
    // Plain from `decide` (no Candidate found), or with the 17.2 or 17.3 reason from the street-name fallback.
    expect([
      MESSAGES.not_placed,
      `${MESSAGES.not_placed} ${STREET_FALLBACK_REASONS.none}`,
      `${MESSAGES.not_placed} ${STREET_FALLBACK_REASONS.too_many}`,
    ]).toContain(r.message);
    for (const ed of o.allEds) expect(r.message).not.toContain(ed);
  }

  const sure = search(o.cd, o.point);
  const loneExactContains = sure.length === 1 && sure[0].outline.quality === "exact" && sure[0].basis === "contains";

  if (r.status === "confident") {
    // 15.1: single exact `contains` Candidate with nothing else within tolerance, or the side-point choice.
    const c = cs[0];
    const viaSearch = loneExactContains && sure[0].outline.ed === c.ed && c.quality === "exact" && c.basis === "contains";
    const viaChoice = o.choice === "any" || (o.choice !== null && o.choice === c.ed);
    expect(viaSearch || viaChoice).toBe(true);
    expect(r.tie_break).not.toBe("side_point_conflict");
  } else if (r.tie_break === "none" && r.status !== "multi_place" && loneExactContains) {
    // 15.1 converse: a lone exact `contains` Outline with no tie-break in play must be confident.
    expect(r.status).toBe("confident");
  }

  if (r.status === "candidates" || r.status === "multi_place") {
    // 15.3, 15.4: medium for exact contains or within_tolerance, low for everything else.
    for (const c of cs) {
      const medium = c.quality === "exact" && (c.basis === "contains" || c.basis === "within_tolerance");
      expect(c.confidence).toBe(medium ? "medium" : "low");
      if (c.quality === "approximate" || c.basis === "nearby" || c.basis === "street_name") expect(c.confidence).toBe("low");
    }

    // 15.5, 15.9: 2 to 4 Candidates unless the city has at most one non-unresolved Outline.
    const usable = o.cd.indexed.filter((x) => x.quality !== "unresolved" && x.geometry !== null);
    if (usable.length >= 2) expect(cs.length).toBeGreaterThanOrEqual(2);
    else expect(cs).toHaveLength(1);
    expect(cs.length).toBeLessThanOrEqual(4);
    expect(new Set(cs.map((c) => c.ed)).size).toBe(cs.length);
    expect(r.candidate_total).toBeGreaterThanOrEqual(cs.length);

    // 15.6, 15.9: a single found Candidate is padded with the nearest other Outline as nearby/low.
    if (o.checkPadding && o.found.length === 1) {
      const only = o.found[0];
      const others = usable.filter((x) => x !== only.outline);
      if (others.length === 0) {
        expect(cs.map((c) => c.ed)).toEqual([only.outline.ed]);
      } else {
        const nearest = Math.min(...others.map((x) => Math.round(pointVsRing(o.point, x.geometry!.coordinates[0]).distance)));
        expect(cs).toHaveLength(2);
        const pad = cs.find((c) => c.ed !== only.outline.ed);
        expect(cs.some((c) => c.ed === only.outline.ed)).toBe(true);
        expect(pad).toMatchObject({ basis: "nearby", confidence: "low", distance_m: nearest });
        expect(r.candidate_total).toBe(2);
      }
    }
  }

  // 18.5: ordered by Confidence then distance (null last); a pinned tie-break Candidate stays first.
  const pinned = r.tie_break === "side_point" || r.tie_break === "side_point_conflict";
  expect(isSorted(pinned ? cs.slice(1) : cs)).toBe(true);
}

const edsOf = (ds: Dataset): string[] => [...ds.cities.manhattan.byEd.keys(), ...ds.cities.boston.byEd.keys()];

// Determinism of this suite: a fixed fast-check seed, plus explicit examples that reach every status
// the coverage checks below demand (confident, candidates, not_placed, not_covered). Without them,
// about 1 run in 30 never generated a `confident` case and the coverage check failed. The properties
// themselves are unchanged and still run `numRuns` generated cases after the examples.
const SEED = 20261121;
const px = (n: number): number => LON + n * 1e-5;
const py = (n: number): number => LAT + n * 1e-5;
/** A point 50 steps (about 0.0005 deg) into the base square: inside the square at (LON, LAT). */
const INSIDE_BASE: LatLon = { lon: px(50), lat: py(50) };
const SQUARE_A: Spec = { ed: "31-1", quality: "exact", at: [LON, LAT] };
const SQUARE_B: Spec = { ed: "31-2", quality: "exact", at: [LON, LAT] };
const SQUARE_C: Spec = { ed: "31-3", quality: "approximate", at: [LON, LAT] };

describe("Property 28: status and confidence invariants", () => {
  it("holds for decideFromGeocode over generated datasets and geocode entries (0 to 12 matches)", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.asyncProperty(
        worldArb,
        fc.array(
          fc.record({
            near: pointArb,
            far: farPointArb,
            useFar: fc.integer({ min: 0, max: 5 }),
            pre: fc.constantFrom("", "e", "w"),
            side: fc.option(pointArb, { nil: null }),
          }),
          { maxLength: 12 },
        ),
        async (w, ms) => {
          const ds = await world(w.manhattan, w.boston);
          const cov = w.city === "manhattan" ? MAN : BOS;
          const matches = ms.map((m) =>
            gm(m.useFar === 0 ? m.far : m.near, m.pre, {
              side_point: m.side === null ? null : { lat: m.side.lat, lon: m.side.lon },
            }),
          );
          const r = decideFromGeocode(BROADWAY, cov, { matches }, ds);
          seen.add(r.status);
          if (r.status === "not_covered") {
            expect(r.candidates).toEqual([]);
            return;
          }
          const cd = ds.cities[w.city];
          const inside = matches.filter((m) => insideBbox(cd.bbox, m));
          if (r.status === "multi_place") {
            // 12.1, 12.5: several places. Union Candidates are never `high`, at most 4, and no point was resolved.
            expect(inside.length).toBeGreaterThan(1);
            expect(r.candidates.length).toBeLessThanOrEqual(r.status === "multi_place" ? 6 : 4);
            expect(r.candidates.every((c) => c.confidence !== "high")).toBe(true);
            expect(r.candidate_total).toBeGreaterThanOrEqual(r.candidates.length);
            expect(r.matches!.length).toBe(Math.min(10, inside.length));
            expect(r.match_total).toBe(inside.length);
            expect(r.side_point).toBeNull();
            expect(r.tie_break).toBe("none");
            return;
          }
          // 12.7: the match that is resolved is the one nearest to an Outline of the shared ED set.
          const first = inside.length === 0 ? undefined : chooseResolved(inside.map((q) => analyseMatch(cd, q))).match;
          if (first === undefined) {
            // Every match was filtered out before a point was resolved.
            expect(r.status).toBe("not_placed");
            expectInvariants(r, { cd, point: { lon: 0, lat: 0 }, found: [], choice: null, checkPadding: false, allEds: edsOf(ds) });
            return;
          }
          const point: LatLon = { lat: first.lat, lon: first.lon };
          let found = search(cd, point);
          if (found.length === 0) found = nearby(cd, point);
          expectInvariants(r, {
            cd,
            point,
            found,
            choice: r.tie_break === "side_point" ? "any" : null,
            checkPadding: r.tie_break === "none",
            allEds: edsOf(ds),
          });
        },
      ),
      {
        numRuns: 300,
        seed: SEED,
        examples: [
          // confident: one exact square contains the only match
          [
            { manhattan: [SQUARE_A], boston: [], city: "manhattan" },
            [{ near: INSIDE_BASE, far: { lon: 0, lat: 0 }, useFar: 1, pre: "", side: null }],
          ],
          // candidates: two exact squares contain the match
          [
            { manhattan: [SQUARE_A, SQUARE_B], boston: [], city: "manhattan" },
            [{ near: INSIDE_BASE, far: { lon: 0, lat: 0 }, useFar: 1, pre: "", side: null }],
          ],
          // not_placed: the geocoder returned nothing
          [{ manhattan: [SQUARE_A], boston: [], city: "manhattan" }, []],
          // not_covered: the only match is outside the city's bbox
          [
            { manhattan: [SQUARE_A], boston: [], city: "manhattan" },
            [{ near: INSIDE_BASE, far: { lon: 0, lat: 0 }, useFar: 0, pre: "", side: null }],
          ],
        ],
      },
    );
    // The generators must reach every status this path can return, or the property would be vacuous.
    for (const s of ["confident", "candidates", "not_placed", "not_covered"]) expect([s, seen.has(s)]).toEqual([s, true]);
  });

  it("holds for decide + shapeDecision with generated side-point outcomes (14.3, 14.4)", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.asyncProperty(
        specsArb("31", 7),
        pointArb,
        fc.constantFrom("none", "choice", "pinned", "conflict"),
        fc.nat(),
        async (specs, point, kind, pick) => {
          const ds = await world(specs);
          const cd = ds.cities.manhattan;
          let found = search(cd, point);
          if (found.length === 0) found = nearby(cd, point);
          const exact = found.filter((f) => f.outline.quality === "exact");
          const chosen = kind === "choice" && exact.length > 0 ? exact[pick % exact.length] : null;
          const tb =
            kind === "none"
              ? NO_TIE_BREAK
              : kind === "conflict"
                ? { tie_break: "side_point_conflict" as const, choice: null, forceCandidates: true }
                : { tie_break: "side_point" as const, choice: chosen, forceCandidates: false };
          const decision = decide(cd, point, found, tb);
          const r = shapeDecision({ city: "manhattan", decision, point, addressExistsToday: true });
          seen.add(r.status);
          expectInvariants(r, {
            cd,
            point,
            found,
            choice: chosen === null ? null : chosen.outline.ed,
            checkPadding: true,
            allEds: edsOf(ds),
          });
          if (kind === "conflict") expect(r.status).not.toBe("confident"); // 14.4
          if (chosen !== null) {
            expect(r.status).toBe("confident"); // 14.3 choice
            expect(r.candidates.map((c) => c.ed)).toEqual([chosen.outline.ed]);
            expect(r.candidate_total).toBe(found.length);
          }
        },
      ),
      {
        numRuns: 300,
        seed: SEED,
        examples: [
          [[SQUARE_A], INSIDE_BASE, "none", 0], // confident
          [[SQUARE_A, SQUARE_B], INSIDE_BASE, "none", 0], // candidates
          [[], INSIDE_BASE, "none", 0], // not_placed
        ],
      },
    );
    for (const s of ["confident", "candidates", "not_placed"]) expect([s, seen.has(s)]).toEqual([s, true]);
  });
});

// ---------------------------------------------------------------------------------------------
// Property 25: Determinism
// **Validates: Requirements 13.8, 21.10**
// The harness-scoring half of 21.10 (identical hit lists and counts) belongs to the harness
// tests of task 7.x; this block covers the resolver half: byte-identical responses.
// ---------------------------------------------------------------------------------------------

/**
 * Like `specsArb`, but on a tiny grid (3 x 2 positions, each square about 5 steps wide), so
 * generated Outlines often coincide exactly or overlap, and distance and Basis ties are common.
 */
const tiedSpecsArb = (prefix: string, maxLength: number): fc.Arbitrary<Spec[]> =>
  fc
    .array(
      fc.record({
        quality: fc.constantFrom<"exact" | "approximate" | "unresolved">("exact", "exact", "approximate", "unresolved"),
        dx: fc.integer({ min: 0, max: 2 }),
        dy: fc.integer({ min: 0, max: 1 }),
      }),
      { maxLength },
    )
    .map((a) =>
      a.map((s, i): Spec => ({ ed: `${prefix}-${i + 1}`, quality: s.quality, at: [LON + s.dx * 0.0005, LAT + s.dy * 0.0005] })),
    );

const tiedPointArb: fc.Arbitrary<LatLon> = fc
  .record({ px: fc.integer({ min: -60, max: 160 }), py: fc.integer({ min: -60, max: 160 }) })
  .map(({ px, py }) => ({ lon: LON + px * 1e-5, lat: LAT + py * 1e-5 }));

/** Reorder `items` by random sort keys (stable, so the result is a function of the keys). */
function permute<T>(items: readonly T[], keys: readonly number[]): T[] {
  return items
    .map((item, i) => ({ item, key: keys[i % keys.length], i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.item);
}

/** The ranked list of a search, reduced to values that do not depend on object identity. */
const foundKey = (fs: readonly Found[]): string => JSON.stringify(fs.map((f) => [f.outline.ed, f.basis, f.distance_m]));

describe("Property 25: determinism", () => {
  it("gives byte-identical responses for repeated calls and for a shuffled Feature order (13.8)", async () => {
    const seen = new Set<string>();
    let multi = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.record({ manhattan: specsArb("31", 7), boston: specsArb("15", 3), point: pointArb }),
          fc.record({ manhattan: tiedSpecsArb("31", 7), boston: tiedSpecsArb("15", 3), point: tiedPointArb }),
        ),
        fc.constantFrom<CoveredCity>("manhattan", "boston"),
        fc.array(fc.nat(), { minLength: 1, maxLength: 12 }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 12 }),
        fc.array(
          fc.record({
            near: fc.boolean(),
            pre: fc.constantFrom("", "e", "w"),
            side: fc.option(tiedPointArb, { nil: null }),
          }),
          { maxLength: 4 },
        ),
        fc.boolean(),
        fc.constantFrom("", "e", "w"),
        fc.constantFrom(BROADWAY, REQ),
        async (w, city, keysM, keysB, ms, farFirst, mainPre, req) => {
          const a = await world(w.manhattan, w.boston);
          const b = await world(permute(w.manhattan, keysM), permute(w.boston, keysB));
          const cov = city === "manhattan" ? MAN : BOS;
          const matches = ms.map((m) =>
            gm(m.near ? w.point : { lon: -74.5, lat: 41.5 }, m.pre, {
              side_point: m.side === null ? null : { lat: m.side.lat, lon: m.side.lon },
            }),
          );
          // Always include one match at the generated point so most runs reach search and decide. With
          // REQ (an E request) a "w" match is a flip, so some runs end in not_placed.
          const main = gm(w.point, mainPre);
          const all = farFirst ? [...matches, main] : [main, ...matches];
          const geo = { matches: all };

          const first = JSON.stringify(decideFromGeocode(req, cov, geo, a));
          const again = JSON.stringify(decideFromGeocode(req, cov, geo, a));
          const shuffled = JSON.stringify(decideFromGeocode(req, cov, geo, b));
          const cloned = JSON.stringify(decideFromGeocode(req, cov, structuredClone(geo), await world(w.manhattan, w.boston)));
          expect(again).toBe(first);
          expect(shuffled).toBe(first);
          expect(cloned).toBe(first);

          const parsed = JSON.parse(first) as ResolveResponse;
          seen.add(parsed.status);
          if (parsed.candidates.length >= 2) multi += 1;

          // The lower layers agree too: same ranked list, in the same order, from either dataset.
          const p = { lat: w.point.lat, lon: w.point.lon };
          expect(foundKey(search(b.cities[city], p))).toBe(foundKey(search(a.cities[city], p)));
          expect(foundKey(nearby(b.cities[city], p))).toBe(foundKey(nearby(a.cities[city], p)));
          expect(b.cities[city].indexed.map((o) => o.ed)).toEqual(a.cities[city].indexed.map((o) => o.ed));
        },
      ),
      {
        numRuns: 300,
        seed: SEED,
        examples: [
          // confident
          [{ manhattan: [SQUARE_A], boston: [], point: INSIDE_BASE }, "manhattan", [0], [0], [], false, "", BROADWAY],
          // candidates with 3 Candidates
          [{ manhattan: [SQUARE_A, SQUARE_B, SQUARE_C], boston: [], point: INSIDE_BASE }, "manhattan", [0], [0], [], false, "", BROADWAY],
          // not_placed: an E request whose only match points west (a flip)
          [{ manhattan: [SQUARE_A], boston: [], point: INSIDE_BASE }, "manhattan", [0], [0], [], false, "w", REQ],
        ],
      },
    );
    // The generators must reach several statuses and multi-Candidate responses, or the property would be vacuous.
    for (const s of ["confident", "candidates", "not_placed"]) expect([s, seen.has(s)]).toEqual([s, true]);
    expect(multi).toBeGreaterThan(0);
  });

  it("gives the same decision and shape for a shuffled Feature order with generated tie-break outcomes (13.8)", async () => {
    await fc.assert(
      fc.asyncProperty(
        tiedSpecsArb("31", 7),
        tiedPointArb,
        fc.array(fc.nat(), { minLength: 1, maxLength: 8 }),
        fc.constantFrom("none", "choice", "pinned", "conflict"),
        fc.nat(),
        async (specs, point, keys, kind, pick) => {
          const run1 = async (order: Spec[]): Promise<string> => {
            const cd = (await world(order)).cities.manhattan;
            let found = search(cd, point);
            if (found.length === 0) found = nearby(cd, point);
            const exact = found.filter((f) => f.outline.quality === "exact");
            const chosen = kind === "choice" && exact.length > 0 ? exact[pick % exact.length] : null;
            const tb =
              kind === "none"
                ? NO_TIE_BREAK
                : kind === "conflict"
                  ? { tie_break: "side_point_conflict" as const, choice: null, forceCandidates: true }
                  : { tie_break: "side_point" as const, choice: chosen, forceCandidates: false };
            const decision = decide(cd, point, found, tb);
            return JSON.stringify(shapeDecision({ city: "manhattan", decision, point, addressExistsToday: true }));
          };
          expect(await run1(permute(specs, keys))).toBe(await run1(specs));
        },
      ),
      { numRuns: 200, seed: SEED },
    );
  });

  it("breaks an exact tie between identical Outlines by ED ID, whatever the Feature order (13.5, 13.8)", async () => {
    const specs: Spec[] = [{ ed: "31-10" }, { ed: "31-2" }, { ed: "31-1" }, { ed: "15-3" }];
    const orders = [specs, [...specs].reverse(), [specs[1], specs[3], specs[0], specs[2]]];
    const out = await Promise.all(
      orders.map(async (o) => JSON.stringify(decideFromGeocode(REQ, MAN, { matches: [gm(mid)] }, await world(o)))),
    );
    expect(out[1]).toBe(out[0]);
    expect(out[2]).toBe(out[0]);
    // ED IDs compare as strings in 13.5: "15-3" < "31-1" < "31-10" < "31-2".
    expect((JSON.parse(out[0]) as ResolveResponse).candidates.map((c) => c.ed)).toEqual(["15-3", "31-1", "31-10", "31-2"]);
  });
});
