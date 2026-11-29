import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("resolve: ZIP coverage (10.6 to 10.8, 10.10, 11.1)", () => {
  it("a city/ZIP conflict is invalid_request naming city and zip, with 0 fetch calls", async () => {
    const h = harness();
    const r = await resolve({ address: "74 E 7th St", city: "Boston", zip: "10003" }, h.deps);
    expect(r.status).toBe("invalid_request");
    expect(r.invalid_fields).toEqual(["city", "zip"]);
    expect(r.candidates).toEqual([]);
    expect(h.calls.fetch).toBe(0);
  });

  it("coverage from the ZIP sends no city, and exactly one geocoder request", async () => {
    const h = harness();
    const r = await resolve({ address: "74 E 7th St", city: "Gotham", zip: "10003" }, h.deps);
    expect(h.calls.fetch).toBe(1);
    expect(new URL(h.urls[0]).searchParams.get("address")).toBe("74 E 7th St, NY 10003");
    expect(r.city).toBe("manhattan");
  });

  it("a ZIP with no city is covered by the ZIP", async () => {
    const h = harness();
    await resolve({ address: "74 E 7th St", zip: "10003" }, h.deps);
    expect(new URL(h.urls[0]).searchParams.get("address")).toBe("74 E 7th St, NY 10003");
  });

  it("a city alias with an unknown ZIP keeps the city and passes the ZIP through", async () => {
    const h = harness();
    await resolve({ address: "74 E 7th St", city: "New York", zip: "99999" }, h.deps);
    expect(new URL(h.urls[0]).searchParams.get("address")).toBe("74 E 7th St, New York, NY 99999");
  });

  it("neither city alias nor covered ZIP is not_covered with 0 fetch calls", async () => {
    const h = harness();
    const r = await resolve({ address: "100 N State St", city: "Chicago", zip: "60602" }, h.deps);
    expect(r.status).toBe("not_covered");
    expect(h.calls.fetch).toBe(0);
  });
});

describe("resolve: the Census place name of a city (10.19)", () => {
  // Deploy finding, 29 Nov 2026: the Census_Geocoder finds no match under "Manhattan, NY", and the Map_App always
  // searches with the city "Manhattan", so every live Manhattan search fell to the street-name fallback.
  const named = parseCoverageTable({
    cities: {
      manhattan: { state: "NY", aliases: ["Manhattan", "New York", "NYC"], geocoder_names: { Manhattan: "New York" }, zips: [[10001, 10282]] },
      boston: { state: "MA", aliases: ["Boston"], zips: [[2108, 2137]] },
    },
  });
  it("`Manhattan` reaches the geocoder as `New York`, and shares the `New York` cache entry", async () => {
    const h = harness({ coverage: async () => named });
    const r = await resolve({ address: "74 E 7th St", city: "Manhattan" }, h.deps);
    expect(r.city).toBe("manhattan");
    expect(new URL(h.urls[0]).searchParams.get("address")).toBe("74 E 7th St, New York, NY");
    await resolve({ address: "74 E 7th St", city: "New York" }, h.deps);
    await resolve({ address: "74 E 7th St", city: "manhattan, ny" }, h.deps);
    expect(h.calls.fetch).toBe(1);
  });
  it("`NYC` is sent as typed", async () => {
    const h = harness({ coverage: async () => named });
    await resolve({ address: "74 E 7th St", city: "NYC" }, h.deps);
    expect(new URL(h.urls[0]).searchParams.get("address")).toBe("74 E 7th St, NYC, NY");
  });
});

describe("resolve: Trailing_State in the city (10.15 to 10.18)", () => {
  it("`New York, NY` is covered, and the geocoder gets the state once, from the Coverage_Table", async () => {
    const h = harness();
    const r = await resolve({ address: "74 E 7th St", city: "New York, NY" }, h.deps);
    expect(r.status).not.toBe("not_covered");
    expect(r.city).toBe("manhattan");
    expect(h.calls.fetch).toBe(1);
    expect(new URL(h.urls[0]).searchParams.get("address")).toBe("74 E 7th St, New York, NY");
  });

  it("`New York, NY` and `New York` share one geocode cache entry", async () => {
    const h = harness();
    await resolve({ address: "74 E 7th St", city: "New York" }, h.deps);
    await resolve({ address: "74 E 7th St", city: "New York, NY" }, h.deps);
    expect(h.calls.fetch).toBe(1);
  });

  it("`New York, NY` with a Boston ZIP is invalid_request with 0 fetch calls", async () => {
    const h = harness();
    const r = await resolve({ address: "74 E 7th St", city: "New York, NY", zip: "02108" }, h.deps);
    expect(r.status).toBe("invalid_request");
    expect(r.invalid_fields).toEqual(["city", "zip"]);
    expect(h.calls.fetch).toBe(0);
  });

  it.each(["New York, CA", "Boston, NY", "Chicago, IL"])("%j is not_covered with 0 fetch calls", async (city) => {
    const h = harness();
    const r = await resolve({ address: "74 E 7th St", city }, h.deps);
    expect(r.status).toBe("not_covered");
    expect(h.calls.fetch).toBe(0);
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

describe("resolve: geocoder client path and cache (11.1, 11.4, 11.5, 11.6, 19.6)", () => {
  const KEY = cacheKey({ street: "74 E 7th St", city: "New York", state: "NY", zip: null });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("both attempts timing out: geocoder_unavailable, under 30 s, nothing cached", async () => {
    vi.useFakeTimers();
    const h = harness();
    const putCalls: string[] = [];
    const inner = h.cache;
    h.deps.cache = {
      get: (k) => inner.get(k),
      put: async (k, e) => {
        putCalls.push(k);
        await inner.put(k, e);
      },
    };
    // A fetch that never answers and fails with a TimeoutError after 10 s of (fake) time, like AbortSignal.timeout.
    let attempts = 0;
    h.deps.fetchGeocode = () => {
      attempts++;
      return new Promise((_, reject) => {
        setTimeout(() => reject(new DOMException("The operation timed out.", "TimeoutError")), 10_000);
      });
    };
    const start = Date.now();
    let finishedAt = -1;
    const pending = resolve(REQ, h.deps).then((x) => {
      finishedAt = Date.now();
      return x;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    const r = await pending;
    const elapsed = finishedAt - start;

    expect(attempts).toBe(2);
    expect(r.status).toBe("geocoder_unavailable");
    expect(r.status).not.toBe("not_placed");
    expect(r.candidates).toEqual([]);
    expect(r.candidate_total).toBe(0);
    expect(r.address_exists_today).toBeNull();
    expect(r.message).toBe("The address service could not be reached. Please try again.");
    expect(elapsed).toBeLessThan(30_000);
    expect(elapsed).toBe(20_000);
    expect(putCalls).toEqual([]);
    expect(h.cache.size).toBe(0);
  });

  it("HTTP failures and unparseable bodies are not cached either", async () => {
    const bad = harness({}, {}, false);
    expect((await resolve(REQ, bad.deps)).status).toBe("geocoder_unavailable");
    expect(bad.cache.size).toBe(0);

    const noMatchesField = harness({}, { result: {} });
    expect((await resolve(REQ, noMatchesField.deps)).status).toBe("geocoder_unavailable");
    expect(noMatchesField.calls.fetch).toBe(2);
    expect(noMatchesField.cache.size).toBe(0);
  });

  it("a first attempt failure followed by a good answer succeeds and is cached", async () => {
    const h = harness();
    let n = 0;
    h.deps.fetchGeocode = async () => {
      n++;
      if (n === 1) throw new Error("socket hang up");
      return { ok: true, status: 200, json: async () => body([MATCH]) };
    };
    const r = await resolve(REQ, h.deps);
    expect(n).toBe(2);
    expect(r.status).toBe("confident");
    expect(h.cache.size).toBe(1);
  });

  it("a zero-match response is cached as an empty geographies entry, and a repeat makes 0 calls", async () => {
    const h = harness({}, body([]));
    const first = await resolve(REQ, h.deps);
    expect(first.status).toBe("not_placed");
    expect(h.calls.fetch).toBe(1);

    const stored = await h.cache.get(KEY);
    expect(stored).not.toBeNull();
    expect(stored?.kind).toBe("geographies");
    expect(stored?.matches).toEqual([]);
    expect(stored?.request).toEqual({ street: "74 E 7th St", city: "New York", state: "NY", zip: null });

    const second = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(1);
    expect(second).toEqual(first);
  });

  it("a normal response is cached before returning, and a repeat lookup makes 0 calls", async () => {
    const h = harness();
    const first = await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(1);
    expect((await h.cache.get(KEY))?.matches.map((m) => m.matched)).toEqual([MATCH.matched]);

    // Same address typed differently: the key collapses case and whitespace.
    const second = await resolve({ address: "74  e 7th st", city: "new york" }, h.deps);
    expect(h.calls.fetch).toBe(1);
    expect(second.status).toBe(first.status);
    expect(second.candidates.map((c) => c.ed)).toEqual(first.candidates.map((c) => c.ed));
  });

  it("the cache stores the parsed matches before the flip filter, so a flipped answer is still cached", async () => {
    const h = harness({}, body([{ ...MATCH, pre: "w" }]));
    const r = await resolve(REQ, h.deps);
    expect(r.status).toBe("not_placed");
    expect((await h.cache.get(KEY))?.matches).toHaveLength(1);
    await resolve(REQ, h.deps);
    expect(h.calls.fetch).toBe(1);
  });

  it("a cache write that throws does not break the lookup", async () => {
    const h = harness();
    h.deps.cache = {
      get: async () => null,
      put: async () => {
        throw new Error("read-only");
      },
    };
    const r = await resolve(REQ, h.deps);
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
