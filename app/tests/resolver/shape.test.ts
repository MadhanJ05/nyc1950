import path from "node:path";
import { describe, expect, it } from "vitest";
import { createDatasetLoader, type Outline } from "../../src/lib/resolver/dataset";
import type { Decided, Decision } from "../../src/lib/resolver/decide";
import { isSimpleRing, localFrame, M_PER_DEG_LAT, project } from "../../src/lib/resolver/geometry";
import {
  CANDIDATE_KEYS,
  douglasPeuckerRing,
  MAX_RESPONSE_BYTES,
  MESSAGES,
  orderCandidates,
  RESPONSE_KEYS,
  ResponseTooLargeError,
  responseBytes,
  shapeDecision,
  shapeMultiPlace,
  shapeStreetFallback,
  shapeVanished,
  simplifyChain,
  toCandidate,
} from "../../src/lib/resolver/shape";
import type { Basis, Confidence, QualityFlag, ResolveResponse } from "../../src/lib/resolver/types";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");

// ---------------------------------------------------------------------------------------------
// Builders. Rings are written in metres east/north of (LON0, LAT0) and converted with the same
// scales geometry.ts uses, so a distance in the test is a distance in the code.

const LON0 = -73.98;
const LAT0 = 40.75;
const KX = M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180);

function ringFromMetres(pts: readonly (readonly [number, number])[]): [number, number][] {
  const ring = pts.map(([x, y]) => [LON0 + x / KX, LAT0 + y / M_PER_DEG_LAT] as [number, number]);
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

const SQUARE = ringFromMetres([[0, 0], [100, 0], [100, 80], [0, 80]]);

function outline(ed: string, over: Partial<Outline> = {}): Outline {
  const quality: QualityFlag = over.quality ?? "exact";
  const geometry =
    quality === "unresolved" ? null : (over.geometry ?? { type: "Polygon" as const, coordinates: [SQUARE.map((c) => [...c] as [number, number])] });
  return {
    ed,
    city: "manhattan",
    quality,
    reason: quality === "exact" ? null : "too_few_corners",
    sides: [],
    house_number_ranges: [],
    notes: [],
    bbox: null,
    ...over,
    geometry,
  };
}

function decided(
  ed: string,
  confidence: Confidence,
  distance_m: number | null,
  over: { basis?: Basis; outline?: Partial<Outline> } = {},
): Decided {
  return { outline: outline(ed, over.outline), basis: over.basis ?? "nearby", confidence, distance_m, notes: [] };
}

function decision(candidates: Decided[], status: Decision["status"] = "candidates"): Decision {
  return { status, candidates, candidate_total: candidates.length, tie_break: "none" };
}

const POINT = { lat: 40.7512345678, lon: -73.9812345678 };

function shaped(candidates: Decided[]): ResolveResponse {
  return shapeDecision({ city: "manhattan", decision: decision(candidates), point: POINT, addressExistsToday: true });
}

/** Distance in metres from a position to the nearest edge of a ring. */
function distToRing(pos: readonly number[], ring: readonly (readonly number[])[]): number {
  const f = localFrame({ lat: pos[1], lon: pos[0] });
  let best = Infinity;
  let prev = project(f, ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) {
    const cur = project(f, ring[i][0], ring[i][1]);
    const dx = cur[0] - prev[0];
    const dy = cur[1] - prev[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : -(prev[0] * dx + prev[1] * dy) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, Math.hypot(prev[0] + t * dx, prev[1] + t * dy));
    prev = cur;
  }
  return best;
}

function expectValidRing(ring: readonly (readonly number[])[]): void {
  expect(ring.length).toBeGreaterThanOrEqual(4);
  expect(ring[0]).toEqual(ring[ring.length - 1]);
  expect(isSimpleRing(ring)).toBe(true);
}

// ---------------------------------------------------------------------------------------------

describe("Candidate fields (18.1, 18.6)", () => {
  it("returns every field in fixed order, with a null reason for exact and whole-metre distance", () => {
    const c = toCandidate(
      decided("31-7", "medium", 12.5, { basis: "within_tolerance", outline: { sides: ["W 103rd St", "Amsterdam Ave"] } }),
    );
    expect(Object.keys(c)).toEqual([...CANDIDATE_KEYS]);
    expect(c).toMatchObject({
      ed: "31-7",
      quality: "exact",
      reason: null,
      basis: "within_tolerance",
      confidence: "medium",
      distance_m: 13, // rounded to the nearest whole metre
      sides: ["W 103rd St", "Amsterdam Ave"], // the order of the NARA boundary text
      notes: [],
    });
    expect(c.geometry?.type).toBe("Polygon");
  });

  it("keeps the reason of an approximate Outline and a distance of 0 for contains", () => {
    const c = toCandidate(decided("31-8", "low", 0, { basis: "contains", outline: { quality: "approximate" } }));
    expect(c.reason).toBe("too_few_corners");
    expect(c.distance_m).toBe(0);
  });

  it("gives an unresolved Outline null geometry and null distance and still returns ED and sides (18.6)", () => {
    const c = toCandidate(
      decided("31-9", "low", 7.4, { basis: "street_name", outline: { quality: "unresolved", sides: ["Lenox Ave"] } }),
    );
    expect(c.geometry).toBeNull();
    expect(c.distance_m).toBeNull();
    expect(c).toMatchObject({ ed: "31-9", quality: "unresolved", sides: ["Lenox Ave"] });
  });

  it("returns an empty sides list when the boundary text names no street", () => {
    expect(toCandidate(decided("31-1", "low", 3)).sides).toEqual([]);
  });
});

describe("Candidate order (18.5)", () => {
  it("sorts by Confidence, then ascending distance with null last, and is stable", () => {
    const r = shaped([
      decided("a", "low", null),
      decided("b", "medium", 30),
      decided("c", "high", 50),
      decided("d", "medium", 4),
      decided("e", "medium", null),
      decided("f", "medium", 4),
    ]);
    expect(r.candidates.map((c) => c.ed)).toEqual(["c", "d", "f", "b", "e", "a"]);
  });

  it("keeps the side-point choice first and sorts the rest (14.2, 14.4)", () => {
    const list = ["a", "b", "c"].map((ed, i) => toCandidate(decided(ed, i === 0 ? "low" : "medium", [50, 9, 2][i])));
    expect(orderCandidates(list, "side_point").map((c) => c.ed)).toEqual(["a", "c", "b"]);
    expect(orderCandidates(list, "none").map((c) => c.ed)).toEqual(["c", "b", "a"]);
  });

  it("keeps the 16.4 block-rule order: a null distance before a 0 distance of the same Confidence", () => {
    // 16.4 puts an `unresolved` range-admitting district (null distance) before an exact one with no range (0).
    const list = [
      decided("31-1", "medium", null, { basis: "block_rule", outline: { quality: "unresolved" } }),
      decided("31-2", "medium", 0, { basis: "block_rule" }),
      decided("31-3", "low", 0, { basis: "block_rule" }),
    ];
    const r = shapeVanished({
      city: "manhattan",
      decision: decision(list),
      segment: { a: [40.7, -73.9], b: [40.7001, -73.9001] },
    });
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1", "31-2", "31-3"]);
  });

  it("keeps the 17.4 street-name order (ascending ED, all low, null distance)", () => {
    const list = ["31-2", "31-10", "31-11"].map((ed) => decided(ed, "low", null, { basis: "street_name" }));
    const r = shapeStreetFallback({
      city: "manhattan",
      outcome: { kind: "candidates", decision: decision(list) },
      vanished: false,
    });
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-2", "31-10", "31-11"]);
  });
});

describe("map_position (18.2)", () => {
  it("is the geocoded point, rounded to 6 decimals", () => {
    const r = shaped([decided("a", "medium", 0), decided("b", "low", 9)]);
    expect(r.map_position).toEqual({ kind: "point", lat: 40.751235, lon: -73.981235 });
  });

  it("is the two end points of the block segment for a vanished address", () => {
    const r = shapeVanished({
      city: "manhattan",
      decision: decision([decided("a", "medium", 0), decided("b", "low", 0)]),
      segment: { a: [40.7970001, -73.9690002], b: [40.7981234, -73.9701239] },
    });
    expect(r.map_position).toEqual({ kind: "segment", a: [40.797, -73.969], b: [40.798123, -73.970124] });
    expect(r.side_point).toBeNull();
    expect(r.address_exists_today).toBe(false);
  });

  it("is null when there is neither a point nor a segment (street-name fallback, disambiguation)", () => {
    const fb = shapeStreetFallback({
      city: "manhattan",
      outcome: { kind: "candidates", decision: decision([decided("a", "low", null), decided("b", "low", null)]) },
      vanished: false,
    });
    expect(fb.map_position).toBeNull();
    expect(fb.candidates).toHaveLength(2);
    const none = shapeStreetFallback({ city: "boston", outcome: { kind: "none" }, vanished: false });
    expect(none.map_position).toBeNull();
    expect(none.candidates).toEqual([]);
    const dis = shapeMultiPlace({
      city: "boston",
      candidates: [decided("a", "medium", 0), decided("b", "low", 20)],
      candidate_total: 2,
      matches: [],
      match_total: 0,
      zipMissed: false, places: [], place_total: 0,
    });
    expect(dis.map_position).toBeNull();
    expect(dis.candidates).toHaveLength(2);
  });
});

describe("simplification (18.3)", () => {
  it("drops a vertex within 1 m of its neighbours' chord and keeps one that is farther", () => {
    const ring = ringFromMetres([[0, 0], [50, 0.5], [100, 0], [100, 80], [50, 82], [0, 80]]);
    const out = douglasPeuckerRing(ring, 1);
    expect(out).toHaveLength(ring.length - 1); // (50, 0.5) is gone, (50, 82) stays
    expect(out).not.toContainEqual(ring[1]);
    expect(out).toContainEqual(ring[4]);
    expectValidRing(out);
  });

  it("rejects a result with fewer than 4 positions and ships the ring as it is", () => {
    const tri = ringFromMetres([[0, 0], [100, 0], [50, 0.2]]);
    expect(douglasPeuckerRing(tri, 1)).toHaveLength(3);
    expect(simplifyChain(tri)).toEqual([tri]);
  });

  it("ships a plain block-sized outline with its corners unchanged", () => {
    expect(toCandidate(decided("a", "high", 0)).geometry?.coordinates[0]).toEqual(SQUARE);
  });

  it("doubles the tolerance while a ring has more than 200 positions, and stays within 32 m", () => {
    // Sawtooth, 100 teeth along the south side, 20 m deep: 1 to 16 m keep every tooth, 32 m removes them.
    const pts: [number, number][] = [];
    for (let i = 0; i < 100; i++) pts.push([i * 10, 0], [i * 10 + 5, -20]);
    pts.push([1000, 0], [1000, 500], [0, 500]);
    const ring = ringFromMetres(pts);
    expect(ring.length).toBeGreaterThan(200);
    const c = toCandidate(decided("a", "medium", 0, { outline: { geometry: { type: "Polygon", coordinates: [ring] } } }));
    const out = c.geometry!.coordinates[0];
    expect(out.length).toBeLessThanOrEqual(200);
    expectValidRing(out);
    for (const p of ring) expect(distToRing(p, out)).toBeLessThanOrEqual(32 + 1e-6);
  });

  it("rejects a simplified ring that self-intersects and keeps the previous tolerance", () => {
    // A thin corridor. A spike tip at (50, 10.3) pokes up toward the upper edge, whose middle vertex sits
    // `bump` metres above the straight line between its ends. Dropping that vertex puts the edge below the tip.
    const corridor = (bump: number) =>
      ringFromMetres([[0, 10], [0, 0], [40, 0], [50, 10.3], [60, 0], [99, 0], [100, 10], [50, 10 + bump]]);
    // bump 0.8: already the 1 m result crosses the spike, so the ring is shipped as it is.
    const r08 = corridor(0.8);
    expect(isSimpleRing(r08)).toBe(true);
    expect(douglasPeuckerRing(r08, 1)).not.toEqual(r08);
    expect(isSimpleRing(douglasPeuckerRing(r08, 1))).toBe(false);
    expect(simplifyChain(r08)).toEqual([r08]);
    // bump 1.8: the 1 m result is fine, the 2 m result crosses the spike, so the chain stops at 1 m.
    const r18 = corridor(1.8);
    expect(isSimpleRing(r18)).toBe(true);
    const chain = simplifyChain(r18);
    expect(chain).toHaveLength(1);
    expect(chain[0]).toEqual(douglasPeuckerRing(r18, 1));
    expect(isSimpleRing(douglasPeuckerRing(r18, 2))).toBe(false);
    // The shipped geometry is the accepted ring.
    const c = toCandidate(decided("a", "high", 0, { outline: { geometry: { type: "Polygon", coordinates: [r08] } } }));
    expect(c.geometry!.coordinates[0]).toEqual(r08);
  });

  it("isSimpleRing refuses a bow-tie, a repeated vertex, a touching ring and an open ring", () => {
    expect(isSimpleRing(ringFromMetres([[0, 0], [100, 100], [100, 0], [0, 100]]))).toBe(false); // bow-tie
    expect(isSimpleRing(ringFromMetres([[0, 0], [100, 0], [100, 0], [100, 80], [0, 80]]))).toBe(false); // repeated vertex
    expect(isSimpleRing(ringFromMetres([[0, 0], [100, 0], [100, 80], [50, 0], [50, 80], [0, 80]]))).toBe(false); // touches/crosses
    expect(isSimpleRing(SQUARE.slice(0, -1))).toBe(false); // not closed
    expect(isSimpleRing(SQUARE)).toBe(true);
  });
});

describe("response size (18.3)", () => {
  it("serializes 4 Candidates with the largest committed outlines to at most 51,200 bytes", async () => {
    const ds = await createDatasetLoader({ dataRoot: path.join(repoRoot, "data") })();
    const all = [...ds.cities.manhattan.indexed, ...ds.cities.boston.indexed];
    expect(all.length).toBeGreaterThan(3000);
    // Largest rings first (positions), then by serialized size.
    const biggest = [...all]
      .sort((a, b) => b.geometry!.coordinates[0].length - a.geometry!.coordinates[0].length || a.ed.localeCompare(b.ed))
      .slice(0, 4);
    const r = shapeMultiPlace({
      city: "manhattan",
      candidates: biggest.map((o) => ({ outline: o, basis: "nearby" as const, confidence: "low" as const, distance_m: 150, notes: [] })),
      candidate_total: 4,
      matches: [],
      match_total: 0,
      zipMissed: false, places: [], place_total: 0,
    });
    expect(r.candidates).toHaveLength(4);
    for (const c of r.candidates) expect(c.geometry).not.toBeNull();
    const bytes = responseBytes(r);
    expect(bytes).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(r)).length).toBe(bytes);
  });

  it("ships a valid, closed, simple ring within 32 m of the original for every committed outline", async () => {
    const ds = await createDatasetLoader({ dataRoot: path.join(repoRoot, "data") })();
    for (const o of [...ds.cities.manhattan.indexed, ...ds.cities.boston.indexed]) {
      const orig = o.geometry!.coordinates[0];
      const out = toCandidate({ outline: o, basis: "nearby", confidence: "low", distance_m: 1, notes: [] }).geometry!.coordinates[0];
      expectValidRing(out);
      expect(out.length).toBeLessThanOrEqual(orig.length);
      for (const p of orig) {
        if (distToRing(p, out) > 32 + 1e-6) throw new Error(`${o.ed}: vertex ${p} is farther than 32 m from the shipped ring`);
      }
    }
  });

  it("raises ResponseTooLargeError when even 32 m cannot bring the response under the limit", () => {
    // 1,600 teeth 100 m deep: every tolerance up to 32 m keeps all 3,200 positions (about 75 KB).
    const pts: [number, number][] = [];
    for (let i = 0; i < 1600; i++) pts.push([i * 20, 0], [i * 20 + 10, -100]);
    pts.push([32000, 0], [32000, 1000], [0, 1000]);
    const geometry = { type: "Polygon" as const, coordinates: [ringFromMetres(pts)] };
    expect(() => shaped([decided("a", "high", 0, { outline: { geometry } })])).toThrow(ResponseTooLargeError);
  }, 30_000);
});

describe("no person data (18.4)", () => {
  const ALLOWED = new Set<string>([
    ...RESPONSE_KEYS,
    ...CANDIDATE_KEYS,
    // geometry, map_position, side_point, matches
    "type", "coordinates", "kind", "lat", "lon", "a", "b", "tiger_side", "tiger_line_id", "id", "matched", "zip",
  ]);
  const FORBIDDEN_TOKENS = new Set([
    "name", "names", "surname", "age", "occupation", "race", "color", "colour", "sex", "birth", "birthplace",
    "household", "person", "people", "relationship", "resident", "residents", "occupant", "occupants",
  ]);
  const personLike = (key: string): boolean => key.toLowerCase().split(/[^a-z]+/).some((t) => FORBIDDEN_TOKENS.has(t));

  function keysOf(v: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
    else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        out.add(k);
        keysOf(x, out);
      }
    }
    return out;
  }

  const responses = (): ResolveResponse[] => {
    const two = [decided("31-1", "medium", 0, { outline: { sides: ["W 103rd St"] } }), decided("31-2", "low", 40)];
    return [
      shaped(two),
      shapeMultiPlace({
        city: "boston",
        candidates: two,
        candidate_total: 2,
        matches: [{ id: "m_1", matched: "1 GREEN ST, BOSTON, MA, 02130", zip: "02130", lat: 42.3, lon: -71.1 }],
        match_total: 1,
        zipMissed: true, places: [], place_total: 0,
      }),
      shapeVanished({ city: "manhattan", decision: decision(two), segment: { a: [40.8, -73.97], b: [40.8001, -73.9701] } }),
      shapeStreetFallback({ city: "manhattan", outcome: { kind: "candidates", decision: decision(two) }, vanished: true }),
      shapeStreetFallback({ city: "manhattan", outcome: { kind: "too_many" }, vanished: false }),
    ];
  };

  it("writes only the documented fields, none of them a person or race field", () => {
    for (const r of responses()) {
      for (const k of keysOf(r)) {
        expect(ALLOWED.has(k), `unexpected field "${k}"`).toBe(true);
        expect(personLike(k), `person-data-like field "${k}"`).toBe(false);
      }
    }
  });

  it("never puts race in any message", () => {
    for (const r of responses()) expect(r.message).not.toMatch(/\brace\b|\bnegro\b|\bcolou?red\b|\bwhite\b/i);
    for (const m of Object.values(MESSAGES)) expect(m).not.toMatch(/\brace\b|\bnegro\b|\bcolou?red\b|\bwhite\b/i);
  });

  it("serializes identically on a repeat call (13.8)", () => {
    const a = JSON.stringify(shaped([decided("a", "medium", 3), decided("b", "low", 40)]));
    const b = JSON.stringify(shaped([decided("a", "medium", 3), decided("b", "low", 40)]));
    expect(a).toBe(b);
  });
});
