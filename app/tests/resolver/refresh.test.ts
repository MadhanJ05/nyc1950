// Geocode_Refresh_Command logic with a mocked fetch, an injected sleep and a temp cache file.
// No real network; the real tests/fixtures/geocode_cache.json is never touched.
// Validates: Requirements 20.12, 20.13, 20.14
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  addressArg,
  EXPECTED_FIXTURE_COUNT,
  loadFixtures,
  refreshGeocodeCache,
  requestFor,
  type Fixture,
} from "../../scripts/refresh-geocode-cache";
import { FileGeocodeCache } from "../../src/lib/resolver/cache/file";
import { cacheKey, isGeographiesEntry } from "../../src/lib/resolver/geocodeCache";
import { buildGeocodeUrl, type FetchLike } from "../../src/lib/resolver/geocoder";
import { makeTmpDir } from "../ui/tmpDir";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");
const sample = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "samples", "geographies_74_e_7th.json"), "utf8"),
) as unknown;

function tempCachePath(): string {
  return path.join(makeTmpDir("refresh-"), "geocode_cache.json");
}

const fx = (id: string, address: string, cityState = "New York, NY"): Fixture => ({
  id,
  state: cityState.slice(-2),
  city: cityState.split(",")[0],
  truthEd: "31-1",
  address,
  cityState,
});

/** Mock fetch: counts calls per `address` parameter; addresses listed in `failing` get HTTP 500. */
function mockFetch(failing: ReadonlySet<string> = new Set()) {
  const calls: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    const address = new URL(url).searchParams.get("address") ?? "";
    calls.push(address);
    if ([...failing].some((f) => address.startsWith(f))) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => sample };
  };
  return { fetchFn, calls };
}

function mockSleep() {
  const waits: number[] = [];
  return { sleep: async (ms: number) => void waits.push(ms), waits };
}

const staleEntry = (street: string) => ({
  kind: "geographies",
  v: 1,
  request: { street, city: "New York", state: "NY", zip: null },
  matches: [],
});

describe("requestFor", () => {
  it("takes city and state from the City, ST field and sends no ZIP", () => {
    expect(requestFor(fx("man00", "74 E 7th St", "New York, NY"))).toEqual({
      street: "74 E 7th St",
      city: "New York",
      state: "NY",
      zip: null,
    });
    const url = buildGeocodeUrl(requestFor(fx("bos00", "9 Green St", "Boston, MA")));
    expect(new URL(url).searchParams.get("address")).toBe("9 Green St, Boston, MA");
  });
});

describe("addressArg (--address, one lookup)", () => {
  it("is null without the flag, and one Fixture for \"street, City, ST\"", () => {
    expect(addressArg([])).toBeNull();
    const f = addressArg(["--address", "331 E 6th St, New York, NY"])!;
    expect(requestFor(f)).toEqual({ street: "331 E 6th St", city: "New York", state: "NY", zip: null });
  });

  it("refuses a flag with no value or without a City, ST", () => {
    expect(() => addressArg(["--address"])).toThrow(/--address/);
    expect(() => addressArg(["--address", "331 E 6th St"])).toThrow(/--address/);
  });
});

describe("refreshGeocodeCache", () => {
  it("makes 64 requests for the real fixtures, waits between them and writes a v2 file", async () => {
    const fixtures = await loadFixtures();
    expect(fixtures).toHaveLength(EXPECTED_FIXTURE_COUNT);
    const file = tempCachePath();
    const cache = new FileGeocodeCache({ path: file, readOnly: false });
    const { fetchFn, calls } = mockFetch();
    const { sleep, waits } = mockSleep();

    const result = await refreshGeocodeCache({ fixtures, cache, fetch: fetchFn, sleep });

    expect(calls).toHaveLength(64);
    expect(waits).toHaveLength(63);
    expect(waits.every((w) => w === 250)).toBe(true);
    expect(result).toMatchObject({ failed: [], replaced: 64, exitCode: 0, saved: true });
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.schema_version).toBe(2);
    const keys = Object.keys(doc.entries);
    expect(keys).toEqual([...keys].sort());
    expect(keys.length).toBeGreaterThan(0);
    expect(Object.values(doc.entries).every((e) => isGeographiesEntry(e))).toBe(true);
    // Every fixture can be found again under the key the harness will use.
    const reread = new FileGeocodeCache({ path: file });
    for (const f of fixtures) expect(await reread.get(cacheKey(requestFor(f)))).not.toBeNull();
  });

  it("replaces an existing entry on success and keeps it on failure, listing the failed address", async () => {
    const file = tempCachePath();
    const fixtures = [fx("a", "74 E 7th St"), fx("b", "9 Green St", "Boston, MA")];
    writeFileSync(
      file,
      JSON.stringify({
        schema_version: 2,
        entries: {
          [cacheKey(requestFor(fixtures[0]))]: staleEntry("74 E 7th St"),
          [cacheKey(requestFor(fixtures[1]))]: staleEntry("9 Green St"),
        },
      }),
    );
    const cache = new FileGeocodeCache({ path: file, readOnly: false });
    const { fetchFn, calls } = mockFetch(new Set(["9 Green St"]));

    const result = await refreshGeocodeCache({ fixtures, cache, fetch: fetchFn, sleep: mockSleep().sleep });

    expect(result.exitCode).toBe(1);
    expect(result.replaced).toBe(1);
    expect(result.failed).toEqual([{ id: "b", address: "9 Green St", error: "HTTP 500", old: "geographies" }]);
    expect(calls.filter((c) => c.startsWith("9 Green St"))).toHaveLength(2); // 2 attempts, then give up
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.entries[cacheKey(requestFor(fixtures[0]))].matches).toHaveLength(1); // replaced
    expect(doc.entries[cacheKey(requestFor(fixtures[1]))].matches).toEqual([]); // kept as it was
  });

  it("does not carry a legacy entry into the v2 file when its refresh fails, and says so", async () => {
    const file = tempCachePath();
    const fixtures = [fx("a", "74 E 7th St"), fx("b", "43 W. 9th")];
    writeFileSync(
      file,
      JSON.stringify({ "43 W. 9th, New York, NY": [{ lat: 1, lon: 2, matched: "x", pre: "w" }] }),
    );
    const cache = new FileGeocodeCache({ path: file, readOnly: false });

    const result = await refreshGeocodeCache({
      fixtures,
      cache,
      fetch: mockFetch(new Set(["43 W. 9th"])).fetchFn,
      sleep: mockSleep().sleep,
    });

    expect(result.exitCode).toBe(1);
    expect(result.failed).toEqual([{ id: "b", address: "43 W. 9th", error: "HTTP 500", old: "legacy" }]);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.schema_version).toBe(2);
    expect(Object.keys(doc.entries)).toEqual([cacheKey(requestFor(fixtures[0]))]);
  });

  it("leaves the file byte-for-byte unchanged and exits 1 when every request fails", async () => {
    const file = tempCachePath();
    const original = JSON.stringify({ "74 E 7th St, New York, NY": [{ lat: 1, lon: 2, matched: "x", pre: "e" }] });
    writeFileSync(file, original);
    const cache = new FileGeocodeCache({ path: file, readOnly: false });
    const failing: FetchLike = async () => {
      throw new Error("offline");
    };

    const result = await refreshGeocodeCache({
      fixtures: [fx("a", "74 E 7th St"), fx("b", "9 Green St", "Boston, MA")],
      cache,
      fetch: failing,
      sleep: mockSleep().sleep,
    });

    expect(result).toMatchObject({ replaced: 0, saved: false, exitCode: 1 });
    expect(result.failed.map((f) => f.id)).toEqual(["a", "b"]);
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("stores a parseable zero-match response as a cached no-match", async () => {
    const file = tempCachePath();
    const cache = new FileGeocodeCache({ path: file, readOnly: false });
    const empty: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ result: { addressMatches: [] } }) });

    const result = await refreshGeocodeCache({
      fixtures: [fx("a", "1 Nowhere St")],
      cache,
      fetch: empty,
      sleep: mockSleep().sleep,
    });

    expect(result.exitCode).toBe(0);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.entries["1 NOWHERE ST|NEW YORK|NY|"].matches).toEqual([]);
  });

  it("stops before any request when the existing cache file is unreadable", async () => {
    const file = tempCachePath();
    writeFileSync(file, "{not json");
    const cache = new FileGeocodeCache({ path: file, readOnly: false });
    const { fetchFn, calls } = mockFetch();

    await expect(
      refreshGeocodeCache({ fixtures: [fx("a", "74 E 7th St")], cache, fetch: fetchFn, sleep: mockSleep().sleep }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
