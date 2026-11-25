import { describe, expect, it } from "vitest";
import { loadDataset, type Dataset } from "../../src/lib/resolver/dataset";
import {
  allSameEdSet,
  analyseMatch,
  buildMatchList,
  chooseResolved,
  matchId,
  selectCandidates,
  unionFound,
  zipFilter,
} from "../../src/lib/resolver/disambiguate";
import type { GeocodeMatch } from "../../src/lib/resolver/geocoder";
import { M_PER_DEG_LAT, type LatLon } from "../../src/lib/resolver/geometry";
import { decideFromGeocode } from "../../src/lib/resolver/resolve";
import type { ValidRequest } from "../../src/lib/resolver/validate";

// Test world: rectangles in Boston, each 0.002 x 0.002 deg (about 220 m x 165 m).
const SIZE = 0.002;
const m = (metres: number): number => metres / M_PER_DEG_LAT;

interface Spec {
  ed: string;
  lon: number;
  lat: number;
  quality?: "exact" | "approximate" | "unresolved";
}

function feature(s: Spec): object {
  const quality = s.quality ?? "exact";
  const { lon, lat } = s;
  return {
    type: "Feature",
    properties: {
      ed: s.ed,
      city: "boston",
      quality,
      reason: quality === "exact" ? null : "non_street_boundary_unresolved",
      sides: [],
      house_number_ranges: [],
      notes: [],
    },
    geometry:
      quality === "unresolved"
        ? null
        : { type: "Polygon", coordinates: [[[lon, lat], [lon + SIZE, lat], [lon + SIZE, lat + SIZE], [lon, lat + SIZE], [lon, lat]]] },
  };
}

async function world(specs: Spec[]): Promise<Dataset> {
  const doc = (c: string, list: Spec[]) =>
    JSON.stringify({ type: "FeatureCollection", schema_version: 1, city: c, features: list.map(feature) });
  return loadDataset({
    dataRoot: "/virtual",
    readText: async (p) => (p.endsWith("boston.geojson") ? doc("boston", specs) : doc("manhattan", [])),
  });
}

const req = (zip: string | null = null): ValidRequest => ({
  address: "26 Green St",
  house_number: "26",
  street: "Green St",
  city: "Boston",
  zip,
});
const BOS = { covered: true, city: "boston", state: "MA" } as const;

function gm(zip: string, p: LatLon, extra: Partial<GeocodeMatch> = {}): GeocodeMatch {
  return {
    matched: `26 GREEN ST, BOSTON, MA, ${zip}`,
    zip,
    pre: "",
    lat: p.lat,
    lon: p.lon,
    side_point: null,
    tiger_side: null,
    tiger_line_id: null,
    block_geoid: null,
    ...extra,
  };
}

// Charlestown (02129) and Jamaica Plain (02130) are about 7 km apart.
const CT: Spec = { ed: "15-99", lon: -71.064, lat: 42.376 };
const JP_UNRESOLVED: Spec = { ed: "15-1091", lon: -71.1135, lat: 42.3125, quality: "unresolved" };
const JP_APPROX: Spec = { ed: "15-1091", lon: -71.1135, lat: 42.3125, quality: "approximate" };
// FAR sits south-west of both places so the union bounding box of the city covers them.
const FAR: Spec = { ed: "15-500", lon: -71.13, lat: 42.3 };
const IN_CT: LatLon = { lon: -71.063, lat: 42.377 };
const IN_JP: LatLon = { lon: -71.1125, lat: 42.3135 };

const GREEN_02129 = gm("02129", IN_CT);
const GREEN_02130 = gm("02130", IN_JP);

const run = (ds: Dataset, matches: GeocodeMatch[], zip: string | null = null) =>
  decideFromGeocode(req(zip), BOS, { matches }, ds);

describe("Green St: two places, the second in an unresolved district (bos30)", () => {
  it("no ZIP: multi_place, never confident, and the unplaced match is listed (12.1)", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130]);
    expect(r.status).toBe("multi_place");
    expect(r.matches?.map((x) => x.zip)).toEqual(["02129", "02130"]);
    expect(r.match_total).toBe(2);
    expect(r.candidates.map((c) => c.ed)).toContain("15-99");
    expect(r.candidates.every((c) => c.confidence !== "high")).toBe(true);
    expect(r.side_point).toBeNull();
    expect(r.tie_break).toBe("none");
    expect(r.message).toMatch(/more than one place/);
  });

  it("the empty ED set differs from {15-99}: the nearby fallback never makes it equal to it", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const cd = ds.cities.boston;
    const a = analyseMatch(cd, GREEN_02129);
    const b = analyseMatch(cd, GREEN_02130);
    expect(a.edSet).toEqual(["15-99"]);
    expect(b.edSet).toEqual([]); // search and nearby are both empty here
    expect(allSameEdSet([a, b])).toBe(false);
  });

  it("with a nearby district, the second ED set is that nearby set, still different", async () => {
    const near: Spec = { ed: "15-1101", lon: IN_JP.lon + 0.0005, lat: IN_JP.lat + m(300), quality: "exact" };
    const ds = await world([CT, JP_UNRESOLVED, near, FAR]);
    const b = analyseMatch(ds.cities.boston, GREEN_02130);
    expect(b.searched).toEqual([]);
    expect(b.edSet).toEqual(["15-1101"]);
    const r = run(ds, [GREEN_02129, GREEN_02130]);
    expect(r.status).toBe("multi_place");
    expect(r.candidates.map((c) => c.ed).sort()).toEqual(["15-1101", "15-99"]);
    expect(r.candidates.find((c) => c.ed === "15-1101")?.basis).toBe("nearby");
  });

  it("ZIP 02130: the 02129 match is dropped and the answer is never a confident 15-99 (12.6)", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130], "02130");
    expect(r.status).not.toBe("confident");
    expect(r.candidates.map((c) => c.ed)).not.toContain("15-99");
    expect(r.status).toBe("not_placed"); // nothing within 400 m of the Jamaica Plain point
  });

  it("ZIP 02130 with a district nearby: candidates, nearby and low, no 15-99", async () => {
    const near: Spec = { ed: "15-1101", lon: IN_JP.lon + 0.0005, lat: IN_JP.lat + m(300), quality: "exact" };
    const ds = await world([CT, JP_UNRESOLVED, near, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130], "02130");
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).not.toContain("15-99");
    expect(r.candidates.every((c) => c.basis === "nearby" && c.confidence === "low")).toBe(true);
  });

  it("ZIP 02129: the 02130 match is dropped and Charlestown is confident (single match, 12.6, 15.1)", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130], "02129");
    expect(r.status).toBe("confident");
    expect(r.candidates.map((c) => c.ed)).toEqual(["15-99"]);
    expect(r.candidates[0].confidence).toBe("high");
    expect(r.matches).toBeUndefined();
  });

  it("ZIP+4 is compared on its first 5 digits (12.6)", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130], "02129-1234");
    expect(r.status).toBe("confident");
  });

  it("the real shape of the data: Jamaica Plain `approximate` and found, so both places are listed", async () => {
    const ds = await world([CT, JP_APPROX, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130]);
    expect(r.status).toBe("multi_place");
    expect(r.candidates.map((c) => c.ed).sort()).toEqual(["15-1091", "15-99"]);
    expect(r.candidates.find((c) => c.ed === "15-99")?.confidence).toBe("medium");
    expect(r.candidates.find((c) => c.ed === "15-1091")?.confidence).toBe("low");
  });
});

describe("ZIP filter", () => {
  const ms = [gm("02129", IN_CT), gm("02130", IN_JP), gm("02130", IN_JP, { matched: "26 GREEN ST, BOSTON, MA, 02130 B" })];

  it("keeps every match with the ZIP, drops the rest", () => {
    const r = zipFilter(ms, "02130");
    expect(r.zipMissed).toBe(false);
    expect(r.matches.map((x) => x.zip)).toEqual(["02130", "02130"]);
  });

  it("no ZIP in the request: everything kept, zipMissed false", () => {
    const r = zipFilter(ms, null);
    expect(r.zipMissed).toBe(false);
    expect(r.matches).toHaveLength(3);
  });

  it("a ZIP that no match has: all kept, zipMissed true (12.8)", () => {
    const r = zipFilter(ms, "02131");
    expect(r.zipMissed).toBe(true);
    expect(r.matches).toHaveLength(3);
  });
});

describe("ZIP that matches no result (12.8)", () => {
  it("returns multi_place with the unfiltered matches and a ZIP message", async () => {
    const ds = await world([CT, JP_APPROX, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130], "02131");
    expect(r.status).toBe("multi_place");
    expect(r.matches?.map((x) => x.zip)).toEqual(["02129", "02130"]);
    expect(r.match_total).toBe(2);
    expect(r.candidates.length).toBeGreaterThanOrEqual(2);
    expect(r.message).toMatch(/ZIP/);
  });

  it("applies even when a single match remains and its ED set is unambiguous", async () => {
    const ds = await world([CT, FAR]);
    const r = run(ds, [GREEN_02129], "02130");
    expect(r.status).toBe("multi_place");
    expect(r.matches).toHaveLength(1);
    expect(r.message).toMatch(/ZIP/);
  });
});

describe("equal ED sets (12.7)", () => {
  it("two matches in the same district are unambiguous and resolve with the one inside the Outline", async () => {
    const ds = await world([CT, FAR]);
    const outside: LatLon = { lon: -71.064 + SIZE / 2, lat: 42.376 - m(10) }; // 10 m south of the Outline
    const far = gm("02129", outside, { matched: "26 GREEN ST, BOSTON, MA, 02129 (south)" });
    const inside = gm("02129", IN_CT, { matched: "26 GREEN ST, BOSTON, MA, 02129 (inside)" });
    const infos = [far, inside].map((x) => analyseMatch(ds.cities.boston, x));
    expect(allSameEdSet(infos)).toBe(true);
    expect(chooseResolved(infos).match).toBe(inside);
    const r = run(ds, [far, inside]);
    expect(r.status).toBe("confident");
    expect(r.candidates.map((c) => c.ed)).toEqual(["15-99"]);
    expect(r.matches).toBeUndefined();
  });

  it("a distance tie goes to the 12.3 order: ascending ZIP, then matched address", async () => {
    const ds = await world([CT, FAR]);
    const a = gm("02129", IN_CT, { matched: "B" });
    const b = gm("02129", IN_CT, { matched: "A" });
    const c = gm("02128", IN_CT, { matched: "Z" });
    const infos = [a, b, c].map((x) => analyseMatch(ds.cities.boston, x));
    expect(chooseResolved(infos).match).toBe(c);
    expect(chooseResolved(infos.slice(0, 2)).match).toBe(b);
  });

  it("a side-point choice is allowed when the matches are unambiguous (15.1)", async () => {
    // A and B share the edge at lat + SIZE (the boundary street). Two matches on it, same ED set.
    const A: Spec = { ed: "15-1", lon: -71.07, lat: 42.35 };
    const B: Spec = { ed: "15-2", lon: -71.07, lat: 42.35 + SIZE };
    const ds = await world([A, B, FAR]);
    const onEdge = (lon: number): LatLon => ({ lon, lat: 42.35 + SIZE });
    const inA: LatLon = { lon: -71.069, lat: 42.35 + SIZE - m(30) };
    const m1 = gm("02118", onEdge(-71.0695), { side_point: inA, tiger_side: "R", tiger_line_id: "1" });
    const m2 = gm("02119", onEdge(-71.0685), { side_point: inA, tiger_side: "R", tiger_line_id: "2" });
    const r = run(ds, [m1, m2]);
    expect(r.status).toBe("confident");
    expect(r.candidates.map((c) => c.ed)).toEqual(["15-1"]);
    expect(r.tie_break).toBe("side_point");
  });

  it("the same side-point choice is withheld when the second match is in another place (bos32)", async () => {
    const A: Spec = { ed: "15-1", lon: -71.07, lat: 42.35 };
    const B: Spec = { ed: "15-2", lon: -71.07, lat: 42.35 + SIZE };
    const ds = await world([A, B, JP_APPROX, FAR]);
    const inA: LatLon = { lon: -71.069, lat: 42.35 + SIZE - m(30) };
    const m1 = gm("02118", { lon: -71.0695, lat: 42.35 + SIZE }, { side_point: inA, tiger_side: "R", tiger_line_id: "1" });
    const r = run(ds, [m1, GREEN_02130]);
    expect(r.status).toBe("multi_place");
    expect(r.candidates.every((c) => c.confidence !== "high")).toBe(true);
    expect(r.side_point).toBeNull();
  });

  it("two matches that both have an empty ED set are equal and give not_placed, never a district", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const r = run(ds, [GREEN_02130, gm("02130", { lon: IN_JP.lon, lat: IN_JP.lat + m(500) }, { matched: "other" })]);
    expect(r.status).toBe("not_placed");
    expect(r.candidates).toEqual([]);
  });
});

describe("match list (12.2 to 12.4)", () => {
  const specs: Spec[] = Array.from({ length: 12 }, (_, i) => ({
    ed: `15-${100 + i}`,
    lon: -71.2 + i * 0.01,
    lat: 42.3,
  }));
  const matches: GeocodeMatch[] = specs.map((s, i) =>
    gm(`021${String(40 - i).padStart(2, "0")}`, { lon: s.lon + SIZE / 2, lat: s.lat + SIZE / 2 }),
  );

  it("more than 10 matches: the first 10 in (zip, matched, lat) order and match_total is all of them", async () => {
    const ds = await world(specs);
    const r = run(ds, matches);
    expect(r.status).toBe("multi_place");
    expect(r.matches).toHaveLength(10);
    expect(r.match_total).toBe(12);
    const zips = r.matches!.map((x) => x.zip);
    expect(zips).toEqual([...zips].sort());
    expect(zips[0]).toBe("02129"); // the smallest of the 12 ZIPs 02129..02140
    expect(new Set(r.matches!.map((x) => x.id)).size).toBe(10);
  });

  it("2 to 4 Candidates, candidate_total is the union size, none above medium", async () => {
    const ds = await world(specs);
    const r = run(ds, matches);
    // Zero-choice lookup: at most 2 Candidates per Place, 3 Places, 6 Candidates in scan order.
    expect(r.candidates.length).toBeGreaterThanOrEqual(2);
    expect(r.candidates.length).toBeLessThanOrEqual(6);
    expect(r.places!.length).toBeLessThanOrEqual(3);
    expect(r.places!.flatMap((p) => p.eds)).toEqual(r.candidates.map((c) => c.ed));
    expect(r.candidate_total).toBe(12);
    expect(r.candidates.every((c) => c.confidence === "medium" || c.confidence === "low")).toBe(true);
  });

  it("ids are stable across calls and shaped m_ plus 10 hex digits", async () => {
    const ds = await world(specs);
    const a = run(ds, matches).matches!.map((x) => x.id);
    const b = run(ds, [...matches].reverse()).matches!.map((x) => x.id);
    expect(a).toEqual(b);
    expect(a.every((id) => /^m_[0-9a-f]{10}$/.test(id))).toBe(true);
    expect(matchId(matches[0])).toBe(matchId({ ...matches[0] }));
  });

  it("a collision appends -2, -3 so ids stay unique", () => {
    const p = { lat: 42.3, lon: -71.1 };
    const twins = [gm("02130", p), gm("02130", p), gm("02130", p)];
    const ids = buildMatchList(twins).matches.map((x) => x.id);
    expect(ids[1]).toBe(`${ids[0]}-2`);
    expect(ids[2]).toBe(`${ids[0]}-3`);
  });

  it("coordinates are rounded to 6 decimal places", () => {
    const list = buildMatchList([gm("02130", { lat: 42.31295895614, lon: -71.11291401503 })]);
    expect(list.matches[0]).toMatchObject({ lat: 42.312959, lon: -71.112914, zip: "02130" });
  });
});

describe("candidates across matches (12.5)", () => {
  it("each place keeps its best Candidate even when another place has more exact districts (bos25)", async () => {
    // Place X: four exact Outlines on top of each other, so a plain cut of the union keeps only X.
    // Place Y: one approximate Outline.
    const x = (ed: string): Spec => ({ ed, lon: -71.06, lat: 42.35 });
    const ds = await world([x("15-10"), x("15-11"), x("15-12"), x("15-13"), JP_APPROX, FAR]);
    const atX = gm("02135", { lon: -71.059, lat: 42.351 });
    const r = run(ds, [atX, GREEN_02130]);
    expect(r.status).toBe("multi_place");
    expect(r.candidates.map((c) => c.ed)).toContain("15-1091");
    const infos = [atX, GREEN_02130].map((q) => analyseMatch(ds.cities.boston, q));
    const union = unionFound(infos);
    expect(selectCandidates(infos, union).map((f) => f.outline.ed)).toContain("15-1091");
  });

  it("a union of one is padded with the nearest other Outline as nearby/low (15.6)", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const r = run(ds, [GREEN_02129, GREEN_02130]);
    expect(r.candidates).toHaveLength(2);
    expect(r.candidate_total).toBe(2);
    const pad = r.candidates.find((c) => c.ed !== "15-99")!;
    expect(pad.basis).toBe("nearby");
    expect(pad.confidence).toBe("low");
  });

  it("a union of zero stays empty: nothing is invented", async () => {
    const ds = await world([CT, JP_UNRESOLVED, FAR]);
    const nowhere = gm("02131", { lon: -71.12, lat: 42.31 }); // inside the city box, 400 m from every Outline
    const r = run(ds, [GREEN_02130, nowhere], "02199");
    expect(r.status).toBe("multi_place");
    expect(r.candidates).toEqual([]);
    expect(r.candidate_total).toBe(0);
  });
});
