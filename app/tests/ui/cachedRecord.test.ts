// Server-rendered cached records (experience tasks 11.10, 11.11, 11.14; Req 33.1, 33.4, 33.6, 33.9).
// The server path stays inside the caches: `fetch` and the model factory are recorders, the cache is a recorder, and each
// cause of a fallback gives null. Fixture_Mode: the committed geocode cache and the seeded fixture store, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cachedRecord, emptyStore, type CachedRecordDeps } from "../../src/lib/record/cachedRecord";
import { bindCachedRecordDeps } from "../../src/lib/record/cachedRecordDeps";
import { resetFixtureStore } from "../../src/lib/fixtures/bind";
import type { ReaderCache } from "../../src/lib/reader/cache";

const modelFactory = vi.hoisted(() => vi.fn(() => {
  throw new Error("no model client may be built on the server-render path");
}));
vi.mock("../../src/lib/reader/model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/reader/model")>()),
  anthropicClient: modelFactory,
}));

const ENV = { READER_FIXTURES: "1", READER_FIXTURE_WORLD: "main", NODE_ENV: "test" } as const;
const ADDRESS = "74 E 7th St";

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(() => Promise.reject(new Error("no fetch may happen on the server-render path")));
  vi.stubGlobal("fetch", fetchSpy);
  modelFactory.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetFixtureStore();
});

const real = (): CachedRecordDeps => {
  const d = bindCachedRecordDeps(ENV);
  if (d === null) throw new Error("fixture deps did not bind");
  return d;
};

/** The cache with every call recorded, and optional overrides of single reads. */
function recording(cache: ReaderCache, over: Partial<ReaderCache> = {}) {
  const calls: string[] = [];
  const refs: string[] = [];
  const wrapped = new Proxy(cache, {
    get(target, prop: string) {
      const impl = (over as Record<string, unknown>)[prop] ?? (target as unknown as Record<string, unknown>)[prop];
      if (typeof impl !== "function") return impl;
      return (arg: unknown, ...rest: unknown[]) => {
        calls.push(prop);
        for (const r of Array.isArray(arg) ? arg : [arg]) refs.push(`${(r as { ed: string }).ed}|${(r as { file: string }).file}`);
        return (impl as (...a: unknown[]) => unknown).call(target, arg, ...rest);
      };
    },
  }) as ReaderCache;
  return { cache: wrapped, calls, refs };
}

const resolveStub = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("cachedRecord (Req 33.1, 33.4, 33.9)", () => {
  it("builds the found record of the fixture world from the caches alone", async () => {
    const rec = recording(real().cache);
    const out = await cachedRecord("manhattan", ADDRESS, { ...real(), cache: rec.cache });
    expect(out).not.toBeNull();
    expect(["found", "found_unconfirmed"]).toContain(out!.result.outcome);
    expect(out!.resolve.candidates).toHaveLength(1);
    expect(out!.result.matches.length).toBeGreaterThan(0);
  });

  it("constructs no model client, calls no fetch and reads only the documented cache methods", async () => {
    const rec = recording(real().cache);
    const out = await cachedRecord("manhattan", ADDRESS, { ...real(), cache: rec.cache });
    expect(out).not.toBeNull();
    expect(modelFactory).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    // Only the four reads of the Reader_Cache (scan, reading, header, geometry keys); never a put.
    expect(new Set(rec.calls)).toEqual(new Set(["getScans", "getReading", "getHeader", "getGeometry"]));
    expect(rec.calls.some((c) => c.startsWith("put"))).toBe(false);
    // And only for Pages of the district the address resolved to.
    expect([...new Set(rec.refs)].every((r) => r.startsWith("31-533|"))).toBe(true);
  });

  it("hands the reader functions a lookup store that is empty and refuses writes", async () => {
    expect(await emptyStore.get("rd:v1:lk:x")).toBeNull();
    expect(await emptyStore.hgetall("rd:v1:lk:x:n")).toEqual({});
    await expect(emptyStore.set("k", "v")).rejects.toThrow(/read-only/);
    await expect(emptyStore.incrBy("k", 1)).rejects.toThrow(/read-only/);
    await expect(emptyStore.hincrBy("k", "f", 1)).rejects.toThrow(/read-only/);
  });
});

describe("cachedRecord falls back to the client flow with null (Req 33.6)", () => {
  const cand = (ed: string) => ({ ed, quality: "exact", reason: null, basis: "contains", confidence: "high", distance_m: 0, sides: [], geometry: null, notes: [] });

  it("when the address has several candidates", async () => {
    const resolve = resolveStub({ status: "confident", city: "manhattan", candidates: [cand("31-533"), cand("31-534")] });
    expect(await cachedRecord("manhattan", ADDRESS, { ...real(), resolve })).toBeNull();
  });

  it("when the resolver does not answer confident", async () => {
    const resolve = resolveStub({ status: "not_placed", city: "manhattan", candidates: [] });
    expect(await cachedRecord("manhattan", ADDRESS, { ...real(), resolve })).toBeNull();
  });

  it("when the address is not in the Geocode_Cache", async () => {
    expect(await cachedRecord("manhattan", "9999 Nowhere Pl", real())).toBeNull();
  });

  it("when the address has no house number", async () => {
    expect(await cachedRecord("manhattan", "East 7th Street", real())).toBeNull();
  });

  it("when a scan is missing", async () => {
    const d = real();
    const { cache } = recording(d.cache, { getScans: async (pages) => pages.map(() => null) });
    expect(await cachedRecord("manhattan", ADDRESS, { ...d, cache })).toBeNull();
  });

  it("when a reading is missing", async () => {
    const d = real();
    const { cache } = recording(d.cache, { getReading: async () => null });
    expect(await cachedRecord("manhattan", ADDRESS, { ...d, cache })).toBeNull();
  });

  it("when a header is missing", async () => {
    const d = real();
    const { cache } = recording(d.cache, { getHeader: async () => null });
    expect(await cachedRecord("manhattan", ADDRESS, { ...d, cache })).toBeNull();
  });

  it("when the store cannot be read", async () => {
    const d = real();
    const { cache } = recording(d.cache, { getScans: () => Promise.reject(new Error("store down")) });
    expect(await cachedRecord("manhattan", ADDRESS, { ...d, cache })).toBeNull();
    expect(await cachedRecord("manhattan", ADDRESS, { ...d, pageIndex: () => Promise.reject(new Error("no index")) })).toBeNull();
  });

  it("never throws, whatever the resolver does", async () => {
    const resolve = () => Promise.reject(new Error("boom"));
    expect(await cachedRecord("manhattan", ADDRESS, { ...real(), resolve })).toBeNull();
  });
});
