// Tests for the New_Lookup limit (experience task 9.7; Req 29.1, 29.3, 29.7) through `handleLookup`.
// Memory store only: no network, no model call. The money guard stays active.
import { describe, expect, it } from "vitest";
import { createReaderCache, type PageRef } from "../../src/lib/reader/cache";
import { handleLookup, type ReaderDeps } from "../../src/lib/reader/handlers";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { NEW_LOOKUP_LIMIT } from "../../src/lib/reader/lookupLimit";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex } from "../../src/lib/reader/pageIndex";
import type { LookupStarted } from "../../src/lib/reader/types";
import { FakeClock, SAMPLE_HEADER, createMockFetch, createMockModel, createRecordingGuard, entry, fullPerson, smallPageJpeg } from "./helpers/mocks";

const ED_CACHED = "31-1450"; // seeded: scans, reading and header on every page the plan needs
const ED_NEW = "31-1451"; // never seeded: every lookup of it is a New_Lookup
const SECRET = "test-only-not-a-real-secret";

const index = parsePageIndex(
  JSON.stringify({
    schema_version: 1,
    cities: {
      boston: {},
      manhattan: Object.fromEntries(
        [ED_CACHED, ED_NEW].map((ed) => [
          ed,
          [{ folder: `1950census/${ed}`, prefix: "", files: [1, 2, 3, 4].map((i) => `${ed}-${String(i).padStart(4, "0")}.jpg`) }],
        ]),
      ),
    },
  }),
);

class SpyKv extends MemoryKv {
  writes: string[] = [];
  override async set(key: string, value: string, ttl?: number): Promise<void> {
    this.writes.push(`set ${key}`);
    return super.set(key, value, ttl);
  }
  override async incrBy(key: string, by: number, ttl?: number): Promise<number> {
    this.writes.push(`incrBy ${key}`);
    return super.incrBy(key, by, ttl);
  }
}

const post = (eds: string[], ip: string): Request =>
  new Request("https://example.test/api/reader/lookup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify({ house_number: "145", street: "W 61st St", city: "manhattan", eds }),
  });

async function rig() {
  const clock = new FakeClock();
  const kv = new SpyKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const fetcher = createMockFetch(clock, await smallPageJpeg(), []);
  const model = createMockModel(clock, () => ({ text: "{}" }));
  let n = 0;
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => new Set<string>(),
    cache,
    store: kv,
    model,
    createGuard: () => createRecordingGuard(),
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
    secret: SECRET,
    randomId: () => `lookup-id-${String(++n).padStart(12, "0")}`,
  };
  // ED_CACHED: house 145 on page 1, misses elsewhere, with a cached reading and header for page 1.
  const ref = (i: number): PageRef => ({ ed: ED_CACHED, file: `${ED_CACHED}-${String(i).padStart(4, "0")}.jpg` });
  await cache.putScan(ref(1), { v: 1, entries: [entry(1, "145")] });
  for (const i of [2, 3, 4]) await cache.putScan(ref(i), { v: 1, entries: [entry(1, "200")] });
  await cache.putReading(ref(1), { v: 1, persons: [fullPerson({ line: 1 })] });
  await cache.putHeader(ref(1), { v: 1, ...SAMPLE_HEADER });
  return { kv, fetcher, model, deps };
}
type Rig = Awaited<ReturnType<typeof rig>>;

const newLookup = (r: Rig, ip: string) => handleLookup(post([ED_NEW], ip), r.deps);
const cachedLookup = (r: Rig, ip: string) => handleLookup(post([ED_CACHED], ip), r.deps);
async function use(r: Rig, ip: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) expect((await newLookup(r, ip)).status).toBe(200);
}

describe("New_Lookup limit through handleLookup", () => {
  it("admits the 10th New_Lookup of a Client_Key and limits the 11th with 429 rate_limited", async () => {
    const r = await rig();
    await use(r, "203.0.113.1", NEW_LOOKUP_LIMIT);
    const res = await newLookup(r, "203.0.113.1");
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { error: string }).error).toBe("rate_limited");
  });

  it("leaves no stored Lookup, no fetch and no model call on a 429", async () => {
    const r = await rig();
    await use(r, "203.0.113.1", NEW_LOOKUP_LIMIT);
    const writes = [...r.kv.writes];
    const res = await newLookup(r, "203.0.113.1");
    expect(res.status).toBe(429);
    // Only the counter moves (the attempt is counted, then refunded); nothing else is stored.
    expect(r.kv.writes.slice(writes.length).every((w) => w.startsWith("incrBy rd:v1:rl:lookup:"))).toBe(true);
    expect(r.kv.writes.filter((w) => w.startsWith("set "))).toEqual(writes.filter((w) => w.startsWith("set ")));
    expect(r.fetcher.calls).toBe(0);
    expect(r.model.calls).toHaveLength(0);
  });

  it("does not let two simultaneous requests at the limit both pass", async () => {
    const r = await rig();
    await use(r, "203.0.113.1", NEW_LOOKUP_LIMIT - 1); // one slot left
    const statuses = (await Promise.all([newLookup(r, "203.0.113.1"), newLookup(r, "203.0.113.1")])).map((x) => x.status).sort();
    expect(statuses).toEqual([200, 429]);
    // The refused attempt was refunded: the next one is refused, not counted twice.
    expect((await newLookup(r, "203.0.113.1")).status).toBe(429);
  });

  it("lets exactly the limit through when many requests arrive at once", async () => {
    const r = await rig();
    const res = await Promise.all(Array.from({ length: NEW_LOOKUP_LIMIT + 5 }, () => newLookup(r, "203.0.113.9")));
    expect(res.filter((x) => x.status === 200)).toHaveLength(NEW_LOOKUP_LIMIT);
    expect(res.filter((x) => x.status === 429)).toHaveLength(5);
  });

  it("still serves a Cache_Served_Lookup after the limit, without counting it", async () => {
    const r = await rig();
    await use(r, "203.0.113.1", NEW_LOOKUP_LIMIT);
    expect((await newLookup(r, "203.0.113.1")).status).toBe(429);
    const before = r.kv.writes.filter((w) => w.startsWith("incrBy")).length;
    for (let i = 0; i < 2; i++) {
      const res = await cachedLookup(r, "203.0.113.1");
      expect(res.status).toBe(200);
      expect(((await res.json()) as LookupStarted).lookup_id).toMatch(/^lookup-id-/);
    }
    expect(r.kv.writes.filter((w) => w.startsWith("incrBy")).length).toBe(before);
    expect(r.fetcher.calls).toBe(0);
    expect(r.model.calls).toHaveLength(0);
  });

  it("does not limit a second Client_Key", async () => {
    const r = await rig();
    await use(r, "203.0.113.1", NEW_LOOKUP_LIMIT);
    expect((await newLookup(r, "203.0.113.1")).status).toBe(429);
    expect((await newLookup(r, "203.0.113.2")).status).toBe(200);
  });
});
