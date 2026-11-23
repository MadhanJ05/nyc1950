import { describe, expect, it } from "vitest";
import { CoverageTableError, parseCoverageTable, type CoverageTable } from "../../src/lib/resolver/coverage";
import { DatasetError, loadDataset, type Dataset } from "../../src/lib/resolver/dataset";
import type { FetchLike, GeocodeMatch } from "../../src/lib/resolver/geocoder";
import { cacheKey, type GeographiesEntry } from "../../src/lib/resolver/geocodeCache";
import { MemoryGeocodeCache } from "../../src/lib/resolver/cache/memory";
import { resolve, type ResolverDeps } from "../../src/lib/resolver/resolve";

// One 0.001 x 0.001 degree exact Manhattan outline and one Boston outline.
const LON = -73.99;
const LAT = 40.72;
const SIZE = 0.001;
const CENTER = { lat: LAT + SIZE / 2, lon: LON + SIZE / 2 };

function collection(city: string, ed: string, lon: number, lat: number): string {
  return JSON.stringify({
    type: "FeatureCollection",
    schema_version: 1,
    city,
    features: [
      {
        type: "Feature",
        properties: { ed, city, quality: "exact", reason: null, sides: [], house_number_ranges: [], notes: [] },
        geometry: {
          type: "Polygon",
          coordinates: [[[lon, lat], [lon + SIZE, lat], [lon + SIZE, lat + SIZE], [lon, lat + SIZE], [lon, lat]]],
        },
      },
    ],
  });
}

function dataset(): Promise<Dataset> {
  return loadDataset({
    dataRoot: "/virtual",
    readText: async (p) =>
      p.endsWith("manhattan.geojson") ? collection("manhattan", "31-10", LON, LAT) : collection("boston", "15-2", -71.1, 42.3),
  });
}

const COVERAGE: CoverageTable = parseCoverageTable({
  cities: {
    manhattan: { state: "NY", aliases: ["New York", "NYC"], zips: [[10001, 10282]] },
    boston: { state: "MA", aliases: ["Boston"], zips: [[2108, 2137]] },
  },
});

const MATCH: GeocodeMatch = {
  matched: "74 E 7TH ST, NEW YORK, NY, 10003",
  zip: "10003",
  pre: "e",
  lat: CENTER.lat,
  lon: CENTER.lon,
  side_point: null,
  tiger_side: null,
  tiger_line_id: null,
  block_geoid: null,
};

function body(matches: GeocodeMatch[]): unknown {
  return {
    result: {
      addressMatches: matches.map((m) => ({
        matchedAddress: m.matched,
        coordinates: { x: m.lon, y: m.lat },
        addressComponents: { zip: m.zip, preDirection: m.pre.toUpperCase() },
      })),
    },
  };
}

interface Harness {
  deps: ResolverDeps;
  cache: MemoryGeocodeCache;
  calls: { fetch: number; dataset: number; coverage: number };
  urls: string[];
}

function harness(over: Partial<ResolverDeps> = {}, fetchBody: unknown = body([MATCH]), fetchOk = true): Harness {
  const calls = { fetch: 0, dataset: 0, coverage: 0 };
  const urls: string[] = [];
  const cache = new MemoryGeocodeCache();
  const fetchGeocode: FetchLike = async (url) => {
    calls.fetch++;
    urls.push(url);
    return { ok: fetchOk, status: fetchOk ? 200 : 503, json: async () => fetchBody };
  };
  const deps: ResolverDeps = {
    dataset: async () => {
      calls.dataset++;
      return dataset();
    },
    coverage: async () => {
      calls.coverage++;
      return COVERAGE;
    },
    cache,
    fetchGeocode,
    ...over,
  };
  return { deps, cache, calls, urls };
}

const REQ = { address: "74 E 7th St", city: "New York" };

function entry(matches: GeocodeMatch[]): GeographiesEntry {
  return { kind: "geographies", v: 1, request: { street: "74 E 7th St", city: "New York", state: "NY", zip: null }, matches };
}

describe("resolve: no network calls", () => {
  it("a cache hit makes 0 fetch calls and decides from the cached matches", async () => {
    const h = harness();
    await h.cache.put(cacheKey({ street: "74 E 7th St", city: "New York", state: "NY", zip: null }), entry([MATCH]));
    const r = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(0);
    expect(r.status).toBe("confident");
    expect(r.city).toBe("manhattan");
    expect(r.candidates.map((c) => c.ed)).toEqual(["31-10"]);
  });

  it("a cached zero-match entry gives not_placed with 0 fetch calls", async () => {
    const h = harness();
    await h.cache.put(cacheKey({ street: "74 E 7th St", city: "New York", state: "NY", zip: null }), entry([]));
    const r = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(0);
    expect(r.status).toBe("not_placed");
  });

  it.each([
    ["a non-object body", "nope", ["address", "city", "zip"]],
    ["a missing house number", { address: "E 7th St", city: "New York" }, ["address"]],
    ["neither city nor zip", { address: "74 E 7th St" }, ["city", "zip"]],
  ])("invalid_request (%s) makes 0 fetch calls and loads nothing", async (_n, input, fields) => {
    const h = harness();
    const r = await resolve(input, h.deps);
    expect(r.status).toBe("invalid_request");
    expect(r.invalid_fields).toEqual(fields);
    expect(r.candidates).toEqual([]);
    expect(h.calls).toEqual({ fetch: 0, dataset: 0, coverage: 0 });
  });

  it("not_covered makes 0 fetch calls and does not load the dataset", async () => {
    const h = harness();
    const r = await resolve({ address: "100 N State St", city: "Chicago" }, h.deps);
    expect(r.status).toBe("not_covered");
    expect(r.candidates).toEqual([]);
    expect(h.calls.fetch).toBe(0);
    expect(h.calls.dataset).toBe(0);
    expect(h.calls.coverage).toBe(1);
  });
});

describe("resolve: cache miss", () => {
  it("fetches once through deps.fetchGeocode and decides from the response", async () => {
    const h = harness();
    const r = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(1);
    const url = new URL(h.urls[0]);
    expect(url.searchParams.get("address")).toBe("74 E 7th St, New York, NY");
    expect(r.status).toBe("confident");
    expect(r.address_exists_today).toBe(true);
  });

  it("drops a direction-flipped match from the fetched answer", async () => {
    const h = harness({}, body([{ ...MATCH, pre: "w" }]));
    const r = await resolve(REQ, h.deps);
    expect(r.status).toBe("not_placed");
  });

  it("two failed attempts return geocoder_unavailable without throwing", async () => {
    const h = harness({}, {}, false);
    const r = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(2);
    expect(r.status).toBe("geocoder_unavailable");
    expect(r.candidates).toEqual([]);
    expect(r.address_exists_today).toBeNull();
  });

  it("a cache read that throws is treated as a miss", async () => {
    const h = harness();
    h.deps.cache = {
      get: async () => {
        throw new Error("store down");
      },
      put: async () => {},
    };
    const r = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(1);
    expect(r.status).toBe("confident");
  });
});

describe("resolve: error propagation", () => {
  it("a DatasetError from the dataset dependency propagates", async () => {
    const h = harness({
      dataset: () => loadDataset({ dataRoot: "/virtual", readText: async () => "not json" }),
    });
    await expect(resolve(REQ, h.deps)).rejects.toBeInstanceOf(DatasetError);
    expect(h.calls.fetch).toBe(0);
  });

  it("a CoverageTableError propagates and never becomes not_covered", async () => {
    const h = harness({ coverage: async () => parseCoverageTable({}, "coverage.json") });
    await expect(resolve(REQ, h.deps)).rejects.toBeInstanceOf(CoverageTableError);
    expect(h.calls.fetch).toBe(0);
  });
});
