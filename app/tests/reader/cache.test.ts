import { describe, expect, it } from "vitest";
import {
  createReaderCache,
  readKey,
  scanKey,
  type CacheLogEvent,
  type KvStore,
} from "../../src/lib/reader/cache";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import type { HouseholdReading, PageScan, PersonRecord } from "../../src/lib/reader/types";

const PAGE = { ed: "31-1450", file: "4380230_00123.jpg" };

const scan: PageScan = {
  v: 1,
  entries: [
    { line: 1, house_number: "145", unit: "", street: "W 61 St", confidence: "high" },
    { line: 5, house_number: "", unit: "3 Fl", street: "W 61 St", confidence: "low" },
  ],
};

function person(over: Partial<PersonRecord> = {}): PersonRecord {
  return {
    line: 1,
    surname: "Quigley",
    given_name: "Richard",
    surname_from_ditto: false,
    relationship: "Head",
    sex: "M",
    age_as_written: "41",
    birthplace: "Massachusetts",
    occupation: "Painter",
    industry: "Candy factory",
    legibility: "clear",
    ...over,
  };
}
const reading: HouseholdReading = { v: 1, persons: [person({ line: 2 }), person({ line: 3, surname: "Ameila" })] };

function setup() {
  const kv = new MemoryKv();
  const events: CacheLogEvent[] = [];
  const cache = createReaderCache(kv, { event: (e) => events.push(e) });
  return { kv, cache, events };
}

describe("cache keys (Req 10.1, 10.4)", () => {
  it("start with rd:v1: and never with geo:", () => {
    expect(scanKey(PAGE)).toMatch(/^rd:v1:scan:/);
    expect(readKey(PAGE)).toMatch(/^rd:v1:read:/);
    expect(scanKey(PAGE).startsWith("geo:")).toBe(false);
  });

  it("percent-encode the file name so `:`, `/` and `%` cannot blur components", () => {
    const k = scanKey({ ed: "31-1450", file: "a:b/c%d.jpg" });
    expect(k.endsWith(":31-1450:a%3Ab%2Fc%25d.jpg")).toBe(true);
    expect(scanKey({ ed: "x", file: "a:b" })).not.toBe(scanKey({ ed: "x:a", file: "b" }));
  });

  it("change when the ED, file, model or Prompt_Version changes", () => {
    const base = scanKey(PAGE);
    expect(scanKey({ ...PAGE, ed: "31-1451" })).not.toBe(base);
    expect(scanKey({ ...PAGE, file: "other.jpg" })).not.toBe(base);
    expect(scanKey(PAGE, "other-model")).not.toBe(base);
    expect(scanKey(PAGE, undefined, "scan-next")).not.toBe(base);
    expect(readKey(PAGE)).not.toBe(scanKey(PAGE));
  });
});

describe("ReaderCache round trip", () => {
  it("stores and returns a Page_Scan, including a zero-entry scan", async () => {
    const { cache } = setup();
    expect(await cache.getScan(PAGE)).toBeNull();
    await cache.putScan(PAGE, scan);
    expect(await cache.getScan(PAGE)).toEqual(scan);
    const empty: PageScan = { v: 1, entries: [] };
    await cache.putScan({ ed: "31-1450", file: "empty.jpg" }, empty);
    expect(await cache.getScan({ ed: "31-1450", file: "empty.jpg" })).toEqual(empty);
  });

  it("stores and returns a Household_Reading with values as written", async () => {
    const { cache } = setup();
    await cache.putReading(PAGE, reading);
    expect(await cache.getReading(PAGE)).toEqual(reading);
  });

  it("getScans returns hits and misses in request order", async () => {
    const { cache } = setup();
    const a = { ed: "1-1", file: "a.jpg" };
    const b = { ed: "1-1", file: "b.jpg" };
    const c = { ed: "1-1", file: "c.jpg" };
    await cache.putScan(a, scan);
    await cache.putScan(c, { v: 1, entries: [] });
    expect(await cache.getScans([a, b, c])).toEqual([scan, null, { v: 1, entries: [] }]);
    expect(await cache.getScans([])).toEqual([]);
  });

  it("stores no expiry (Req 10.2)", async () => {
    let now = 0;
    const kv = new MemoryKv(() => now);
    const cache = createReaderCache(kv, { event: () => {} });
    await cache.putScan(PAGE, scan);
    now += 400 * 24 * 3600 * 1000;
    expect(await cache.getScan(PAGE)).toEqual(scan);
  });
});

describe("invalid or unreadable values are misses and get replaced (Req 10.7, 10.9, 7.13)", () => {
  const badScans: [string, string][] = [
    ["malformed JSON", "{not json"],
    ["wrong kind", JSON.stringify({ kind: "reading", v: 1, entries: [] })],
    ["wrong version", JSON.stringify({ kind: "scan", v: 2, entries: [] })],
    ["extra top-level key", JSON.stringify({ kind: "scan", v: 1, entries: [], note: "x" })],
    ["entries not an array", JSON.stringify({ kind: "scan", v: 1, entries: {} })],
    [
      "wrong-typed field",
      JSON.stringify({
        kind: "scan",
        v: 1,
        entries: [{ line: 1, house_number: 145, unit: "", street: "W 61 St", confidence: "high" }],
      }),
    ],
    [
      "line out of range",
      JSON.stringify({
        kind: "scan",
        v: 1,
        entries: [{ line: 31, house_number: "1", unit: "", street: "", confidence: "high" }],
      }),
    ],
    [
      "extra entry key",
      JSON.stringify({
        kind: "scan",
        v: 1,
        entries: [{ line: 1, house_number: "1", unit: "", street: "", confidence: "high", x: 1 }],
      }),
    ],
  ];

  it.each(badScans)("a stored scan with %s is a miss, and the next valid scan replaces it", async (_name, raw) => {
    const { kv, cache } = setup();
    await kv.set(scanKey(PAGE), raw);
    expect(await cache.getScan(PAGE)).toBeNull();
    expect(await cache.getScans([PAGE])).toEqual([null]);
    await cache.putScan(PAGE, scan);
    expect(await cache.getScan(PAGE)).toEqual(scan);
  });

  const stored = (persons: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ kind: "reading", v: 1, persons, ...extra });
  const badReadings: [string, string][] = [
    ["malformed JSON", "[1,"],
    ["wrong kind", JSON.stringify({ kind: "scan", v: 1, persons: [] })],
    ["legibility `unknown`", stored([{ ...person(), legibility: "unknown" }])],
    ["a wrong-typed field (not repaired from the cache)", stored([{ ...person(), age_as_written: 41 }])],
    ["a missing field", stored([(({ sex: _s, ...rest }) => rest)(person())])],
    ["an extra person key", stored([{ ...person(), note: "x" }])],
    ["a line out of range", stored([person({ line: 31 })])],
    ["a repeated line", stored([person({ line: 2 }), person({ line: 2 })])],
    ["unsorted lines", stored([person({ line: 3 }), person({ line: 2 })])],
    ["an extra top-level key", stored([], { note: "x" })],
  ];

  it.each(badReadings)("a stored reading with %s is a miss, and the next valid reading replaces it", async (_name, raw) => {
    const { kv, cache } = setup();
    await kv.set(readKey(PAGE), raw);
    expect(await cache.getReading(PAGE)).toBeNull();
    await cache.putReading(PAGE, reading);
    expect(await cache.getReading(PAGE)).toEqual(reading);
  });

  it("a store that throws on read is a miss and the caller continues", async () => {
    const failing: KvStore = {
      get: () => Promise.reject(new Error("down")),
      mget: () => Promise.reject(new Error("down")),
      set: () => Promise.reject(new Error("down")),
      incrBy: () => Promise.reject(new Error("down")),
      hincrBy: () => Promise.reject(new Error("down")),
      hgetall: () => Promise.reject(new Error("down")),
    };
    const cache = createReaderCache(failing, { event: () => {} });
    expect(await cache.getScan(PAGE)).toBeNull();
    expect(await cache.getReading(PAGE)).toBeNull();
    expect(await cache.getScans([PAGE, { ed: "1-1", file: "b.jpg" }])).toEqual([null, null]);
  });
});

describe("puts never throw and log only the key (Req 10.8)", () => {
  it("a failing write logs the key and no value, and does not throw", async () => {
    const kv = new MemoryKv();
    kv.set = () => Promise.reject(new Error("boom Quigley 145 W 61 St"));
    const events: CacheLogEvent[] = [];
    const cache = createReaderCache(kv, { event: (e) => events.push(e) });
    await expect(cache.putReading(PAGE, reading)).resolves.toBeUndefined();
    await expect(cache.putScan(PAGE, scan)).resolves.toBeUndefined();
    expect(events).toEqual([
      { code: "cache_write_failed", key: readKey(PAGE) },
      { code: "cache_write_failed", key: scanKey(PAGE) },
    ]);
    const logged = JSON.stringify(events);
    for (const secret of ["Quigley", "Ameila", "Painter", "W 61 St", "boom"]) expect(logged).not.toContain(secret);
    expect(events.every((e) => Object.keys(e).sort().join() === "code,key")).toBe(true);
  });

  it("refuses to store a reading that holds legibility `unknown`, logging the key only", async () => {
    const { kv, cache, events } = setup();
    const bad = { v: 1, persons: [{ ...person(), legibility: "unknown" }] } as unknown as HouseholdReading;
    await cache.putReading(PAGE, bad);
    expect(await kv.get(readKey(PAGE))).toBeNull();
    expect(events).toEqual([{ code: "cache_value_rejected", key: readKey(PAGE) }]);
  });
});

describe("MemoryKv", () => {
  it("get, mget and set round trip, and a missing key is null", async () => {
    const kv = new MemoryKv();
    await kv.set("a", "1");
    expect(await kv.get("a")).toBe("1");
    expect(await kv.get("zzz")).toBeNull();
    expect(await kv.mget(["a", "zzz", "a"])).toEqual(["1", null, "1"]);
  });

  it("set with a TTL expires on the fake clock, and a plain set clears the TTL", async () => {
    let now = 1_000;
    const kv = new MemoryKv(() => now);
    await kv.set("t", "v", 10);
    now += 9_999;
    expect(await kv.get("t")).toBe("v");
    now += 1;
    expect(await kv.get("t")).toBeNull();
    await kv.set("u", "v", 10);
    await kv.set("u", "w");
    now += 1_000_000;
    expect(await kv.get("u")).toBe("w");
  });

  it("incrBy adds, starts from 0, applies the TTL and rejects a non-integer value", async () => {
    let now = 0;
    const kv = new MemoryKv(() => now);
    expect(await kv.incrBy("n", 5, 60)).toBe(5);
    expect(await kv.incrBy("n", -2)).toBe(3);
    expect(await kv.get("n")).toBe("3");
    now += 60_001;
    expect(await kv.get("n")).toBeNull();
    await kv.set("s", "abc");
    await expect(kv.incrBy("s", 1)).rejects.toThrow();
    await expect(kv.incrBy("n", 1.5)).rejects.toThrow();
  });

  it("hincrBy and hgetall keep one counter per field", async () => {
    const kv = new MemoryKv();
    expect(await kv.hgetall("h")).toEqual({});
    expect(await kv.hincrBy("h", "pages", 1, 100)).toBe(1);
    expect(await kv.hincrBy("h", "pages", 1)).toBe(2);
    expect(await kv.hincrBy("h", "calls", 3)).toBe(3);
    expect(await kv.hincrBy("h", "calls", -1)).toBe(2);
    expect(await kv.hgetall("h")).toEqual({ pages: "2", calls: "2" });
    await kv.set("str", "x");
    await expect(kv.hincrBy("str", "f", 1)).rejects.toThrow();
    await expect(kv.hgetall("str")).rejects.toThrow();
  });
});
