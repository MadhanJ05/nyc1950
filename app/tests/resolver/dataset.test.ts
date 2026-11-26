import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createBlockRuleLoader } from "../../src/lib/resolver/blockRule";
import { MemoryGeocodeCache } from "../../src/lib/resolver/cache/memory";
import { loadCoverageTable } from "../../src/lib/resolver/coverage";
import { decide } from "../../src/lib/resolver/decide";
import { parseGeographies } from "../../src/lib/resolver/geocoder";
import { cacheKey } from "../../src/lib/resolver/geocodeCache";
import type { LatLon } from "../../src/lib/resolver/geometry";
import { resolve, type ResolverDeps } from "../../src/lib/resolver/resolve";
import { nearby, search } from "../../src/lib/resolver/search";
import {
  compareEd,
  createDatasetLoader,
  DatasetError,
  getDataset,
  loadDataset,
  streetKeyString,
  type ReadText,
} from "../../src/lib/resolver/dataset";
import { makeTmpDir } from "../ui/tmpDir";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");

const tempDir = makeTmpDir;

// A ~100 m square at (lon, lat); 0.001 deg lat is about 111 m.
function square(lon: number, lat: number, size = 0.001): number[][][] {
  return [[[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]]];
}

interface FeatureSpec {
  ed: string;
  quality?: "exact" | "approximate" | "unresolved";
  sides?: string[];
  at?: [number, number];
}

function feature(spec: FeatureSpec, city: string): object {
  const quality = spec.quality ?? "exact";
  return {
    type: "Feature",
    properties: {
      ed: spec.ed,
      city,
      quality,
      reason: quality === "exact" ? null : "too_few_corners",
      sides: spec.sides ?? [],
      house_number_ranges: [],
      notes: [],
    },
    geometry: quality === "unresolved" ? null : { type: "Polygon", coordinates: square(...(spec.at ?? [-73.99, 40.72])) },
  };
}

function collection(city: string, features: FeatureSpec[], over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "FeatureCollection",
    schema_version: 1,
    city,
    features: features.map((f) => feature(f, city)),
    ...over,
  });
}

const MANHATTAN: FeatureSpec[] = [
  { ed: "31-10", sides: ["E. 7th", "1st Ave"], at: [-73.99, 40.72] },
  { ed: "31-9", sides: ["1st Ave", "E. 6th"], at: [-73.98, 40.73], quality: "approximate" },
  { ed: "31-100", sides: ["Park Ave S", "S Park Ave", "!!!"], quality: "unresolved" },
];
const BOSTON: FeatureSpec[] = [{ ed: "15-2", sides: ["Green St"], at: [-71.1, 42.3] }];

function writeDataset(dir: string, files: { manhattan?: string; boston?: string }, sub = ""): string {
  const d = sub ? path.join(dir, sub) : dir;
  mkdirSync(d, { recursive: true });
  if (files.manhattan !== undefined) writeFileSync(path.join(d, "manhattan.geojson"), files.manhattan);
  if (files.boston !== undefined) writeFileSync(path.join(d, "boston.geojson"), files.boston);
  return dir;
}

function counting(): { read: ReadText; count: () => number } {
  let n = 0;
  return {
    read: async (p) => {
      n++;
      return readFile(p, "utf-8");
    },
    count: () => n,
  };
}

describe("loading", () => {
  it("loads each file once per loader, however often and however concurrently it is called", async () => {
    const root = writeDataset(tempDir("ds-once-"), {
      manhattan: collection("manhattan", MANHATTAN),
      boston: collection("boston", BOSTON),
    });
    const c = counting();
    const load = createDatasetLoader({ dataRoot: root, readText: c.read });
    const [a, b] = await Promise.all([load(), load()]);
    const third = await load();
    expect(a).toBe(b);
    expect(third).toBe(a);
    expect(c.count()).toBe(2);
  });

  it("two loaders are independent instances", async () => {
    const root = writeDataset(tempDir("ds-two-"), {
      manhattan: collection("manhattan", MANHATTAN),
      boston: collection("boston", BOSTON),
    });
    const c = counting();
    await createDatasetLoader({ dataRoot: root, readText: c.read })();
    await createDatasetLoader({ dataRoot: root, readText: c.read })();
    expect(c.count()).toBe(4);
  });

  it("finds the files in an outlines/ subfolder too", async () => {
    const root = writeDataset(
      tempDir("ds-sub-"),
      { manhattan: collection("manhattan", MANHATTAN), boston: collection("boston", BOSTON) },
      "outlines",
    );
    const ds = await loadDataset({ dataRoot: root });
    expect(ds.cities.boston.outlines.map((o) => o.ed)).toEqual(["15-2"]);
  });

  it("getDataset caches per data root", async () => {
    const root = writeDataset(tempDir("ds-get-"), {
      manhattan: collection("manhattan", MANHATTAN),
      boston: collection("boston", BOSTON),
    });
    const c = counting();
    const first = await getDataset({ dataRoot: root, readText: c.read });
    const second = await getDataset({ dataRoot: root, readText: c.read });
    expect(second).toBe(first);
    expect(c.count()).toBe(2);
  });
});

describe("rejection", () => {
  const good = { manhattan: collection("manhattan", MANHATTAN), boston: collection("boston", BOSTON) };

  async function failure(files: { manhattan?: string; boston?: string }): Promise<DatasetError> {
    const root = writeDataset(tempDir("ds-bad-"), files);
    const err = await loadDataset({ dataRoot: root }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DatasetError);
    return err as DatasetError;
  }

  it("rejects an unsupported schema version, naming file and version", async () => {
    const e = await failure({ ...good, boston: collection("boston", BOSTON, { schema_version: 2 }) });
    expect(e.file).toBe("boston.geojson");
    expect(e.version).toBe(2);
    expect(e.message).toContain("boston.geojson");
    expect(e.message).toContain("2");
  });

  it("rejects a missing schema version, naming the file", async () => {
    const e = await failure({ ...good, manhattan: collection("manhattan", MANHATTAN, { schema_version: undefined }) });
    expect(e.file).toBe("manhattan.geojson");
    expect(e.message).toMatch(/missing schema_version/);
  });

  it("rejects a non-numeric schema version", async () => {
    const e = await failure({ ...good, manhattan: collection("manhattan", MANHATTAN, { schema_version: "1" }) });
    expect(e.version).toBe("1");
  });

  it("rejects a missing file, naming it", async () => {
    const e = await failure({ manhattan: good.manhattan });
    expect(e.file).toBe("boston.geojson");
    expect(e.message).toMatch(/not found/);
  });

  it("rejects invalid JSON, naming the file", async () => {
    const e = await failure({ ...good, manhattan: '{"type":"FeatureCollection",' });
    expect(e.file).toBe("manhattan.geojson");
    expect(e.message).toMatch(/invalid JSON/);
  });

  it("rejects a city mismatch and a malformed Feature", async () => {
    const e1 = await failure({ ...good, boston: collection("manhattan", BOSTON) });
    expect(e1.file).toBe("boston.geojson");
    const bad = JSON.parse(good.manhattan);
    bad.features[0].geometry = { type: "Point", coordinates: [0, 0] };
    const e2 = await failure({ ...good, manhattan: JSON.stringify(bad) });
    expect(e2.message).toContain("31-10");
  });
});

describe("retry after failure", () => {
  it("a later call succeeds once the data is fixed, and a failed load is not cached", async () => {
    const root = tempDir("ds-retry-");
    writeDataset(root, { manhattan: collection("manhattan", MANHATTAN) }); // boston missing
    const c = counting();
    const load = createDatasetLoader({ dataRoot: root, readText: c.read });
    await expect(load()).rejects.toBeInstanceOf(DatasetError);
    await expect(load()).rejects.toBeInstanceOf(DatasetError);
    writeDataset(root, { boston: collection("boston", BOSTON) });
    const ds = await load();
    expect(ds.cities.boston.outlines).toHaveLength(1);
    const readsAfterSuccess = c.count();
    await load();
    expect(c.count()).toBe(readsAfterSuccess);
  });

  it("retries after a transient read error", async () => {
    const root = writeDataset(tempDir("ds-flaky-"), {
      manhattan: collection("manhattan", MANHATTAN),
      boston: collection("boston", BOSTON),
    });
    let fail = true;
    const load = createDatasetLoader({
      dataRoot: root,
      readText: async (p) => {
        if (fail) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return readFile(p, "utf-8");
      },
    });
    await expect(load()).rejects.toMatchObject({ name: "DatasetError" });
    fail = false;
    await expect(load()).resolves.toBeDefined();
  });
});

describe("index", () => {
  async function load(): Promise<Awaited<ReturnType<typeof loadDataset>>> {
    const root = writeDataset(tempDir("ds-index-"), {
      manhattan: collection("manhattan", MANHATTAN),
      boston: collection("boston", BOSTON),
    });
    return loadDataset({ dataRoot: root });
  }

  it("orders by ED, keeps unresolved Features out of the index and computes the union bbox", async () => {
    const m = (await load()).cities.manhattan;
    expect(m.outlines.map((o) => o.ed)).toEqual(["31-9", "31-10", "31-100"]);
    expect(m.indexed.map((o) => o.ed)).toEqual(["31-9", "31-10"]);
    expect(m.outlines[2].geometry).toBeNull();
    const want = [-73.99, 40.72, -73.979, 40.731];
    (m.bbox as readonly number[]).forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
  });

  it("finds Outlines whose bbox, expanded by 60 m, meets the query box", async () => {
    const m = (await load()).cities.manhattan;
    // Outline 31-10 spans lon -73.99..-73.989, lat 40.72..40.721.
    const at = (dLatMetres: number): string[] => {
      const lat = 40.72 - dLatMetres / 111_320;
      return m.outlinesInBox(-73.9895, lat, -73.9895, lat).map((o) => o.ed);
    };
    expect(at(0)).toEqual(["31-10"]);
    expect(at(55)).toEqual(["31-10"]);
    expect(at(70)).toEqual([]);
  });

  it("indexes sides by Street_Key, unresolved Features included, once per Feature", async () => {
    const m = (await load()).cities.manhattan;
    expect(m.sides.get(streetKeyString("1st Ave") as string)).toEqual(["31-9", "31-10"]);
    expect(m.sides.get("s park ave")).toEqual(["31-100"]);
    expect(m.sides.get(streetKeyString("E. 6th") as string)).toEqual(["31-9"]);
    expect([...m.sides.keys()].some((k) => k === "")).toBe(false); // invalid name "!!!" is skipped
  });

  it("is independent of the Feature order in the file", async () => {
    const reversed = [...MANHATTAN].reverse();
    const root = writeDataset(tempDir("ds-shuffle-"), {
      manhattan: collection("manhattan", reversed),
      boston: collection("boston", BOSTON),
    });
    const a = (await load()).cities.manhattan;
    const b = (await loadDataset({ dataRoot: root })).cities.manhattan;
    expect(b.outlines.map((o) => o.ed)).toEqual(a.outlines.map((o) => o.ed));
    expect([...b.sides.entries()].sort()).toEqual([...a.sides.entries()].sort());
    expect(b.outlinesInBox(-74, 40, -73, 41).map((o) => o.ed)).toEqual(a.outlinesInBox(-74, 40, -73, 41).map((o) => o.ed));
  });

  it("handles a city with no non-null Outlines", async () => {
    const root = writeDataset(tempDir("ds-empty-"), {
      manhattan: collection("manhattan", [{ ed: "31-1", quality: "unresolved", sides: ["Broadway"] }]),
      boston: collection("boston", []),
    });
    const ds = await loadDataset({ dataRoot: root });
    expect(ds.cities.manhattan.bbox).toBeNull();
    expect(ds.cities.manhattan.outlinesInBox(-180, -90, 180, 90)).toEqual([]);
    expect(ds.cities.manhattan.sides.get("broadway")).toEqual(["31-1"]);
    expect(ds.cities.boston.outlines).toEqual([]);
  });

  it("compareEd sorts numerically by prefix and number", () => {
    expect(["31-100", "4-2", "31-9", "31-10"].sort(compareEd)).toEqual(["4-2", "31-9", "31-10", "31-100"]);
  });
});

describe("performance on the committed Outline_Dataset (19.4, 19.5, 13.10)", () => {
  const dataRoot = path.join(repoRoot, "data");
  const present =
    existsSync(path.join(dataRoot, "outlines", "manhattan.geojson")) &&
    existsSync(path.join(dataRoot, "outlines", "boston.geojson"));

  // The 74 E 7th St geographies reply (hand-written sample): no network, no fetch.
  const sampleBody = (): unknown =>
    JSON.parse(readFileSync(path.join(import.meta.dirname, "samples", "geographies_74_e_7th.json"), "utf8"));

  it.skipIf(!present)("a cold dataset load plus a cached resolve finishes in under 2 s with 0 geocoder calls", async () => {
    const matches = parseGeographies(sampleBody());
    expect(matches).not.toBeNull();
    const cache = new MemoryGeocodeCache();
    const geoReq = { street: "74 E 7th St", city: "New York", state: "NY", zip: null };
    await cache.put(cacheKey(geoReq), { kind: "geographies", v: 1, request: geoReq, matches: matches! });
    let fetchCalls = 0;
    const deps: ResolverDeps = {
      dataset: createDatasetLoader({ dataRoot }), // a new loader: the cold-instance case
      coverage: () => loadCoverageTable(path.join(dataRoot, "ref", "coverage.json")),
      blockRule: createBlockRuleLoader({ dataRoot }),
      cache,
      fetchGeocode: async () => {
        fetchCalls++;
        throw new Error("no network in this test");
      },
    };
    const t0 = performance.now();
    const res = await resolve({ address: "74 E 7th St", city: "New York" }, deps);
    const ms = performance.now() - t0;
    expect(fetchCalls).toBe(0);
    expect(["confident", "candidates"]).toContain(res.status);
    expect(ms).toBeLessThan(2000);
  });

  it.skipIf(!present)("search and ranking for 1,000 points each take under 100 ms", async () => {
    const ds = await loadDataset({ dataRoot });
    // Deterministic points: a seeded generator over each city's box (many land far from any
    // Outline, which exercises the 400 m `nearby` search) plus ring vertices (which land on a boundary).
    let seed = 12345;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const points: { city: "manhattan" | "boston"; p: LatLon }[] = [];
    for (const city of ["manhattan", "boston"] as const) {
      const cd = ds.cities[city];
      const b = cd.bbox as readonly number[];
      for (let i = 0; i < 350; i++) points.push({ city, p: { lon: b[0] + rnd() * (b[2] - b[0]), lat: b[1] + rnd() * (b[3] - b[1]) } });
      for (let i = 0; i < 150; i++) {
        const o = cd.indexed[Math.floor(rnd() * cd.indexed.length)];
        const ring = o.geometry!.coordinates[0];
        const v = ring[Math.floor(rnd() * (ring.length - 1))];
        points.push({ city, p: { lon: v[0], lat: v[1] } });
      }
    }
    expect(points).toHaveLength(1000);
    // The 100 ms limit is asserted on CPU time (`process.cpuUsage`, user + system), not wall time, as in the Here_Route
    // timing test (tests/here/route.test.ts): under the regression check's parallel vitest run, wall time includes time
    // this process waited for a core (149 ms seen under full-suite load), which is load on the machine, not search cost.
    let slowest = 0;
    let withCandidates = 0;
    for (const { city, p } of points) {
      const cd = ds.cities[city];
      const c0 = process.cpuUsage();
      let found = search(cd, p);
      if (found.length === 0) found = nearby(cd, p);
      const d = decide(cd, p, found);
      const cpu = process.cpuUsage(c0);
      const ms = (cpu.user + cpu.system) / 1000;
      if (d.candidates.length > 0) withCandidates++;
      if (ms > slowest) slowest = ms;
      expect(ms).toBeLessThan(100);
    }
    expect(withCandidates).toBeGreaterThan(100); // the loop really found districts
    expect(slowest).toBeLessThan(100);
  });
});

describe("committed Outline_Dataset (sanity)", () => {
  const outlinesDir = path.join(repoRoot, "data", "outlines");
  const present = existsSync(path.join(outlinesDir, "manhattan.geojson")) && existsSync(path.join(outlinesDir, "boston.geojson"));

  it.skipIf(!present)("loads the real files", async () => {
    const ds = await loadDataset({ dataRoot: path.join(repoRoot, "data") });
    expect(ds.cities.manhattan.outlines).toHaveLength(2445);
    expect(ds.cities.boston.outlines).toHaveLength(1307);
    for (const c of [ds.cities.manhattan, ds.cities.boston]) {
      expect(c.indexed.length).toBeGreaterThan(0);
      expect(c.indexed.every((o) => o.quality !== "unresolved")).toBe(true);
      expect(c.sides.size).toBeGreaterThan(100);
    }
    const mb = ds.cities.manhattan.bbox as readonly number[];
    expect(mb[0]).toBeGreaterThanOrEqual(-74.05);
    expect(mb[2]).toBeLessThanOrEqual(-73.9);
    const bb = ds.cities.boston.bbox as readonly number[];
    expect(bb[1]).toBeGreaterThanOrEqual(42.22);
    expect(bb[3]).toBeLessThanOrEqual(42.4);
  });
});
