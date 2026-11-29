// Evaluation_Harness command, run on a temp repository layout: fixtures, geocode cache, baseline,
// dataset and results directory are all temp files. The committed Baseline and fixtures are never
// touched, and no network is used.
// Validates: Requirements 20.1, 20.2, 20.6, 20.7, 20.8, 20.9, 20.10, 20.11, 21.6, 21.7, 21.10
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXPECTED_FIXTURE_COUNT,
  cityStateCoverage,
  defaultPaths,
  installNetworkGuard,
  main,
  parseArgs,
  runHarness,
  type HarnessOptions,
  type HarnessPaths,
  type ResolveFn,
} from "../../scripts/eval-resolver";
import { resolve } from "../../src/lib/resolver/resolve";
import { loadCoverageTable } from "../../src/lib/resolver/coverage";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");
const realCoverage = readFileSync(path.join(repoRoot, "data", "ref", "coverage.json"), "utf8");

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function ring(lon: number, lat: number): [number, number][] {
  const d = 0.0005;
  return [
    [lon - d, lat - d],
    [lon + d, lat - d],
    [lon + d, lat + d],
    [lon - d, lat + d],
    [lon - d, lat - d],
  ];
}

function geojson(city: string, features: unknown[]): string {
  return JSON.stringify({ type: "FeatureCollection", schema_version: 1, city, features });
}

const key = (street: string, city: string, state: string) => `${street}|${city}|${state}|`.toUpperCase();

interface Repo {
  paths: HarnessPaths;
  /** ids of the in-scope fixtures in file order */
  manIds: string[];
  bosIds: string[];
  chiIds: string[];
}

/**
 * A temp repository with `nMan` Manhattan, `nBos` Boston and `nChi` out-of-scope fixtures. Every
 * in-scope fixture has its own exact square Outline and a cached geocode point at its centre, so
 * each one is a `confident` hit.
 */
function makeRepo(nMan = 17, nBos = 18, nChi = 29): Repo {
  mkdirSync(tmpBase, { recursive: true });
  const root = mkdtempSync(path.join(tmpBase, "harness-"));
  made.push(root);
  const paths = defaultPaths(root);
  for (const dir of ["tests/fixtures", "tests/baselines", "data/outlines", "data/ref"]) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }

  const inScope: string[][] = [];
  const outScope: string[][] = [];
  const entries: Record<string, unknown> = {};
  const features: Record<"manhattan" | "boston", unknown[]> = { manhattan: [], boston: [] };
  const manIds: string[] = [];
  const bosIds: string[] = [];
  const chiIds: string[] = [];

  const entry = (street: string, city: string, state: string, lat: number, lon: number) => ({
    kind: "geographies",
    v: 1,
    request: { street, city, state, zip: null },
    matches: [
      {
        matched: `${street.toUpperCase()}, ${city.toUpperCase()}, ${state}, 00000`,
        zip: "00000",
        pre: "",
        lat,
        lon,
        side_point: null,
        tiger_side: null,
        tiger_line_id: null,
        block_geoid: null,
      },
    ],
  });

  for (let i = 0; i < nMan; i++) {
    const id = `man${String(i).padStart(2, "0")}`;
    const ed = `31-${100 + i}`;
    const address = `${10 + i} Test St`;
    const lon = -73.99 + i * 0.01;
    inScope.push([id, "NY", "Manhattan", ed, address, "New York, NY"]);
    entries[key(address, "New York", "NY")] = entry(address, "New York", "NY", 40.75, lon);
    features.manhattan.push({
      type: "Feature",
      properties: { ed, city: "manhattan", quality: "exact", reason: null, sides: ["Test St"], house_number_ranges: [], notes: [] },
      geometry: { type: "Polygon", coordinates: [ring(lon, 40.75)] },
    });
    manIds.push(id);
  }
  for (let i = 0; i < nBos; i++) {
    const id = `bos${String(i).padStart(2, "0")}`;
    const ed = `15-${100 + i}`;
    const address = `${20 + i} Sample St`;
    const lon = -71.1 + i * 0.005;
    inScope.push([id, "MA", "Boston", ed, address, "Boston, MA"]);
    entries[key(address, "Boston", "MA")] = entry(address, "Boston", "MA", 42.35, lon);
    features.boston.push({
      type: "Feature",
      properties: { ed, city: "boston", quality: "exact", reason: null, sides: ["Sample St"], house_number_ranges: [], notes: [] },
      geometry: { type: "Polygon", coordinates: [ring(lon, 42.35)] },
    });
    bosIds.push(id);
  }
  for (let i = 0; i < nChi; i++) {
    const id = `chi${String(i).padStart(2, "0")}`;
    const address = `${30 + i} Lake St`;
    outScope.push([id, "IL", "Chicago", `103-${i + 1}`, address, "Chicago, IL"]);
    entries[key(address, "Chicago", "IL")] = entry(address, "Chicago", "IL", 41.88, -87.63);
    chiIds.push(id);
  }

  writeFileSync(paths.inScopeFixtures, JSON.stringify(inScope, null, 1));
  writeFileSync(paths.outOfScopeFixtures, JSON.stringify(outScope, null, 1));
  writeFileSync(paths.geocodeCache, JSON.stringify({ schema_version: 2, entries }, null, 1));
  writeFileSync(path.join(root, "data", "outlines", "manhattan.geojson"), geojson("manhattan", features.manhattan));
  writeFileSync(path.join(root, "data", "outlines", "boston.geojson"), geojson("boston", features.boston));
  writeFileSync(paths.coverage, realCoverage);
  return { paths, manIds, bosIds, chiIds };
}

function opts(repo: Repo, extra: Partial<HarnessOptions> = {}): HarnessOptions {
  const lines: string[] = [];
  return { paths: repo.paths, expectedFixtureCount: EXPECTED_FIXTURE_COUNT, log: (l) => void lines.push(l), ...extra };
}

describe("harness on a temp repository", () => {
  it("passes on a full clean run, exits 0 and writes both result files", async () => {
    const repo = makeRepo();
    const lines: string[] = [];
    // The Baseline does not exist yet: create it explicitly, then do a normal run against it.
    const first = await runHarness(opts(repo, { updateBaseline: true, log: (l) => void lines.push(l) }));
    expect(first.exitCode).toBe(0);
    expect(first.baselineWritten).toBe(true);

    const second = await runHarness(opts(repo, { log: (l) => void lines.push(l) }));
    expect(second.exitCode).toBe(0);
    expect(second.addressesRun).toBe(64);
    expect(second.report?.manhattan).toMatchObject({ hits: 17, total: 17, confident: 17, confident_wrong: 0 });
    expect(second.report?.boston).toMatchObject({ hits: 18, total: 18 });
    expect(second.report?.out_of_scope).toMatchObject({ total: 29, not_covered: 29 });
    expect(second.resultsWritten).toBe(true);
    const json = JSON.parse(readFileSync(path.join(repo.paths.resultsDir, "resolver_eval.json"), "utf8"));
    expect(json.rows).toHaveLength(64);
    const summary = readFileSync(path.join(repo.paths.resultsDir, "resolver_eval_summary.txt"), "utf8");
    expect(summary).toContain("RESULT: PASS");
    expect(summary).toContain("29/29 not_covered");
    expect(lines.join("\n")).toContain("floors: manhattan 17>=15 PASS");
  });

  it("gives identical result bytes on repeated runs (21.10)", async () => {
    const repo = makeRepo();
    await runHarness(opts(repo, { updateBaseline: true }));
    const file = path.join(repo.paths.resultsDir, "resolver_eval.json");
    await runHarness(opts(repo));
    const a = readFileSync(file, "utf8");
    await runHarness(opts(repo));
    expect(readFileSync(file, "utf8")).toBe(a);
  });

  describe("network block (20.1)", () => {
    it("fails the run and names the fixture when fetch is attempted", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const originalFetch = globalThis.fetch;
      const resolveFn: ResolveFn = (req, deps) => {
        if ((req as { address: string }).address === "12 Test St") return fetch("http://127.0.0.1:9/x").then(() => resolve(req, deps));
        return resolve(req, deps);
      };
      const r = await runHarness(opts(repo, { resolveFn }));
      expect(r.exitCode).toBe(1);
      expect(r.checks.find((c) => c.check === "network")?.ids).toEqual(["man02"]);
      expect(r.networkAttempts).toEqual([{ fixtureId: "man02", via: "fetch" }]);
      expect(r.rows.find((x) => x.id === "man02")?.outcome).toBe("error");
      expect(r.rows.find((x) => x.id === "man02")?.detail).toContain("man02");
      expect(r.summary).toContain("network");
      expect(globalThis.fetch).toBe(originalFetch); // restored
    });

    it("still fails the run when the resolver swallows the error, here from net.Socket.connect", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const resolveFn: ResolveFn = async (req, deps) => {
        if ((req as { address: string }).address === "31 Sample St") {
          try {
            net.connect(9, "127.0.0.1");
          } catch {
            /* swallowed on purpose */
          }
        }
        return resolve(req, deps);
      };
      const r = await runHarness(opts(repo, { resolveFn }));
      expect(r.exitCode).toBe(1);
      expect(r.checks.find((c) => c.check === "network")).toMatchObject({ ids: ["bos11"] });
      expect(r.networkAttempts[0]).toMatchObject({ fixtureId: "bos11", via: "net.Socket.connect" });
    });

    it("installNetworkGuard restores the original functions", () => {
      const before = [globalThis.fetch, net.Socket.prototype.connect];
      const guard = installNetworkGuard();
      expect(globalThis.fetch).not.toBe(before[0]);
      expect(() => net.connect(9, "127.0.0.1")).toThrow(/network attempt blocked/);
      guard.restore();
      expect([globalThis.fetch, net.Socket.prototype.connect]).toEqual(before);
    });

    it("does not reach the network when the cache is complete (the geocode fetch is a thrower)", async () => {
      const repo = makeRepo();
      const r = await runHarness(opts(repo, { updateBaseline: true }));
      expect(r.networkAttempts).toEqual([]);
    });
  });

  describe("fixture hashes (20.9)", () => {
    it("stops before any address when a fixture file differs from the Baseline", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const rows = JSON.parse(readFileSync(repo.paths.inScopeFixtures, "utf8"));
      rows[0][4] = "99 Edited St";
      writeFileSync(repo.paths.inScopeFixtures, JSON.stringify(rows, null, 1));
      const edited = readFileSync(repo.paths.inScopeFixtures, "utf8");

      let calls = 0;
      const lines: string[] = [];
      const r = await runHarness(
        opts(repo, { resolveFn: async (q, d) => (calls++, resolve(q, d)), log: (l) => void lines.push(l) }),
      );
      expect(r.exitCode).toBe(1);
      expect(calls).toBe(0);
      expect(r.addressesRun).toBe(0);
      expect(r.report).toBeNull();
      expect(r.checks).toEqual([expect.objectContaining({ check: "fixture_hash", ids: ["tests/fixtures/resolver_addresses_nyc_boston.json"] })]);
      expect(lines.join("\n")).toContain("tests/fixtures/resolver_addresses_nyc_boston.json");
      expect(readFileSync(repo.paths.inScopeFixtures, "utf8")).toBe(edited); // fixtures are only read
    });
  });

  describe("Baseline (21.6, 21.7)", () => {
    it("fails on a missing Baseline, does not create one, and still runs the addresses", async () => {
      const repo = makeRepo();
      const r = await runHarness(opts(repo));
      expect(r.exitCode).toBe(1);
      expect(r.checks.map((c) => c.check)).toEqual(["baseline_unavailable"]);
      expect(r.checks[0].detail).toContain("unavailable");
      expect(r.addressesRun).toBe(64);
      expect(r.report?.pass).toBe(true); // accuracy is fine; the Baseline is the only failed check
      expect(existsSync(repo.paths.baseline)).toBe(false);
      expect(existsSync(`${repo.paths.baseline}.tmp`)).toBe(false);
    });

    it("fails on an unparseable Baseline and leaves it untouched", async () => {
      const repo = makeRepo();
      writeFileSync(repo.paths.baseline, "{ not json");
      const r = await runHarness(opts(repo));
      expect(r.exitCode).toBe(1);
      expect(r.checks[0]).toMatchObject({ check: "baseline_unavailable" });
      expect(readFileSync(repo.paths.baseline, "utf8")).toBe("{ not json");
    });

    it("only --update-baseline writes the Baseline, with fresh fixture hashes", async () => {
      const repo = makeRepo();
      const normal = await runHarness(opts(repo));
      expect(normal.baselineWritten).toBe(false);
      expect(existsSync(repo.paths.baseline)).toBe(false);

      const update = await runHarness(opts(repo, { updateBaseline: true }));
      expect(update.exitCode).toBe(0);
      expect(update.baselineWritten).toBe(true);
      const doc = JSON.parse(readFileSync(repo.paths.baseline, "utf8"));
      expect(doc.schema_version).toBe(1);
      expect(Object.keys(doc.fixture_hashes)).toEqual([
        "tests/fixtures/resolver_addresses_nyc_boston.json",
        "tests/fixtures/resolver_addresses_round1.json",
      ]);
      expect(doc.fixture_hashes["tests/fixtures/resolver_addresses_round1.json"]).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(doc.results.man00).toMatchObject({ hit: true, status: "confident", candidates: ["31-100"], tie_break: "none" });
      expect(doc.results.chi00).toMatchObject({ hit: null, status: "not_covered", candidates: [] });
      expect(doc.counts).toEqual({ manhattan: { hits: 17, total: 17 }, boston: { hits: 18, total: 18 } });

      // Normal runs, passing or failing, leave the file byte-identical.
      const bytes = readFileSync(repo.paths.baseline, "utf8");
      expect((await runHarness(opts(repo))).exitCode).toBe(0);
      expect(readFileSync(repo.paths.baseline, "utf8")).toBe(bytes);
      const cache = JSON.parse(readFileSync(repo.paths.geocodeCache, "utf8"));
      delete cache.entries[key("10 Test St", "New York", "NY")];
      writeFileSync(repo.paths.geocodeCache, JSON.stringify(cache));
      expect((await runHarness(opts(repo))).exitCode).toBe(1);
      expect(readFileSync(repo.paths.baseline, "utf8")).toBe(bytes);
    });

    it("does not update the Baseline from an incomplete run", async () => {
      const repo = makeRepo();
      const cache = JSON.parse(readFileSync(repo.paths.geocodeCache, "utf8"));
      delete cache.entries[key("10 Test St", "New York", "NY")];
      writeFileSync(repo.paths.geocodeCache, JSON.stringify(cache));
      const r = await runHarness(opts(repo, { updateBaseline: true }));
      expect(r.baselineWritten).toBe(false);
      expect(r.exitCode).toBe(1);
      expect(existsSync(repo.paths.baseline)).toBe(false);
    });

    it("fails a hit-to-miss regression against the Baseline", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const features = JSON.parse(readFileSync(path.join(repo.paths.dataRoot, "outlines", "boston.geojson"), "utf8"));
      features.features[0].properties.ed = "15-999"; // the true ED of bos00 is now absent
      writeFileSync(path.join(repo.paths.dataRoot, "outlines", "boston.geojson"), JSON.stringify(features));
      const r = await runHarness(opts(repo));
      expect(r.exitCode).toBe(1);
      expect(r.report?.failed_checks.find((c) => c.check === "baseline_regression")?.ids).toEqual(["bos00"]);
    });
  });

  describe("dataset (20.11)", () => {
    it("runs no address when a dataset file is missing", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      rmSync(path.join(repo.paths.dataRoot, "outlines", "boston.geojson"));
      let calls = 0;
      const r = await runHarness(opts(repo, { resolveFn: async (q, d) => (calls++, resolve(q, d)) }));
      expect(r.exitCode).toBe(1);
      expect(calls).toBe(0);
      expect(r.addressesRun).toBe(0);
      expect(r.checks).toEqual([expect.objectContaining({ check: "dataset" })]);
      expect(r.checks[0].detail).toContain("boston.geojson");
    });

    it("runs no address when the dataset has no outlines", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      for (const city of ["manhattan", "boston"]) {
        writeFileSync(path.join(repo.paths.dataRoot, "outlines", `${city}.geojson`), geojson(city, []));
      }
      const r = await runHarness(opts(repo));
      expect(r.exitCode).toBe(1);
      expect(r.addressesRun).toBe(0);
      expect(r.checks[0].detail).toContain("no outlines");
    });
  });

  describe("per-address outcomes", () => {
    it("reports not_cached for a missing entry and for a non-geographies entry, and goes on (20.2)", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const cache = JSON.parse(readFileSync(repo.paths.geocodeCache, "utf8"));
      delete cache.entries[key("10 Test St", "New York", "NY")]; // man00: missing
      cache.entries[key("20 Sample St", "Boston", "MA")] = [{ lat: 1, lon: 2, matched: "x", pre: "" }]; // bos00: legacy shape
      delete cache.entries[key("30 Lake St", "Chicago", "IL")]; // chi00: out of scope, missing
      writeFileSync(repo.paths.geocodeCache, JSON.stringify(cache));

      const r = await runHarness(opts(repo));
      expect(r.exitCode).toBe(1);
      expect(r.addressesRun).toBe(64);
      const out = (id: string) => r.rows.find((x) => x.id === id)!;
      expect(out("man00")).toMatchObject({ outcome: "not_cached", hit: false });
      expect(out("bos00")).toMatchObject({ outcome: "not_cached", hit: false });
      expect(out("chi00")).toMatchObject({ outcome: "not_cached", hit: null });
      expect(out("man01").outcome).toBe("ok");
      const failed = r.report!.failed_checks;
      expect(failed.find((c) => c.check === "not_cached")?.ids).toEqual(["man00", "bos00", "chi00"]);
      expect(failed.find((c) => c.check === "out_of_scope")?.ids).toEqual(["chi00"]);
      expect(r.report!.manhattan.hits).toBe(16);
      expect(r.summary).toContain("not_cached [man00, bos00, chi00]");
    });

    it("records error for a timeout, does not wait for it, and continues (20.10)", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const resolveFn: ResolveFn = (req, deps) =>
        (req as { address: string }).address === "13 Test St" ? new Promise(() => {}) : resolve(req, deps);
      const t0 = Date.now();
      const r = await runHarness(opts(repo, { resolveFn, timeoutMs: 50 }));
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(r.exitCode).toBe(1);
      expect(r.addressesRun).toBe(64);
      const row = r.rows.find((x) => x.id === "man03")!;
      expect(row.outcome).toBe("error");
      expect(row.detail).toContain("timed out after 50 ms");
      expect(row.hit).toBe(false);
      expect(r.rows.find((x) => x.id === "man04")?.outcome).toBe("ok");
      expect(r.report!.failed_checks.find((c) => c.check === "error")?.ids).toEqual(["man03"]);
    });

    it("records error when the resolver throws, and for an out-of-scope address counts a failure", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const resolveFn: ResolveFn = (req, deps) => {
        if ((req as { address: string }).address === "31 Lake St") return Promise.reject(new Error("boom"));
        return resolve(req, deps);
      };
      const r = await runHarness(opts(repo, { resolveFn }));
      expect(r.rows.find((x) => x.id === "chi01")).toMatchObject({ outcome: "error", detail: "boom" });
      expect(r.report!.failed_checks.find((c) => c.check === "out_of_scope")?.ids).toEqual(["chi01"]);
      expect(r.exitCode).toBe(1);
    });
  });

  describe("results files (20.6)", () => {
    it("still prints the summary and exits 1 when the results directory cannot be written", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      // A file where the directory should be: mkdir fails.
      const blocked = path.join(repo.paths.repoRoot, "blocked");
      writeFileSync(blocked, "not a directory");
      const lines: string[] = [];
      const r = await runHarness({
        ...opts(repo),
        paths: { ...repo.paths, resultsDir: path.join(blocked, "results") },
        log: (l) => void lines.push(l),
      });
      expect(r.exitCode).toBe(1);
      expect(r.resultsWritten).toBe(false);
      expect(r.checks.map((c) => c.check)).toEqual(["results_write"]);
      const printed = lines.join("\n");
      expect(printed).toContain("manhattan");
      expect(printed).toContain("results_write");
      expect(printed).toContain("RESULT: FAIL");
    });

    it("replaces the results of the previous run", async () => {
      const repo = makeRepo();
      await runHarness(opts(repo, { updateBaseline: true }));
      const file = path.join(repo.paths.resultsDir, "resolver_eval_summary.txt");
      writeFileSync(file, "stale");
      await runHarness(opts(repo));
      expect(readFileSync(file, "utf8")).toContain("RESULT: PASS");
    });
  });

  it("fails when the fixture count differs from the expected 64", async () => {
    const repo = makeRepo(17, 18, 28);
    const r = await runHarness(opts(repo, { updateBaseline: true }));
    expect(r.exitCode).toBe(1);
    expect(r.addressesRun).toBe(0);
    expect(r.checks[0]).toMatchObject({ check: "fixture_count" });
    expect(existsSync(repo.paths.baseline)).toBe(false);
  });

  it("parses --data-root and --results-dir, and refuses them without a value or with --update-baseline", async () => {
    expect(parseArgs(["--data-root", "a", "--results-dir", "b"])).toEqual({
      updateBaseline: false, dataRoot: "a", resultsDir: "b",
    });
    expect(typeof parseArgs(["--data-root"])).toBe("string");
    expect(typeof parseArgs(["--data-root", "--results-dir", "x"])).toBe("string");
    const err = console.error;
    console.error = () => {};
    try {
      expect(await main(["--update-baseline", "--data-root", "x"])).toBe(2);
    } finally {
      console.error = err;
    }
  });

  it("exits 2 for an unknown argument", async () => {
    const err = console.error;
    console.error = () => {};
    try {
      expect(await main(["--bogus"])).toBe(2);
    } finally {
      console.error = err;
    }
  });
});

describe("harness: vanished fixtures and the block-rule agreement report (13.2, 16.9)", () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
  const rule = {
    schema_version: 1,
    source: "synthetic",
    rules: [{ side: "W", streets: [60, 109], blocks: [{ from: 100, to: 199, avenues: ["Columbus Ave", "Amsterdam Ave"] }] }],
    intersections: { "w 103rd st|columbus ave": [40.8, -73.96], "w 103rd st|amsterdam ave": [40.8, -73.97] },
  };
  const match = (matched: string, pre: string, lat: number, lon: number) => ({
    matched, zip: "10025", pre, lat, lon, side_point: null, tiger_side: null, tiger_line_id: null, block_geoid: null,
  });

  it("reports man10 as found by the block rule, counts an agreeing and an excluded address, and never calls the network", async () => {
    const repo = makeRepo(0, 0, 0);
    const root = repo.paths.repoRoot;
    // man10: 118 W 103rd St, only the flipped E answer in the cache. man01: 130 W 103rd St geocodes onto the block.
    // man02: 30 W 103rd St geocodes but no rule entry covers number 30.
    const rows = [
      ["man10", "NY", "Manhattan", "31-1102", "118 W 103rd St", "New York, NY"],
      ["man01", "NY", "Manhattan", "31-1096", "130 W 103rd St", "New York, NY"],
      ["man02", "NY", "Manhattan", "31-1097", "30 W 103rd St", "New York, NY"],
    ];
    const entry = (street: string, matches: unknown[]) => ({
      kind: "geographies", v: 1, request: { street, city: "New York", state: "NY", zip: null }, matches,
    });
    const entries = {
      [key("118 W 103rd St", "New York", "NY")]: entry("118 W 103rd St", [match("118 E 103RD ST, NEW YORK, NY, 10029", "e", 40.79, -73.948)]),
      [key("130 W 103rd St", "New York", "NY")]: entry("130 W 103rd St", [match("130 W 103RD ST, NEW YORK, NY, 10025", "w", 40.8002, -73.965)]),
      [key("30 W 103rd St", "New York", "NY")]: entry("30 W 103rd St", [match("30 W 103RD ST, NEW YORK, NY, 10025", "w", 40.8002, -73.99)]),
    };
    writeFileSync(repo.paths.inScopeFixtures, JSON.stringify(rows));
    writeFileSync(repo.paths.outOfScopeFixtures, "[]");
    writeFileSync(repo.paths.geocodeCache, JSON.stringify({ schema_version: 2, entries }));
    const props = (ed: string, quality: string, sides: string[], ranges: unknown[]) => ({
      ed, city: "manhattan", quality, reason: quality === "unresolved" ? "direction_flip" : null, sides, house_number_ranges: ranges, notes: [],
    });
    const feats = [
      { type: "Feature", properties: props("31-1096", "exact", ["W. 103rd"], []), geometry: { type: "Polygon", coordinates: rect(-73.9695, 40.799, -73.9605, 40.8) } },
      { type: "Feature", properties: props("31-1097", "exact", ["W. 103rd"], []), geometry: { type: "Polygon", coordinates: rect(-73.9995, 40.799, -73.9895, 40.8) } },
      { type: "Feature", properties: props("31-1102", "unresolved", ["W. 103rd"], [{ street: "W. 103rd", low: 114, high: 138 }]), geometry: null },
    ];
    writeFileSync(path.join(root, "data", "outlines", "manhattan.geojson"), geojson("manhattan", feats));
    writeFileSync(path.join(root, "data", "ref", "manhattan_block_rule.json"), JSON.stringify(rule));

    const r = await runHarness(opts(repo, { expectedFixtureCount: undefined }));
    expect(r.networkAttempts).toEqual([]);
    expect(r.report?.vanished.man10).toBe("yes");
    expect(r.rows.find((x) => x.id === "man10")).toMatchObject({ status: "candidates", hit: true, block_rule: null });
    expect(r.rows.find((x) => x.id === "man10")?.candidates[0]).toBe("31-1102");
    expect(r.rows.find((x) => x.id === "man01")?.block_rule).toBe("agree");
    expect(r.rows.find((x) => x.id === "man02")?.block_rule).toBe("excluded");
    expect(r.report?.block_rule).toEqual({
      agreeing: 1, evaluated: 1, percent: 100, disagreeing: [], excluded: ["man02"], excluded_count: 1,
    });
    expect(r.summary).toContain("block rule agreement (16.9, reported only): 1/1 agree (100%) | disagreeing: none | excluded (no rule entry): 1 (man02)");
  });
});

// district-resolver task 16.4 (Req 10.18): the offline `"City, ST"` coverage check of the harness.
describe("cityStateCoverage (10.18)", () => {
  const fx = (id: string, group: "manhattan" | "boston" | "out_of_scope", cityState: string) =>
    ({ id, group, state: "", city: "", truthEd: "", address: "1 Main St", cityState }) as Parameters<typeof cityStateCoverage>[0][number];
  it("passes in-scope rows that name their city and out-of-scope rows that name none", async () => {
    const table = await loadCoverageTable(path.join(repoRoot, "data", "ref", "coverage.json"));
    const rows = [fx("m1", "manhattan", "New York, NY"), fx("m2", "manhattan", "Manhattan, NY"), fx("b1", "boston", "Dorchester, MA"),
      fx("o1", "out_of_scope", "Chicago, IL"), fx("o2", "out_of_scope", "New York, CA")];
    expect(cityStateCoverage(rows, table)).toEqual([]);
  });
  it("lists the ids of rows whose decision disagrees", async () => {
    const table = await loadCoverageTable(path.join(repoRoot, "data", "ref", "coverage.json"));
    const rows = [fx("m1", "manhattan", "Boston, MA"), fx("b1", "boston", "Boston, MA"), fx("o1", "out_of_scope", "NYC, NY")];
    expect(cityStateCoverage(rows, table)).toEqual(["m1", "o1"]);
  });
});
