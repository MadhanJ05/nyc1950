import { describe, expect, it, vi } from "vitest";
import {
  blockAgreement,
  blockFor,
  blockRuleResult,
  createBlockRuleLoader,
  houseNumberValue,
  numberedStreet,
  parseBlockRule,
  streetKeyOf,
  type BlockRule,
} from "../../src/lib/resolver/blockRule";
import { MemoryGeocodeCache } from "../../src/lib/resolver/cache/memory";
import { parseCoverageTable } from "../../src/lib/resolver/coverage";
import { loadDataset, type Dataset } from "../../src/lib/resolver/dataset";
import { cacheKey } from "../../src/lib/resolver/geocodeCache";
import type { GeocodeMatch } from "../../src/lib/resolver/geocoder";
import { segmentToRingDistance } from "../../src/lib/resolver/geometry";
import { resolve, type ResolverDeps } from "../../src/lib/resolver/resolve";
import { MESSAGES, STREET_FALLBACK_REASONS } from "../../src/lib/resolver/shape";
import { districtsNamingStreet, ringCentroid, streetNameFallback } from "../../src/lib/resolver/streetFallback";
import { normalize } from "../../src/lib/resolver/streetKey";

// Synthetic Manhattan. Two blocks, both horizontal segments:
//   W 103rd St, house numbers 100-199 (man10 style): Columbus Ave (lon -73.9600) to Amsterdam Ave (lon -73.9700) at lat 40.8000
//   E 100th St,  house numbers 200-299 (man19 style): 3rd Ave (lon -73.9500) to 2nd Ave (lon -73.9400) at lat 40.7900
const RULE = {
  schema_version: 1,
  source: "synthetic",
  rules: [
    { side: "W", streets: [60, 109], blocks: [{ from: 100, to: 199, avenues: ["Columbus Ave", "Amsterdam Ave"] }] },
    { side: "E", streets: [96, 139], blocks: [{ from: 200, to: 299, avenues: ["3rd Ave", "2nd Ave"] }] },
  ],
  intersections: {
    "w 103rd st|columbus ave": [40.8, -73.96],
    "w 103rd st|amsterdam ave": [40.8, -73.97],
    "e 100th st|3rd ave": [40.79, -73.95],
    "e 100th st|2nd ave": [40.79, -73.94],
  },
};
const RULE_TEXT = JSON.stringify(RULE);

type Rect = [number, number, number, number]; // minLon, minLat, maxLon, maxLat
const ring = ([x0, y0, x1, y1]: Rect) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];

interface F {
  ed: string;
  quality: "exact" | "approximate" | "unresolved";
  sides: string[];
  ranges?: { street: string; low: number; high: number }[];
  rect?: Rect;
}

function collection(city: string, feats: F[]): string {
  return JSON.stringify({
    type: "FeatureCollection",
    schema_version: 1,
    city,
    features: feats.map((f) => ({
      type: "Feature",
      properties: {
        ed: f.ed,
        city,
        quality: f.quality,
        reason: f.quality === "exact" ? null : f.quality === "unresolved" ? "direction_flip" : "corner_near_miss",
        sides: f.sides,
        house_number_ranges: f.ranges ?? [],
        notes: [],
      },
      geometry: f.rect === undefined ? null : { type: "Polygon", coordinates: ring(f.rect) },
    })),
  });
}

// South of and north of the W 103rd segment (they share its edge), far away, and one on the E 100th block.
const SOUTH: Rect = [-73.9695, 40.799, -73.9605, 40.8];
const NORTH: Rect = [-73.9695, 40.8, -73.9605, 40.801];
const FAR: Rect = [-73.9, 40.75, -73.899, 40.751];
const E100: Rect = [-73.9495, 40.789, -73.9405, 40.79];

const W103 = (low: number, high: number) => [{ street: "W. 103rd", low, high }];

function makeDataset(manhattan: F[], boston?: F[]): Promise<Dataset> {
  return loadDataset({
    dataRoot: "/virtual",
    readText: async (p) =>
      p.endsWith("manhattan.geojson")
        ? collection("manhattan", manhattan)
        : collection("boston", boston ?? [{ ed: "15-2", quality: "exact", sides: [], rect: [-71.1, 42.3, -71.099, 42.301] }]),
  });
}

const COVERAGE = parseCoverageTable({
  cities: {
    manhattan: { state: "NY", aliases: ["New York", "NYC"], zips: [[10001, 10282]] },
    boston: { state: "MA", aliases: ["Boston"], zips: [[2108, 2137]] },
  },
});

function match(matched: string, pre: string): GeocodeMatch {
  return { matched, zip: "10025", pre, lat: 40.79, lon: -73.95, side_point: null, tiger_side: null, tiger_line_id: null, block_geoid: null };
}

async function lookup(
  manhattan: F[],
  address: string,
  opts: { blockRule?: ResolverDeps["blockRule"]; matches?: GeocodeMatch[]; city?: string; boston?: F[] } = {},
) {
  const cache = new MemoryGeocodeCache();
  const city = opts.city ?? "New York";
  const state = city === "Boston" ? "MA" : "NY";
  await cache.put(cacheKey({ street: address, city, state, zip: null }), {
    kind: "geographies",
    v: 1,
    request: { street: address, city, state, zip: null },
    matches: opts.matches ?? [],
  });
  const deps: ResolverDeps = {
    dataset: () => makeDataset(manhattan, opts.boston),
    coverage: async () => COVERAGE,
    blockRule: opts.blockRule ?? (async () => parseBlockRule(RULE_TEXT)),
    cache,
    fetchGeocode: async () => {
      throw new Error("no network");
    },
  };
  return resolve({ address, city }, deps);
}

const VANISHED_TEXT = "This address no longer exists. The 1950 district is inferred from its block position.";

describe("vanished addresses: man10-style, an unresolved district placed by its NARA range", () => {
  const feats: F[] = [
    { ed: "31-1096", quality: "exact", sides: ["W. 104th", "W. 103rd", "Amsterdam Ave"], rect: NORTH },
    { ed: "31-1100", quality: "approximate", sides: ["W. 103rd", "Columbus Ave", "W. 102nd"], rect: SOUTH },
    { ed: "31-1102", quality: "unresolved", sides: ["W. 103rd", "W. 102nd"], ranges: [...W103(114, 138), { street: "W. 102nd", low: 153, high: 177 }] },
    { ed: "31-1103", quality: "exact", sides: ["W. 90th", "W. 89th"], rect: FAR },
    // Unresolved districts that must not be selected:
    { ed: "31-1110", quality: "unresolved", sides: ["W. 103rd"], ranges: W103(140, 160) }, // range excludes 118
    { ed: "31-1111", quality: "unresolved", sides: ["W. 103rd", "W. 102nd"] }, // no range
    { ed: "31-1112", quality: "unresolved", sides: ["W. 102nd"], ranges: W103(100, 130) }, // admits, but does not name the street
    { ed: "31-1113", quality: "unresolved", sides: ["W. 102nd", "W. 101st"], ranges: [{ street: "W. 102nd", low: 100, high: 130 }] }, // other street
  ];

  it("118 W 103rd St: the range-admitting unresolved district comes first, then the touching outlines", async () => {
    // The Census answer is the E side (a direction flip), so zero matches remain.
    const r = await lookup(feats, "118 W 103rd St", { matches: [match("118 E 103RD ST, NEW YORK, NY, 10029", "e")] });
    expect(r.status).toBe("candidates");
    expect(r.city).toBe("manhattan");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1102", "31-1096", "31-1100"]);
    expect(r.candidate_total).toBe(3);
    expect(r.candidates.map((c) => c.basis)).toEqual(["block_rule", "block_rule", "block_rule"]);
    expect(r.candidates.map((c) => c.confidence)).toEqual(["medium", "medium", "medium"]);
    expect(r.candidates.every((c) => c.notes.length === 0)).toBe(true);
    const u = r.candidates[0];
    expect(u).toMatchObject({ quality: "unresolved", reason: "direction_flip", geometry: null, distance_m: null });
    expect(u.sides).toEqual(["W. 103rd", "W. 102nd"]);
    expect(r.candidates[1]).toMatchObject({ quality: "exact", distance_m: 0 });
    expect(r.address_exists_today).toBe(false);
    expect(r.tie_break).toBe("none");
    expect(r.side_point).toBeNull();
    expect(r.map_position).toEqual({ kind: "segment", a: [40.8, -73.96], b: [40.8, -73.97] });
    expect(r.message.startsWith(VANISHED_TEXT)).toBe(true);
  });

  it("is never confident on the strength of an unresolved district alone", async () => {
    const only: F[] = [feats[2], feats[3]];
    const r = await lookup(only, "118 W 103rd St");
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1102"]);
    expect(r.candidates[0].confidence).toBe("medium");
    expect(r.candidate_total).toBe(1);
  });

  it("does not select an unresolved district whose range excludes the number, has no range, or names another street", async () => {
    const r = await lookup(feats, "118 W 103rd St");
    const eds = r.candidates.map((c) => c.ed);
    for (const ed of ["31-1110", "31-1111", "31-1112", "31-1113", "31-1103"]) expect(eds).not.toContain(ed);
  });

  it("a house number outside the unresolved range does not select it", async () => {
    const r = await lookup(feats, "150 W 103rd St");
    expect(r.candidates.map((c) => c.ed)).not.toContain("31-1102");
    expect(r.candidates.map((c) => c.ed)).toContain("31-1110"); // its 140-160 range admits 150
    expect(r.candidates[0].ed).toBe("31-1110");
  });

  it("a single exact outline plus a range-admitting unresolved district is not confident", async () => {
    const r = await lookup([feats[0], feats[2]], "118 W 103rd St");
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1102", "31-1096"]);
    expect(r.candidates.map((c) => c.confidence)).toEqual(["medium", "medium"]);
  });
});

describe("vanished addresses: man19-style, E 100th St", () => {
  const e100 = (over: Partial<F> = {}): F => ({
    ed: "31-1429",
    quality: "exact",
    sides: ["E. 101st", "2nd Ave", "E. 100th", "3rd Ave"],
    rect: E100,
    ...over,
  });
  const far: F = { ed: "31-1", quality: "exact", sides: ["E. 54th", "Park Ave"], rect: FAR };

  it("233 E 100th St: one exact outline on the block segment and no conflict is confident", async () => {
    const r = await lookup([e100(), far], "233 E 100th St", { matches: [match("233 W 100TH ST, NEW YORK, NY, 10025", "w")] });
    expect(r.status).toBe("confident");
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ ed: "31-1429", quality: "exact", basis: "block_rule", confidence: "high", distance_m: 0, notes: [] });
    expect(r.candidates[0].geometry).not.toBeNull();
    expect(r.candidate_total).toBe(1);
    expect(r.address_exists_today).toBe(false);
    expect(r.map_position).toEqual({ kind: "segment", a: [40.79, -73.95], b: [40.79, -73.94] });
    expect(r.message.startsWith(VANISHED_TEXT)).toBe(true);
  });

  it("a range that excludes the number gives candidates with range_conflict and Confidence low", async () => {
    const r = await lookup([e100({ ranges: [{ street: "E. 100th", low: 300, high: 340 }] }), far], "233 E 100th St");
    expect(r.status).toBe("candidates");
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ ed: "31-1429", confidence: "low", notes: ["range_conflict"] });
    expect(r.address_exists_today).toBe(false);
  });

  it("a range that admits the number stays confident", async () => {
    const r = await lookup([e100({ ranges: [{ street: "E. 100th", low: 200, high: 260 }] }), far], "233 E 100th St");
    expect(r.status).toBe("confident");
  });

  it("a single approximate outline is candidates, not confident", async () => {
    const r = await lookup([e100({ quality: "approximate" }), far], "233 E 100th St");
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => [c.ed, c.confidence])).toEqual([["31-1429", "medium"]]);
  });

  it("two exact outlines on the segment are candidates", async () => {
    const south: F = { ed: "31-1428", quality: "exact", sides: ["E. 100th", "E. 99th"], rect: [-73.9495, 40.78, -73.9405, 40.79] };
    const r = await lookup([e100(), south], "233 E 100th St");
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-1428", "31-1429"]);
  });
});

describe("vanished addresses: ordering and the 4-Candidate cut (16.4, 16.6)", () => {
  const touching = (ed: string, ranges?: F["ranges"]): F => ({ ed, quality: "exact", sides: ["W. 103rd"], ranges, rect: SOUTH });

  it("orders range admits, no range, range excludes, with ED order inside each group", async () => {
    const r = await lookup(
      [
        touching("31-1", W103(200, 220)), // excludes
        touching("31-2"), // none
        touching("31-3", W103(100, 130)), // admits
        touching("31-4", W103(110, 120)), // admits
        touching("31-5"), // none
      ],
      "118 W 103rd St",
    );
    expect(r.status).toBe("candidates");
    // 5 selected, first 4 returned in 16.4 order; the excluded one is cut.
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-3", "31-4", "31-2", "31-5"]);
    expect(r.candidate_total).toBe(5);
    expect(r.candidates.map((c) => c.confidence)).toEqual(["medium", "medium", "medium", "medium"]);
  });

  it("puts a range_conflict Candidate last with Confidence low", async () => {
    const r = await lookup([touching("31-1", W103(200, 220)), touching("31-2")], "118 W 103rd St");
    expect(r.candidates.map((c) => [c.ed, c.confidence, c.notes])).toEqual([
      ["31-2", "medium", []],
      ["31-1", "low", ["range_conflict"]],
    ]);
  });

  it("another street's range is not a range on this street", async () => {
    const r = await lookup([touching("31-1", [{ street: "W. 102nd", low: 200, high: 220 }])], "118 W 103rd St");
    expect(r.status).toBe("confident"); // no range on W 103rd, so no conflict
  });
});

describe("vanished addresses: falling through (16.8)", () => {
  // Its Sides do not name W 103rd (or any street asked for below), so the street-name fallback finds nothing and
  // the answer is the plain not_placed of 17.2. The fallback's own cases are in the next describe.
  const exact: F = { ed: "31-1", quality: "exact", sides: ["W. 102nd", "Columbus Ave"], rect: SOUTH };

  /** not_placed from the fallback (17.2); the 16.7 text is kept for a Vanished_Address (16.8) and only then. */
  function expectFallThrough(r: Awaited<ReturnType<typeof lookup>>, vanished = true) {
    expect(r.status).toBe("not_placed");
    expect(r.candidates).toEqual([]);
    expect(r.address_exists_today).toBe(false);
    expect(r.map_position).toBeNull();
    expect(r.message).toBe(`${vanished ? `${VANISHED_TEXT} ` : ""}${MESSAGES.not_placed} ${STREET_FALLBACK_REASONS.none}`);
  }

  it("a missing Block_Rule file", async () => {
    const loader = createBlockRuleLoader({
      dataRoot: "/virtual",
      readText: async () => {
        throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      },
    });
    expect(await loader()).toBeNull();
    expectFallThrough(await lookup([exact], "118 W 103rd St", { blockRule: loader }));
  });

  it("no blockRule dependency at all", async () => {
    const cache = new MemoryGeocodeCache();
    await cache.put(cacheKey({ street: "118 W 103rd St", city: "New York", state: "NY", zip: null }), {
      kind: "geographies", v: 1, request: { street: "118 W 103rd St", city: "New York", state: "NY", zip: null }, matches: [],
    });
    const r = await resolve({ address: "118 W 103rd St", city: "New York" }, {
      dataset: () => makeDataset([exact]), coverage: async () => COVERAGE, cache, fetchGeocode: async () => { throw new Error("no network"); },
    });
    expectFallThrough(r);
  });

  it("a rejecting Block_Rule loader counts as a missing file", async () => {
    expectFallThrough(await lookup([exact], "118 W 103rd St", { blockRule: async () => { throw new Error("boom"); } }));
  });

  it.each([
    ["not JSON", "{nope"],
    ["wrong schema version", JSON.stringify({ ...RULE, schema_version: 2 })],
    ["rules not a list", JSON.stringify({ ...RULE, rules: {} })],
    ["a bad block", JSON.stringify({ ...RULE, rules: [{ side: "W", streets: [60, 109], blocks: [{ from: 100, to: "x", avenues: ["a", "b"] }] }] })],
    ["a bad intersection", JSON.stringify({ ...RULE, intersections: { "w 103rd st|columbus ave": [1] } })],
  ])("an unparseable file (%s)", async (_n, text) => {
    expect(parseBlockRule(text)).toBeNull();
    const loader = createBlockRuleLoader({ dataRoot: "/virtual", readText: async () => text });
    expect(await loader()).toBeNull();
    expectFallThrough(await lookup([exact], "118 W 103rd St", { blockRule: loader }));
  });

  it("no rule covers the street or the house number", async () => {
    expectFallThrough(await lookup([exact], "5000 W 103rd St")); // number beyond every block
    expectFallThrough(await lookup([exact], "118 W 150th St")); // street beyond every rule
    expectFallThrough(await lookup([exact], "20 W 103rd St")); // number below the block range
  });

  it("the block's intersection is missing", async () => {
    const rule = JSON.stringify({ ...RULE, intersections: { "w 103rd st|columbus ave": [40.8, -73.96] } });
    expectFallThrough(await lookup([exact], "118 W 103rd St", { blockRule: async () => parseBlockRule(rule) }));
  });

  it("no outline meets the segment and no unresolved district is placed by a range", async () => {
    expectFallThrough(await lookup([{ ed: "31-9", quality: "exact", sides: [], rect: FAR }], "118 W 103rd St"));
  });

  it("streets that are not numbered E/W streets do not use the block rule", async () => {
    for (const a of ["118 W 103rd Pl", "118 Broadway", "118 103rd St", "118 W 103 St", "118 5th Ave"]) {
      expectFallThrough(await lookup([exact], a), false); // not a Vanished_Address: no 16.7 text
    }
  });

  it("Boston never uses the block rule", async () => {
    const r = await lookup([exact], "118 W 103rd St", { city: "Boston" });
    expect(r.status).not.toBe("confident");
    expect(r.candidates.every((c) => c.basis !== "block_rule")).toBe(true);
  });

  it("an address that geocodes today does not use the block rule", async () => {
    const r = await lookup([exact], "118 W 103rd St", { matches: [{ ...match("118 W 103RD ST, NEW YORK, NY, 10025", "w"), lat: 40.7995, lon: -73.965 }] });
    expect(r.candidates.every((c) => c.basis !== "block_rule")).toBe(true);
    expect(r.address_exists_today).toBe(true);
    expect(r.map_position?.kind).toBe("point");
  });
});

describe("Block_Rule loader and lookups", () => {
  it("reads the file flat or from a ref/ subfolder, once on success", async () => {
    const read = vi.fn(async (p: string) => {
      if (p.endsWith("/ref/manhattan_block_rule.json")) return RULE_TEXT;
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    const load = createBlockRuleLoader({ dataRoot: "/data", readText: read });
    const a = await load();
    const b = await load();
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(read.mock.calls.map((c) => c[0])).toEqual(["/data/manhattan_block_rule.json", "/data/ref/manhattan_block_rule.json"]);
  });

  it("retries after a failed load", async () => {
    let present = false;
    const load = createBlockRuleLoader({ dataRoot: "/d", readText: async () => { if (!present) throw new Error("x"); return RULE_TEXT; } });
    expect(await load()).toBeNull();
    present = true;
    expect(await load()).not.toBeNull();
  });

  const br = parseBlockRule(RULE_TEXT) as BlockRule;

  it("numberedStreet accepts E/W numbered streets of type st or none only", () => {
    expect(numberedStreet("W 103rd St")).toEqual({ dir: "w", number: 103 });
    expect(numberedStreet("West 1st Street")).toEqual({ dir: "w", number: 1 });
    expect(numberedStreet("E. 22nd")).toEqual({ dir: "e", number: 22 });
    for (const s of ["103rd St", "N 103rd St", "W 103rd Pl", "W Broadway", "W 103 St", "5th Ave", ""]) expect(numberedStreet(s)).toBeNull();
  });

  it("houseNumberValue reads the digits", () => {
    expect(houseNumberValue("118")).toBe(118);
    expect(houseNumberValue("118A")).toBe(118);
    expect(houseNumberValue("A")).toBeNull();
  });

  it("streetKeyOf spells ordinals like the intersection keys", () => {
    expect(streetKeyOf({ dir: "w", number: 103 })).toBe("w 103rd st");
    expect(streetKeyOf({ dir: "e", number: 11 })).toBe("e 11th st");
    expect(streetKeyOf({ dir: "e", number: 22 })).toBe("e 22nd st");
    expect(streetKeyOf({ dir: "w", number: 121 })).toBe("w 121st st");
  });

  it("blockFor returns the avenues and both end points, or null", () => {
    const b = blockFor(br, { dir: "w", number: 103 }, 118);
    expect(b?.avenues).toEqual(["Columbus Ave", "Amsterdam Ave"]);
    expect(b?.a).toEqual([40.8, -73.96]);
    expect(b?.b).toEqual([40.8, -73.97]);
    expect(blockFor(br, { dir: "e", number: 103 }, 118)).toBeNull(); // wrong side
    expect(blockFor(br, { dir: "w", number: 103 }, 99)).toBeNull();
  });

  it("blockRuleResult is null without a rule file", async () => {
    const ds = await makeDataset([{ ed: "31-1", quality: "exact", sides: [], rect: SOUTH }]);
    expect(blockRuleResult(ds.cities.manhattan, null, "W 103rd St", "118")).toBeNull();
  });
});

describe("16.9 block-rule agreement for one address", () => {
  const br = parseBlockRule(RULE_TEXT) as BlockRule;
  it("agree when the point is on the block, disagree when it is not, excluded without a rule entry", () => {
    expect(blockAgreement(br, "W 103rd St", "118", { lat: 40.8002, lon: -73.965 })).toBe("agree");
    expect(blockAgreement(br, "W 103rd St", "118", { lat: 40.8002, lon: -73.98 })).toBe("disagree"); // beyond Amsterdam
    expect(blockAgreement(br, "W 103rd St", "118", { lat: 40.81, lon: -73.965 })).toBe("disagree"); // 1 km north
    expect(blockAgreement(br, "W 103rd St", "5000", { lat: 40.8, lon: -73.965 })).toBe("excluded");
    expect(blockAgreement(null, "W 103rd St", "118", { lat: 40.8, lon: -73.965 })).toBe("excluded");
    expect(blockAgreement(br, "Broadway", "118", { lat: 40.8, lon: -73.965 })).toBeNull(); // not a numbered street
  });
});

describe("segmentToRingDistance", () => {
  const sq = ring([0, 0, 0.001, 0.001])[0];
  const seg = (a: [number, number], b: [number, number]) => segmentToRingDistance({ lat: a[1], lon: a[0] }, { lat: b[1], lon: b[0] }, sq);
  it("is 0 when the segment crosses, touches, lies along an edge, or lies inside", () => {
    expect(seg([-0.001, 0.0005], [0.002, 0.0005])).toBe(0); // crosses
    expect(seg([0.001, 0.0005], [0.002, 0.0005])).toBe(0); // starts on the edge, touches
    expect(seg([0, 0], [0.001, 0])).toBe(0); // along the south edge
    expect(seg([0.0002, 0.0002], [0.0008, 0.0008])).toBe(0); // inside
  });
  it("is the gap in metres otherwise", () => {
    const d = seg([0.00101, 0], [0.00101, 0.001]); // about 1.1 m east of the east edge at this latitude
    expect(d).toBeGreaterThan(1);
    expect(d).toBeLessThan(1.2);
    expect(seg([0.01, 0.01], [0.02, 0.01])).toBeGreaterThan(1000);
  });
});

// ---------------------------------------------------------------------------------------------
// Street-name fallback (Requirement 17, design 3.9): one example per row of the table.

describe("street-name fallback (17): Boston, no Geocode_Match", () => {
  // West End style streets: the 1950 Side names carry no street type (`Blossom`, `Cambridge`).
  const B1: Rect = [-71.07, 42.36, -71.069, 42.361];
  const B2: Rect = [-71.068, 42.36, -71.067, 42.361]; // about 80 m east of B1
  const B4: Rect = [-71.0705, 42.3625, -71.0695, 42.3635]; // about 170 m north of B1
  const B_FAR: Rect = [-71.03, 42.33, -71.029, 42.331];
  const bos = (ed: string, quality: F["quality"], sides: string[], rect?: Rect): F => ({
    ed,
    quality,
    sides,
    rect: quality === "unresolved" ? undefined : rect,
  });
  const ask = (boston: F[], address = "10 Blossom St", matches: GeocodeMatch[] = []) =>
    lookup([], address, { city: "Boston", boston, matches });
  const reason = (r: keyof typeof STREET_FALLBACK_REASONS) => `${MESSAGES.not_placed} ${STREET_FALLBACK_REASONS[r]}`;

  /** What every fallback answer shares: never confident, nothing known about a point. */
  function expectFallbackEnvelope(r: Awaited<ReturnType<typeof lookup>>) {
    expect(r.status).not.toBe("confident");
    expect(r.city).toBe("boston");
    expect(r.address_exists_today).toBe(false);
    expect(r.map_position).toBeNull();
    expect(r.side_point).toBeNull();
    expect(r.tie_break).toBe("none");
    expect(r.candidates.every((c) => c.confidence === "low" && c.distance_m === null)).toBe(true);
  }

  it("0 districts: not_placed with the 17.2 message and no candidates", async () => {
    const r = await ask([bos("15-1", "exact", ["Cambridge", "Staniford"], B1), bos("15-2", "exact", ["Staniford"], B2)]);
    expectFallbackEnvelope(r);
    expect(r).toMatchObject({ status: "not_placed", candidates: [], candidate_total: 0 });
    expect(r.message).toBe(reason("none"));
  });

  it("1 exact district: the district plus the nearest other outline, both low, no distance", async () => {
    const r = await ask([
      bos("15-1", "exact", ["Blossom", "Cambridge"], B1),
      bos("15-4", "exact", ["Fruit"], B4),
      bos("15-2", "exact", ["Lowell"], B2),
      bos("15-9", "exact", ["Wall"], B_FAR),
    ]);
    expectFallbackEnvelope(r);
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => [c.ed, c.basis, c.confidence, c.distance_m])).toEqual([
      ["15-1", "street_name", "low", null],
      ["15-2", "nearby", "low", null], // measured from the centroid of 15-1: 15-2 is nearer than 15-4
    ]);
    expect(r.candidate_total).toBe(2);
    expect(r.candidates[0]).toMatchObject({ quality: "exact", reason: null });
    expect(r.candidates[0].geometry).not.toBeNull();
    expect(r.message).toBe(MESSAGES.candidates);
  });

  it("1 exact district and no other outline in the city: the single Candidate, nothing invented", async () => {
    const r = await ask([bos("15-1", "exact", ["Blossom"], B1), bos("15-7", "unresolved", ["Fruit"])]);
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).toEqual(["15-1"]);
    expect(r.candidate_total).toBe(1);
  });

  it("1 unresolved district: the lowest other ED that names one of its other (crossing) Sides", async () => {
    const r = await ask([
      bos("15-2", "exact", ["Fruit"], B2), // lowest ED, but names no crossing street
      bos("15-3", "exact", ["Staniford", "Causeway"], B4), // names Staniford
      bos("15-5", "unresolved", ["Blossom", "Staniford"]),
      bos("15-6", "exact", ["Staniford"], B_FAR),
    ]);
    expectFallbackEnvelope(r);
    expect(r.candidates.map((c) => [c.ed, c.basis, c.quality])).toEqual([
      ["15-5", "street_name", "unresolved"],
      ["15-3", "nearby", "exact"],
    ]);
    expect(r.candidates[0]).toMatchObject({ geometry: null, distance_m: null });
    expect(r.candidate_total).toBe(2);
  });

  it("1 unresolved district whose crossing Sides name no other district: the lowest ED in the city", async () => {
    const r = await ask([
      bos("15-8", "exact", ["Fruit"], B2),
      bos("15-12", "exact", ["Wall"], B4),
      bos("15-5", "unresolved", ["Blossom", "Nowhere"]),
    ]);
    expect(r.candidates.map((c) => c.ed)).toEqual(["15-5", "15-8"]);
  });

  it("2 to 4 districts: every one in ascending ED order, all low, Basis street_name, unresolved included", async () => {
    const feats = [
      bos("15-10", "approximate", ["Blossom"], B2),
      bos("15-9", "unresolved", ["Blossom", "Lowell"]),
      bos("15-1", "exact", ["Cambridge", "Blossom"], B1),
      bos("15-2", "exact", ["Fruit"], B4), // does not name it
    ];
    const r = await ask(feats);
    expectFallbackEnvelope(r);
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => [c.ed, c.basis, c.confidence, c.distance_m])).toEqual([
      ["15-1", "street_name", "low", null],
      ["15-9", "street_name", "low", null],
      ["15-10", "street_name", "low", null], // numeric ED order: 9 before 10
    ]);
    expect(r.candidate_total).toBe(3);
    expect(r.message).toBe(MESSAGES.candidates);
    // exactly 2 and exactly 4 are on the same row
    expect((await ask(feats.slice(0, 2))).candidates.map((c) => c.ed)).toEqual(["15-9", "15-10"]);
    const four = [...feats.slice(0, 3), bos("15-11", "exact", ["Blossom"], B4)];
    const r4 = await ask(four);
    expect(r4.status).toBe("candidates");
    expect(r4.candidates.map((c) => c.ed)).toEqual(["15-1", "15-9", "15-10", "15-11"]);
    expect(r4.candidate_total).toBe(4);
  });

  it("more than 4 districts (unresolved ones count): street_position with 4 candidates, never not_placed", async () => {
    const r = await ask([
      bos("15-1", "exact", ["Blossom"], B1),
      bos("15-2", "exact", ["Blossom"], B2),
      bos("15-3", "unresolved", ["Blossom"]),
      bos("15-4", "unresolved", ["Blossom"]),
      bos("15-5", "approximate", ["Blossom"], B4),
    ]);
    expectFallbackEnvelope(r);
    expect(r).toMatchObject({ status: "street_position", candidate_total: 5 });
    expect(r.candidates).toHaveLength(4);
    expect(r.candidates.every((c) => c.basis === "street_name" && c.confidence === "low")).toBe(true);
    expect(r.message).toBe(MESSAGES.street_position);
  });

  it("direction and core must match, and so must the type when both sides give one", async () => {
    const feats = [
      bos("15-1", "exact", ["N Anderson", "Blossom Pl", "Cambridge St"], B1),
      bos("15-2", "exact", ["Anderson", "Lowell"], B2),
    ];
    expect((await ask(feats, "5 Anderson St")).candidates.map((c) => [c.ed, c.basis])).toEqual([["15-2", "street_name"], ["15-1", "nearby"]]); // not N Anderson
    expect((await ask(feats, "5 N Anderson St")).candidates.map((c) => [c.ed, c.basis])).toEqual([["15-1", "street_name"], ["15-2", "nearby"]]); // not plain Anderson
    expect((await ask(feats, "5 North Anderson Street")).candidates[0].ed).toBe("15-1");
    expect((await ask(feats, "5 Blossom St")).message).toBe(reason("none")); // Blossom Pl is a different street type
    expect((await ask(feats, "5 Blossom Pl")).candidates[0].ed).toBe("15-1");
    expect((await ask(feats, "5 Cambridge")).candidates[0].ed).toBe("15-1"); // typed Side, typeless request
    expect((await ask(feats, "5 Anderson")).candidates[0].ed).toBe("15-2");
  });

  it("is not used when the geocoder has a match (the address resolves from its point)", async () => {
    const feats = [bos("15-1", "exact", ["Blossom"], B1), bos("15-2", "exact", ["Lowell"], B2), bos("15-3", "exact", ["Blossom"], B4)];
    const m = { ...match("10 BLOSSOM ST, BOSTON, MA, 02114", ""), zip: "02114", lat: 42.3605, lon: -71.0695 };
    const r = await ask(feats, "10 Blossom St", [m]);
    expect(r.status).toBe("confident");
    expect(r.candidates.map((c) => [c.ed, c.basis])).toEqual([["15-1", "contains"]]);
    expect(r.address_exists_today).toBe(true);
    expect(r.candidates.every((c) => c.basis !== "street_name")).toBe(true);
  });

  it("is not used when the match is outside the city (not_covered, as before)", async () => {
    const feats = [bos("15-1", "exact", ["Blossom"], B1), bos("15-2", "exact", ["Lowell"], B2)];
    const r = await ask(feats, "10 Blossom St", [{ ...match("10 BLOSSOM ST, X, MA, 02114", ""), lat: 42.5, lon: -71.5 }]);
    expect(r.status).toBe("not_covered");
  });
});

describe("street-name fallback (17) after the block rule on Manhattan (16.8)", () => {
  const w103 = (ed: string, quality: F["quality"], rect?: Rect): F => ({ ed, quality, sides: ["W. 103rd", "Columbus Ave"], rect: quality === "unresolved" ? undefined : rect });
  const flip = [match("5000 E 103RD ST, NEW YORK, NY, 10029", "e")];

  it("a vanished address no block covers keeps the 16.7 text and lists the districts naming the street", async () => {
    const r = await lookup(
      [w103("31-7", "exact", SOUTH), w103("31-8", "unresolved"), { ed: "31-9", quality: "exact", sides: ["W. 90th"], rect: FAR }],
      "5000 W 103rd St", // no rule covers 5000
      { matches: flip },
    );
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => [c.ed, c.basis, c.confidence, c.distance_m])).toEqual([
      ["31-7", "street_name", "low", null],
      ["31-8", "street_name", "low", null],
    ]);
    expect(r.address_exists_today).toBe(false);
    expect(r.map_position).toBeNull();
    expect(r.message).toBe(`${VANISHED_TEXT} ${MESSAGES.candidates}`);
  });

  it("a single exact district is never confident through the fallback, and gets the nearest other", async () => {
    const r = await lookup([w103("31-7", "exact", SOUTH), { ed: "31-9", quality: "exact", sides: ["W. 90th"], rect: FAR }], "5000 W 103rd St");
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => [c.ed, c.basis, c.confidence])).toEqual([["31-7", "street_name", "low"], ["31-9", "nearby", "low"]]);
  });

  it("without a Block_Rule file the fallback answers, with the 16.7 text", async () => {
    const r = await lookup([w103("31-7", "exact", SOUTH), w103("31-8", "exact", NORTH)], "118 W 103rd St", { blockRule: async () => null });
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-7", "31-8"]);
    expect(r.message.startsWith(VANISHED_TEXT)).toBe(true);
    expect(r.address_exists_today).toBe(false);
  });

  it("more than 4 districts on a vanished street: street_position and the 16.7 text", async () => {
    const many = ["31-1", "31-2", "31-3", "31-4", "31-5"].map((ed) => w103(ed, "unresolved"));
    const r = await lookup(many, "5000 W 103rd St");
    expect(r).toMatchObject({ status: "street_position", address_exists_today: false });
    expect(r.candidates).toHaveLength(4);
    expect(r.message).toBe(`${VANISHED_TEXT} ${MESSAGES.street_position}`);
  });

  it("the block rule still wins when it finds a district", async () => {
    const r = await lookup([w103("31-7", "exact", SOUTH), w103("31-8", "exact", NORTH)], "118 W 103rd St");
    expect(r.candidates.every((c) => c.basis === "block_rule")).toBe(true);
    expect(r.map_position?.kind).toBe("segment");
  });

  it("a Manhattan street that is not a numbered E/W street has no 16.7 text but still uses the fallback", async () => {
    const r = await lookup(
      [{ ed: "31-5", quality: "exact", sides: ["Broadway", "W. 90th"], rect: SOUTH }, { ed: "31-6", quality: "exact", sides: ["Broadway"], rect: FAR }],
      "118 Broadway",
    );
    expect(r.candidates.map((c) => [c.ed, c.basis])).toEqual([["31-5", "street_name"], ["31-6", "street_name"]]);
    expect(r.message).toBe(MESSAGES.candidates);
  });
});

describe("streetFallback helpers", () => {
  it("districtsNamingStreet returns ED-ordered unique ids", async () => {
    const ds = await makeDataset([
      { ed: "31-10", quality: "unresolved", sides: ["W. 103rd", "W. 103rd St"] },
      { ed: "31-9", quality: "exact", sides: ["W. 103rd"], rect: SOUTH },
    ]);
    expect(districtsNamingStreet(ds.cities.manhattan, normalize("W 103rd St")!)).toEqual(["31-9", "31-10"]);
    expect(districtsNamingStreet(ds.cities.manhattan, normalize("E 103rd St")!)).toEqual([]);
    expect(streetNameFallback(ds.cities.manhattan, "").kind).toBe("none");
  });

  it("ringCentroid is the centre of a rectangle, and the vertex mean of a flat ring", () => {
    const c = ringCentroid(ring([-71.07, 42.36, -71.069, 42.362])[0]);
    expect(c.lon).toBeCloseTo(-71.0695, 8);
    expect(c.lat).toBeCloseTo(42.361, 8);
    const flat = ringCentroid([[0, 0], [2, 0], [4, 0], [0, 0]]);
    expect(flat).toEqual({ lat: 0, lon: 2 });
  });
});
