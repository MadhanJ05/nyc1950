import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileCacheError, FileGeocodeCache } from "../../src/lib/resolver/cache/file";
import { MemoryGeocodeCache } from "../../src/lib/resolver/cache/memory";
import {
  cacheKey,
  isGeographiesEntry,
  type GeographiesEntry,
} from "../../src/lib/resolver/geocodeCache";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");

function tempDir(prefix: string): string {
  mkdirSync(tmpBase, { recursive: true });
  return mkdtempSync(path.join(tmpBase, prefix));
}

function sampleEntry(street = "74 E 7th St"): GeographiesEntry {
  return {
    kind: "geographies",
    v: 1,
    request: { street, city: "New York", state: "NY", zip: null },
    matches: [
      {
        matched: "74 E 7TH ST, NEW YORK, NY, 10003",
        zip: "10003",
        pre: "e",
        lat: 40.727296,
        lon: -73.986638,
        side_point: { lat: 40.727511, lon: -73.986102 },
        tiger_side: "L",
        tiger_line_id: "59659432",
        block_geoid: "360610038001002",
      },
    ],
  };
}

const LEGACY_FILE = JSON.stringify({
  "74 E 7th St, New York, NY": [
    { lat: 40.7273, lon: -73.9866, matched: "74 E 7TH ST, NEW YORK, NY, 10003", pre: "e" },
  ],
});

describe("cacheKey", () => {
  it("upper-cases, collapses whitespace and leaves nulls empty", () => {
    expect(cacheKey({ street: "74 E 7th St", city: "New York", state: "NY", zip: null })).toBe(
      "74 E 7TH ST|NEW YORK|NY|",
    );
    expect(cacheKey({ street: "  74  e   7th st ", city: " new  york", state: "ny", zip: "10003" })).toBe(
      "74 E 7TH ST|NEW YORK|NY|10003",
    );
    expect(cacheKey({ street: "1 Main", city: null, state: "MA", zip: "02101" })).toBe("1 MAIN||MA|02101");
  });
});

describe("isGeographiesEntry", () => {
  it("accepts a valid entry and a cached no-match, rejects the legacy shape", () => {
    expect(isGeographiesEntry(sampleEntry())).toBe(true);
    expect(isGeographiesEntry({ ...sampleEntry(), matches: [] })).toBe(true);
    expect(isGeographiesEntry([{ lat: 1, lon: 2, matched: "x", pre: "" }])).toBe(false);
    expect(isGeographiesEntry({ ...sampleEntry(), v: 2 })).toBe(false);
    expect(isGeographiesEntry(null)).toBe(false);
  });
});

describe("MemoryGeocodeCache", () => {
  it("returns null on a miss and the stored entry after put", async () => {
    const c = new MemoryGeocodeCache();
    expect(await c.get("k")).toBeNull();
    await c.put("k", sampleEntry());
    expect(await c.get("k")).toEqual(sampleEntry());
  });

  it("is not affected by later mutation of the stored entry", async () => {
    const c = new MemoryGeocodeCache();
    const e = sampleEntry();
    await c.put("k", e);
    e.matches[0].lat = 0;
    expect((await c.get("k"))!.matches[0].lat).toBe(40.727296);
  });
});

describe("FileGeocodeCache", () => {
  it("reads a v2 file once and serves entries read-only by default", async () => {
    const dir = tempDir("cache-ro-");
    const file = path.join(dir, "geocode_cache.json");
    const key = cacheKey(sampleEntry().request);
    writeFileSync(file, JSON.stringify({ schema_version: 2, entries: { [key]: sampleEntry() } }));
    const c = new FileGeocodeCache({ path: file });
    expect(c.readOnly).toBe(true);
    expect(await c.get(key)).toEqual(sampleEntry());
    expect(await c.get("MISSING|||")).toBeNull();
    expect(await c.shapeOf(key)).toBe("geographies");
    expect(await c.shapeOf("MISSING|||")).toBe("missing");

    // The file is read once: later changes on disk are not seen.
    writeFileSync(file, JSON.stringify({ schema_version: 2, entries: {} }));
    expect(await c.get(key)).toEqual(sampleEntry());
  });

  it("throws on put and save in read-only mode and leaves the file unchanged", async () => {
    const dir = tempDir("cache-ro-put-");
    const file = path.join(dir, "geocode_cache.json");
    const before = JSON.stringify({ schema_version: 2, entries: {} });
    writeFileSync(file, before);
    const c = new FileGeocodeCache({ path: file, readOnly: true });
    await expect(c.put("k", sampleEntry())).rejects.toThrow(FileCacheError);
    await expect(c.save()).rejects.toThrow(FileCacheError);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("round-trips in writable mode with sorted keys, LF and schema_version 2", async () => {
    const dir = tempDir("cache-rw-");
    const file = path.join(dir, "nested", "geocode_cache.json");
    const w = new FileGeocodeCache({ path: file, readOnly: false });
    await w.put("B|X|NY|", sampleEntry("2 B St"));
    await w.put("A|X|NY|", sampleEntry("1 A St"));
    await w.save();

    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("\r");
    expect(text.endsWith("}\n")).toBe(true);
    const parsed = JSON.parse(text) as { schema_version: number; entries: Record<string, unknown> };
    expect(parsed.schema_version).toBe(2);
    expect(Object.keys(parsed.entries)).toEqual(["A|X|NY|", "B|X|NY|"]);
    expect(text.indexOf("A|X|NY|")).toBeLessThan(text.indexOf("B|X|NY|"));

    const r = new FileGeocodeCache({ path: file });
    expect(await r.get("A|X|NY|")).toEqual(sampleEntry("1 A St"));
    expect(await r.get("B|X|NY|")).toEqual(sampleEntry("2 B St"));

    // Saving again without changes gives identical bytes.
    const w2 = new FileGeocodeCache({ path: file, readOnly: false });
    await w2.save();
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("writable mode starts empty when the file does not exist; read-only throws", async () => {
    const dir = tempDir("cache-missing-");
    const file = path.join(dir, "none.json");
    expect(await new FileGeocodeCache({ path: file, readOnly: false }).get("k")).toBeNull();
    await expect(new FileGeocodeCache({ path: file }).get("k")).rejects.toThrow(FileCacheError);
  });

  it("reports a non-geographies entry (legacy shape) as such and returns null from get", async () => {
    const dir = tempDir("cache-legacy-");
    const file = path.join(dir, "geocode_cache.json");
    writeFileSync(file, LEGACY_FILE);
    const c = new FileGeocodeCache({ path: file });
    const legacyKey = "74 E 7th St, New York, NY";
    expect(await c.get(legacyKey)).toBeNull();
    expect(await c.shapeOf(legacyKey)).toBe("not_geographies");
    expect(await c.shapeOf("74 E 7TH ST|NEW YORK|NY|")).toBe("missing");
  });

  it("reports a malformed entry inside a v2 file as not_geographies", async () => {
    const dir = tempDir("cache-badentry-");
    const file = path.join(dir, "geocode_cache.json");
    writeFileSync(
      file,
      JSON.stringify({ schema_version: 2, entries: { "K|||": { kind: "geographies", v: 1, matches: "x" } } }),
    );
    const c = new FileGeocodeCache({ path: file });
    expect(await c.get("K|||")).toBeNull();
    expect(await c.shapeOf("K|||")).toBe("not_geographies");
  });

  it("rejects invalid JSON and unknown schema versions, then retries the read", async () => {
    const dir = tempDir("cache-badfile-");
    const file = path.join(dir, "geocode_cache.json");
    writeFileSync(file, "{not json");
    const c = new FileGeocodeCache({ path: file });
    await expect(c.get("k")).rejects.toThrow(FileCacheError);

    writeFileSync(file, JSON.stringify({ schema_version: 3, entries: {} }));
    await expect(c.get("k")).rejects.toThrow(/schema_version/);

    writeFileSync(file, JSON.stringify({ schema_version: 2, entries: {} }));
    expect(await c.get("k")).toBeNull();
  });

  it("refuses to put an invalid entry", async () => {
    const dir = tempDir("cache-badput-");
    const c = new FileGeocodeCache({ path: path.join(dir, "c.json"), readOnly: false });
    await expect(c.put("k", { kind: "geographies" } as unknown as GeographiesEntry)).rejects.toThrow(
      FileCacheError,
    );
  });
});
