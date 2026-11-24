// Tests for the cost controls (page-reader task 8.1): Price_Table, estimates, env parsing, the Spend_Ledger,
// the Lookup_Caps and the guard wired into the request handlers.
// Mocks only: no network, no model call. The money guard (tests/setup/noAnthropic.ts) stays active.
import { describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import {
  MAX_BUDGET_MICRO,
  costMicro,
  createCostGuard,
  estIn,
  parseBudget,
  parseCap,
  parseLimits,
  readSpend,
  spendKey,
  usageCostMicro,
  worstMicro,
  type CostLimits,
} from "../../src/lib/reader/cost";
import { DEFAULT_MAX_CALLS, DEFAULT_MAX_PAGES } from "../../src/lib/reader/config";
import { handleLookup, handleRead, handleScan, type ReaderDeps } from "../../src/lib/reader/handlers";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { markStop, readCounters, stopFromCounters } from "../../src/lib/reader/lookup";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { anthropicClient, callStructured, type CallInfo } from "../../src/lib/reader/model";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { HEADER_MODEL, HEADER_PROMPT, HEADER_REQUEST, READ_MODEL, SCAN_MODEL } from "../../src/lib/reader/prompts";
import type { LookupResult, LookupStarted, ReadResponse, ScanResponse } from "../../src/lib/reader/types";
import {
  FakeClock,
  SAMPLE_HEADER,
  createMockFetch,
  createMockModel,
  entry,
  headerText,
  readText,
  scanText,
  smallPageJpeg,
  type ModelStep,
} from "./helpers/mocks";

// ---------- pricing and estimates ----------

describe("Price_Table and costMicro", () => {
  it("prices the measured token counts in micro-dollars, rounding up", () => {
    expect(costMicro(SCAN_MODEL, 2700, 900)).toBe(720); // Haiku scan: $0.00072
    expect(costMicro(READ_MODEL, 5550, 2000)).toBe(31_100); // Sonnet read: $0.0311
    expect(costMicro(HEADER_MODEL, 1600, 80)).toBe(200); // Haiku header, estimated tokens
    expect(costMicro(SCAN_MODEL, 1, 1)).toBe(1); // 0.6 micro-dollars rounds up
    expect(costMicro(SCAN_MODEL, 0, 0)).toBe(0);
  });

  it("halves the price for the batch option", () => {
    expect(costMicro(SCAN_MODEL, 2700, 900, true)).toBe(360);
    expect(costMicro(READ_MODEL, 5550, 2000, true)).toBe(15_550);
  });

  it("prices prompt-cache tokens: write at 1.25x the input price, read at 0.1x", () => {
    // Sonnet input is 2 micro-dollars per token: 1,000 plain = 2,000; 1,000 written = 2,500; 1,000 read = 200.
    expect(costMicro(READ_MODEL, 1000, 0)).toBe(2000);
    expect(costMicro(READ_MODEL, 0, 0, false, { write: 1000 })).toBe(2500);
    expect(costMicro(READ_MODEL, 0, 0, false, { read: 1000 })).toBe(200);
    expect(costMicro(READ_MODEL, 1000, 0, false, { write: 1000, read: 1000 })).toBe(4700);
    expect(costMicro(READ_MODEL, 1000, 0, true, { write: 1000, read: 1000 })).toBe(2350);
  });

  it("usageCostMicro includes the cache fields when present and equals costMicro without them", () => {
    expect(usageCostMicro(SCAN_MODEL, { input: 2700, output: 900 })).toBe(720);
    const withCache = usageCostMicro(READ_MODEL, { input: 100, output: 10, cacheWrite: 1000, cacheRead: 5000 });
    expect(withCache).toBe(costMicro(READ_MODEL, 100, 10, false, { write: 1000, read: 5000 }));
    expect(withCache).toBeGreaterThan(usageCostMicro(READ_MODEL, { input: 100, output: 10 }));
  });

  it("refuses to price an unknown model or an unusable token count", () => {
    expect(() => costMicro("claude-unknown", 1, 1)).toThrow(RangeError);
    expect(() => costMicro("toString", 1, 1)).toThrow(RangeError);
    expect(() => costMicro(SCAN_MODEL, Number.NaN, 1)).toThrow(RangeError);
    expect(() => costMicro(SCAN_MODEL, -1, 1)).toThrow(RangeError);
    expect(() => costMicro(SCAN_MODEL, 1, 1, false, { read: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });

  it("estimates the input of a crop from its size and reserves the worst case with a 25% margin", () => {
    expect(estIn(558, 2564)).toBe(2508);
    // ceil(1.25 * 2508) = 3135 input tokens at 0.1 + 16,000 output tokens at 0.5 micro-dollars.
    expect(worstMicro(SCAN_MODEL, 558, 2564, 16_000)).toBe(8314);
    expect(worstMicro(HEADER_MODEL, 1307, 516, 500)).toBeLessThan(500);
    expect(worstMicro(READ_MODEL, 2361, 1590, 8000)).toBeGreaterThan(90_000);
  });

  it("counts the Street_Crop as a further image without a second prompt allowance (Req 4.10)", () => {
    const street = { width: 2505, height: 76 };
    const extra = Math.ceil((2505 * 76) / 750);
    expect(extra).toBe(254);
    expect(estIn(558, 2564, [street])).toBe(estIn(558, 2564) + extra);
    expect(estIn(558, 2564, [])).toBe(estIn(558, 2564));
    expect(worstMicro(SCAN_MODEL, 558, 2564, 16_000, [street])).toBeGreaterThan(worstMicro(SCAN_MODEL, 558, 2564, 16_000));
    // The extra image adds well under 1,000 micro-dollars at Haiku prices, next to the 16,000-token output reserve.
    expect(worstMicro(SCAN_MODEL, 558, 2564, 16_000, [street]) - worstMicro(SCAN_MODEL, 558, 2564, 16_000)).toBeLessThan(1000);
  });

  it("the 43-page, 2-match scenario with 2 header calls adds up to 93,560 micro-dollars", () => {
    const scans = 43 * costMicro(SCAN_MODEL, 2700, 900);
    const reads = 2 * costMicro(READ_MODEL, 5550, 2000);
    const headers = 2 * costMicro(HEADER_MODEL, 1600, 80);
    expect([scans, reads, headers]).toEqual([30_960, 62_200, 400]);
    expect(scans + reads + headers).toBe(93_560);
  });
});

// ---------- environment values ----------

describe("parseBudget, parseCap and parseLimits", () => {
  it("accepts a plain number above 0 and returns micro-dollars", () => {
    expect(parseBudget("5")).toBe(5_000_000);
    expect(parseBudget(" 0.25 ")).toBe(250_000);
    expect(parseBudget(".5")).toBe(500_000);
    expect(parseBudget("1e1")).toBe(10_000_000);
    expect(parseBudget("0.0000019")).toBe(1); // rounded down, never up
  });

  it("returns null (cache-only mode) for unset, empty, invalid, zero, negative or absurd values", () => {
    for (const v of [undefined, null, "", "  ", "abc", "0", "0.0", "-1", "NaN", "Infinity", "0x10", "5 USD", "1,5", "0.0000001", "1e300", "2000000"]) {
      expect(parseBudget(v), String(v)).toBeNull();
    }
    expect(parseBudget("1000000")).toBe(MAX_BUDGET_MICRO);
  });

  it("accepts a cap only as a whole number above 0, else uses the default", () => {
    expect(parseCap("50", 100)).toBe(50);
    expect(parseCap(" 7 ", 100)).toBe(7);
    for (const v of [undefined, null, "", "0", "-3", "1.5", "abc", "1e2", "0x10", "99999999999999999999"]) {
      expect(parseCap(v, 100), String(v)).toBe(100);
    }
  });

  it("parseLimits applies the defaults of 100 pages and 120 calls", () => {
    expect(parseLimits({})).toEqual({ dailyBudgetMicro: null, maxPages: DEFAULT_MAX_PAGES, maxCalls: DEFAULT_MAX_CALLS });
    expect(DEFAULT_MAX_PAGES).toBe(100);
    expect(DEFAULT_MAX_CALLS).toBe(120);
    expect(parseLimits({ dailyBudgetUsd: "2", maxPages: "10", maxCalls: "x" })).toEqual({
      dailyBudgetMicro: 2_000_000,
      maxPages: 10,
      maxCalls: DEFAULT_MAX_CALLS,
    });
  });
});

// ---------- the guard, directly ----------

const LOOKUP = "AAAAAAAAAAAAAAAAAAAAAA";
const DAY = "rd:v1:spend:1970-01-01";

const scanInfo: CallInfo = { kind: "scan", model: SCAN_MODEL, maxTokens: 16_000, imageWidth: 558, imageHeight: 2564 };
const readInfo: CallInfo = { kind: "read", model: READ_MODEL, maxTokens: 8000, imageWidth: 2361, imageHeight: 1590 };
const headerInfo: CallInfo = { kind: "header", model: HEADER_MODEL, maxTokens: 500, imageWidth: 1307, imageHeight: 516 };
const SCAN_WORST = worstMicro(SCAN_MODEL, 558, 2564, 16_000);

const limits = (over: Partial<CostLimits> = {}): CostLimits => ({
  dailyBudgetMicro: 5_000_000,
  maxPages: 100,
  maxCalls: 120,
  ...over,
});

function guardRig(over: Partial<CostLimits> = {}, kv: MemoryKv = new MemoryKv(() => 1_000_000)) {
  const clock = new FakeClock();
  const make = (id = LOOKUP) => createCostGuard({ store: kv, lookupId: id, limits: limits(over), now: clock.now });
  return { kv, clock, guard: make(), make };
}

const spend = async (kv: MemoryKv): Promise<number> => Number((await kv.get(DAY)) ?? 0);

describe("Spend_Ledger", () => {
  it("books the worst case before a call and the actual cost after it", async () => {
    const { kv, guard } = guardRig();
    const a = await guard.admitCall(scanInfo);
    expect(a.ok).toBe(true);
    expect(await spend(kv)).toBe(SCAN_WORST);
    if (a.ok) await guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: { input: 2700, output: 900 }, outcome: "ok" });
    expect(await spend(kv)).toBe(720);
  });

  it("books the actual cost of a call that returned an error or unparseable output, when it reported usage", async () => {
    const { kv, guard } = guardRig();
    const a = await guard.admitCall(scanInfo);
    if (a.ok) await guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: { input: 2700, output: 16_000 }, outcome: "max_tokens" });
    expect(await spend(kv)).toBe(costMicro(SCAN_MODEL, 2700, 16_000));
  });

  it("keeps the worst case booked when the call reported no usage", async () => {
    const { kv, guard } = guardRig();
    const a = await guard.admitCall(scanInfo);
    if (a.ok) await guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: null, outcome: "timeout" });
    expect(await spend(kv)).toBe(SCAN_WORST);
  });

  it("counts prompt-cache tokens at their prices, so spend is not under-counted", async () => {
    const { kv, guard } = guardRig();
    const a = await guard.admitCall(readInfo);
    const usage = { input: 200, output: 1000, cacheWrite: 4000, cacheRead: 8000 };
    if (a.ok) await guard.settle(a.ticket, { kind: "read", model: READ_MODEL, usage, outcome: "ok" });
    const expected = costMicro(READ_MODEL, 200, 1000, false, { write: 4000, read: 8000 });
    expect(await spend(kv)).toBe(expected);
    expect(expected).toBeGreaterThan(costMicro(READ_MODEL, 200, 1000)); // the same call without cache fields
  });

  it("settles on the day it reserved on, even when the call ends after midnight UTC", async () => {
    const kv = new MemoryKv(() => 0);
    const clock = new FakeClock(Date.UTC(2026, 10, 30, 23, 59, 59));
    const guard = createCostGuard({ store: kv, lookupId: LOOKUP, limits: limits(), now: clock.now });
    const a = await guard.admitCall(scanInfo);
    clock.advance(5000);
    expect(spendKey(clock.now())).toBe("rd:v1:spend:2026-12-01");
    if (a.ok) await guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: { input: 2700, output: 900 }, outcome: "ok" });
    expect(await readSpend(kv, Date.UTC(2026, 10, 30, 12))).toBe(720);
    expect(await readSpend(kv, Date.UTC(2026, 11, 1, 12))).toBe(0);
  });

  it("refuses a call that would pass the Daily_Budget, rolls the reservation back and marks the stop", async () => {
    const { kv, guard } = guardRig({ dailyBudgetMicro: SCAN_WORST * 2 - 1 });
    expect((await guard.admitCall(scanInfo)).ok).toBe(true);
    const second = await guard.admitCall(scanInfo);
    expect(second).toEqual({ ok: false, stop: "budget" });
    expect(await spend(kv)).toBe(SCAN_WORST);
    const counters = await readCounters(kv, LOOKUP);
    expect(counters.calls).toBe(1); // the refused call is not counted
    expect(stopFromCounters(counters)).toBe("budget");
  });

  it("allows a call that lands exactly on the Daily_Budget", async () => {
    const { guard } = guardRig({ dailyBudgetMicro: SCAN_WORST });
    expect((await guard.admitCall(scanInfo)).ok).toBe(true);
    expect((await guard.admitCall(scanInfo)).ok).toBe(false);
  });

  it("concurrent reservations cannot jointly overspend", async () => {
    const { kv, make } = guardRig({ dailyBudgetMicro: SCAN_WORST * 3 + 10 });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => make(`${LOOKUP.slice(0, 21)}${i % 10}`).admitCall(scanInfo)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(await spend(kv)).toBe(SCAN_WORST * 3);
  });

  it("a settlement frees budget when the actual cost is below the reservation", async () => {
    const { guard } = guardRig({ dailyBudgetMicro: SCAN_WORST + 800 });
    const a = await guard.admitCall(scanInfo);
    expect((await guard.admitCall(scanInfo)).ok).toBe(false);
    if (a.ok) await guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: { input: 2700, output: 900 }, outcome: "ok" });
    expect((await guard.admitCall(scanInfo)).ok).toBe(true);
  });

  it("ignores a ticket it did not issue and usage it cannot price (the worst case stays)", async () => {
    const { kv, guard } = guardRig();
    await guard.settle(undefined, { kind: "scan", model: SCAN_MODEL, usage: { input: 1, output: 1 }, outcome: "ok" });
    expect(await kv.get(DAY)).toBeNull();
    const a = await guard.admitCall(scanInfo);
    if (a.ok) await guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: { input: Number.NaN, output: 1 }, outcome: "ok" });
    expect(await spend(kv)).toBe(SCAN_WORST);
  });
});

describe("fail closed", () => {
  class LedgerDown extends MemoryKv {
    override async incrBy(): Promise<number> {
      throw new Error("ledger down");
    }
  }
  class AllDown extends MemoryKv {
    override async get(): Promise<string | null> {
      throw new Error("down");
    }
    override async incrBy(): Promise<number> {
      throw new Error("down");
    }
    override async hincrBy(): Promise<number> {
      throw new Error("down");
    }
    override async hgetall(): Promise<Record<string, string>> {
      throw new Error("down");
    }
  }

  it("a ledger error refuses the call, does not count it and marks the budget stop", async () => {
    const kv = new LedgerDown(() => 1_000_000);
    const { guard } = guardRig({}, kv);
    expect(await guard.admitCall(scanInfo)).toEqual({ ok: false, stop: "budget" });
    const counters = await readCounters(kv, LOOKUP);
    expect(counters.calls).toBe(0);
    expect(stopFromCounters(counters)).toBe("budget");
  });

  it("a store that is down refuses everything without throwing", async () => {
    const { guard } = guardRig({}, new AllDown(() => 1_000_000));
    expect(await guard.admitPage({ kind: "scan", ed: "31-1450", file: "a.jpg" })).toBe("budget");
    expect(await guard.admitCall(scanInfo)).toEqual({ ok: false, stop: "budget" });
    await expect(
      guard.settle({ dayKey: DAY, worst: 10, model: SCAN_MODEL }, { kind: "scan", model: SCAN_MODEL, usage: { input: 1, output: 1 }, outcome: "ok" }),
    ).resolves.toBeUndefined();
  });

  it("a settlement that cannot reach the ledger leaves the worst case booked", async () => {
    const kv = new MemoryKv(() => 1_000_000);
    const { guard } = guardRig({}, kv);
    const a = await guard.admitCall(scanInfo);
    kv.incrBy = async () => {
      throw new Error("down");
    };
    if (a.ok) await expect(guard.settle(a.ticket, { kind: "scan", model: SCAN_MODEL, usage: { input: 1, output: 1 }, outcome: "ok" })).resolves.toBeUndefined();
    expect(await spend(kv)).toBe(SCAN_WORST);
  });
});

describe("cache-only mode", () => {
  it("an unset or invalid budget refuses every page and call before anything is booked", async () => {
    for (const raw of [undefined, "", "abc", "0", "-5"]) {
      const kv = new MemoryKv(() => 1_000_000);
      const guard = createCostGuard({
        store: kv,
        lookupId: LOOKUP,
        limits: parseLimits({ dailyBudgetUsd: raw }),
        now: () => 1_000_000,
      });
      expect(await guard.admitPage({ kind: "scan", ed: "31-1450", file: "a.jpg" }), String(raw)).toBe("budget");
      expect(await guard.admitPage({ kind: "read", ed: "31-1450", file: "a.jpg" }), String(raw)).toBe("budget");
      expect(await guard.admitCall(headerInfo)).toEqual({ ok: false, stop: "budget" });
      expect(await kv.get(DAY)).toBeNull();
      const counters = await readCounters(kv, LOOKUP);
      expect(counters.pages).toBe(0);
      expect(counters.calls).toBe(0);
      expect(stopFromCounters(counters)).toBe("budget");
    }
  });
});

describe("Lookup_Caps", () => {
  it("counts each scanned Page once, however many requests ask, and refuses the one past the cap", async () => {
    const { kv, make } = guardRig({ maxPages: 2 });
    const info = (n: number) => ({ kind: "scan" as const, ed: "31-1450", file: `p${n}.jpg` });
    expect(await make().admitPage(info(1))).toBeNull();
    expect(await make().admitPage(info(1))).toBeNull(); // a later request for the same page is free
    expect(await make().admitPage(info(2))).toBeNull();
    expect((await readCounters(kv, LOOKUP)).pages).toBe(2);
    expect(await make().admitPage(info(3))).toBe("cap_pages");
    const counters = await readCounters(kv, LOOKUP);
    expect(counters.pages).toBe(2); // decremented back
    expect(stopFromCounters(counters)).toBe("cap_pages");
    // The refused page was not left half counted: a later try is refused again, not waved through.
    expect(await make().admitPage(info(3))).toBe("cap_pages");
    expect(await make().admitPage(info(1))).toBeNull();
  });

  it("household reads and header calls count calls but never pages", async () => {
    const { kv, guard } = guardRig({ maxPages: 1 });
    expect(await guard.admitPage({ kind: "read", ed: "31-1450", file: "a.jpg" })).toBeNull();
    expect((await guard.admitCall(readInfo)).ok).toBe(true);
    expect((await guard.admitCall(headerInfo)).ok).toBe(true);
    const counters = await readCounters(kv, LOOKUP);
    expect(counters).toMatchObject({ pages: 0, calls: 2 });
  });

  it("refuses the call past the call cap, decrements back and rolls back the ledger reservation", async () => {
    const { kv, guard } = guardRig({ maxCalls: 3 });
    expect((await guard.admitCall(headerInfo)).ok).toBe(true); // a header call uses a call
    expect((await guard.admitCall(scanInfo)).ok).toBe(true);
    expect((await guard.admitCall(scanInfo)).ok).toBe(true);
    const spendBefore = await spend(kv);
    expect(await guard.admitCall(scanInfo)).toEqual({ ok: false, stop: "cap_calls" });
    const counters = await readCounters(kv, LOOKUP);
    expect(counters.calls).toBe(3);
    expect(stopFromCounters(counters)).toBe("cap_calls");
    expect(await spend(kv)).toBe(spendBefore); // nothing reserved for the refused call
  });

  it("caps belong to one lookup: another lookup starts at 0", async () => {
    const { make } = guardRig({ maxCalls: 1 });
    expect((await make("BBBBBBBBBBBBBBBBBBBBBB").admitCall(scanInfo)).ok).toBe(true);
    expect((await make("CCCCCCCCCCCCCCCCCCCCCC").admitCall(scanInfo)).ok).toBe(true);
    expect((await make("BBBBBBBBBBBBBBBBBBBBBB").admitCall(scanInfo)).ok).toBe(false);
  });

  it("the budget wins over a cap in the stop that the lookup reports", async () => {
    const { kv, guard } = guardRig({ maxCalls: 1, dailyBudgetMicro: 10 });
    expect((await guard.admitCall(scanInfo)).ok).toBe(false); // budget (cap not reached yet)
    await markStop(kv, LOOKUP, "cap_calls");
    expect(stopFromCounters(await readCounters(kv, LOOKUP))).toBe("budget");
  });
});

// ---------- usage mapping of the real client (cache fields) ----------

describe("anthropicClient usage with cache fields", () => {
  const fakeSdk = (usage: unknown) => ({
    messages: { create: async () => ({ content: [{ type: "text", text: "{}" }], stop_reason: "end_turn", usage }) },
  });
  const call = (usage: unknown) =>
    callStructured(anthropicClient("k", { sdk: fakeSdk(usage) }), HEADER_REQUEST, [new Uint8Array([1])], 1000);

  it("carries cache-read and cache-write tokens when the API reports them", async () => {
    const r = await call({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 700, cache_creation_input_tokens: 300 });
    expect(r.usage).toEqual({ input: 10, output: 5, cacheRead: 700, cacheWrite: 300 });
  });

  it("leaves the cache fields out when the API does not report them (or reports null)", async () => {
    expect((await call({ input_tokens: 10, output_tokens: 5 })).usage).toStrictEqual({ input: 10, output: 5 });
    const nulls = await call({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: null, cache_creation_input_tokens: null });
    expect(nulls.usage).toStrictEqual({ input: 10, output: 5 });
  });

  it("treats usage with an unreadable cache field as missing, so the worst case is booked", async () => {
    expect((await call({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: "many" })).usage).toBeNull();
  });
});

// ---------- the guard inside the handlers ----------

const ED1 = "31-1450";
const ED2 = "31-1451";
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED1, ED2] };

function makeIndex(spec: Record<string, number>): PageIndex {
  const manhattan: Record<string, unknown> = {};
  for (const [ed, n] of Object.entries(spec)) {
    const files = Array.from({ length: n + 1 }, (_, i) => `${ed}-${String(i + 1).padStart(4, "0")}.jpg`);
    manhattan[ed] = [{ folder: `1950census/${ed}`, prefix: "", files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
}

const jsonPost = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

interface E2eOptions {
  limits?: CostLimits;
  kv?: MemoryKv;
  eds?: Record<string, number>;
  model?: (i: number, req: { model: string; prompt: string }) => ModelStep;
}

async function rig(opts: E2eOptions = {}) {
  const clock = new FakeClock();
  const kv = opts.kv ?? new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const index = makeIndex(opts.eds ?? { [ED1]: 4, [ED2]: 2 });
  const fetcher = createMockFetch(clock, await smallPageJpeg());
  const lim = opts.limits ?? limits();
  const model = createMockModel(
    clock,
    opts.model ??
      ((_i, req): ModelStep =>
        req.prompt === HEADER_PROMPT
          ? { text: headerText(SAMPLE_HEADER), usage: { input: 1600, output: 80 } }
          : req.model === READ_MODEL
          ? { text: readText([{ line: 1 }]), usage: { input: 5550, output: 2000 } }
          : { text: scanText([entry(1, "200")]) }),
  );
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => new Set<string>(),
    cache,
    store: kv,
    model,
    createGuard: (lookupId) => createCostGuard({ store: kv, lookupId, limits: lim, now: clock.now }),
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
  };
  const file = (ed: string, n: number): string => index.pages("manhattan", ed)[n - 1].file;
  return {
    kv,
    cache,
    fetcher,
    model,
    deps,
    file,
    start: async (): Promise<LookupStarted> => (await (await handleLookup(jsonPost(REQUEST), deps)).json()) as LookupStarted,
    scan: async (id: string, ed: string, ns: number[]): Promise<ScanResponse> =>
      (await (await handleScan(jsonPost({ lookup_id: id, pages: ns.map((n) => file(ed, n)) }), deps)).json()) as ScanResponse,
    read: async (id: string, files: string[]): Promise<ReadResponse> =>
      (await (await handleRead(jsonPost({ lookup_id: id, pages: files }), deps)).json()) as ReadResponse,
  };
}

const resultOf = (r: ScanResponse | ReadResponse): LookupResult => r.result as LookupResult;
const NOT_FOUND_PHRASE = "not found on the census pages";

describe("guard wired into scanPage and readPage", () => {
  it("an unset budget is cache-only mode: no fetch, no model call, the budget notice, no family", async () => {
    const r = await rig({ limits: parseLimits({}) });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(r.fetcher.calls).toBe(0);
    expect(r.model.calls).toHaveLength(0);
    expect(body.notices).toEqual(["budget_exhausted"]);
    expect(body.progress.finished).toBe(true);
    const result = resultOf(body);
    expect(result.outcome).toBe("budget_exhausted");
    expect(result.message).not.toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
    expect(result.unchecked_pages.length).toBeGreaterThan(0);
    expect(await r.kv.get(DAY)).toBeNull();
  });

  it("an invalid budget behaves like an unset one", async () => {
    const r = await rig({ limits: parseLimits({ dailyBudgetUsd: "lots" }) });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1]);
    expect(r.model.calls).toHaveLength(0);
    expect(resultOf(body).outcome).toBe("budget_exhausted");
  });

  it("cache-only mode still serves cached scans", async () => {
    const r = await rig({ limits: parseLimits({}) });
    for (const n of [1, 2, 3, 4]) await r.cache.putScan({ ed: ED1, file: r.file(ED1, n) }, { v: 1, entries: [entry(1, n === 1 ? "145" : "200")] });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(r.fetcher.calls).toBe(0);
    expect(resultOf(body).outcome).toBe("found");
    expect(resultOf(body).matches).toHaveLength(1);
  });

  it("a ledger error means no model call and the budget notice", async () => {
    class LedgerDown extends MemoryKv {
      override async incrBy(): Promise<number> {
        throw new Error("ledger down");
      }
    }
    const r = await rig({ kv: new LedgerDown(() => 1_000_000) });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(r.model.calls).toHaveLength(0);
    expect(body.notices).toEqual(["budget_exhausted"]);
    expect(resultOf(body).outcome).toBe("budget_exhausted");
    expect(resultOf(body).message).not.toContain(NOT_FOUND_PHRASE);
  });

  it("a page cap stop with no match gives `incomplete` with a notice naming the cap", async () => {
    const r = await rig({ limits: limits({ maxPages: 2 }) });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(r.model.calls).toHaveLength(2);
    expect(body.notices).toEqual(["cap_pages"]);
    expect(body.progress.finished).toBe(true);
    const result = resultOf(body);
    expect(result.outcome).toBe("incomplete");
    expect(result.message).not.toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
    expect(result.unchecked_pages).toHaveLength(2); // the 2 refused pages of ED1; ED2 is never reached
  });

  it("a call cap stop with no match gives `incomplete` with the `cap_calls` notice", async () => {
    const r = await rig({ limits: limits({ maxCalls: 1 }) });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(r.model.calls).toHaveLength(1);
    expect(body.notices).toEqual(["cap_calls"]);
    expect(resultOf(body).outcome).toBe("incomplete");
  });

  it("a retry counts as a call: a failing scan uses up a small call cap", async () => {
    const r = await rig({ limits: limits({ maxCalls: 2 }), model: () => ({ error: "timeout", usage: null }) });
    const s = await r.start();
    const body = await r.scan(s.lookup_id, ED1, [1, 2]);
    expect(r.model.calls).toHaveLength(2);
    expect(body.notices).toEqual(["cap_calls"]);
    expect(resultOf(body).outcome).toBe("incomplete");
  });

  it("books the measured scan cost in the ledger, and the stop survives into the next request", async () => {
    const r = await rig({ limits: limits({ maxPages: 2 }) });
    const s = await r.start();
    await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(Number(await r.kv.get(DAY))).toBe(2 * 720);
    const again = await r.scan(s.lookup_id, ED1, [3, 4]);
    expect(r.model.calls).toHaveLength(2); // the refused pages are not tried again
    expect(again.notices).toEqual(["cap_pages"]);
  });

  it("reading a matched page books the household read and the header, counts 2 calls and no page", async () => {
    const r = await rig();
    for (const n of [2, 3, 4]) await r.cache.putScan({ ed: ED1, file: r.file(ED1, n) }, { v: 1, entries: [entry(1, "200")] });
    await r.cache.putScan({ ed: ED1, file: r.file(ED1, 1) }, { v: 1, entries: [entry(1, "145")] });
    const s = await r.start();
    const scanned = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(scanned.read_plan).toEqual([r.file(ED1, 1)]);
    const read = await r.read(s.lookup_id, [r.file(ED1, 1)]);
    expect(read.notices).toEqual([]);
    expect(resultOf(read).matches[0].segments[0].persons).toHaveLength(1);
    expect(resultOf(read).matches[0].segments[0].header).not.toBeNull();
    expect(Number(await r.kv.get(DAY))).toBe(31_100 + 200);
    expect(await readCounters(r.kv, s.lookup_id)).toMatchObject({ pages: 0, calls: 2 });
  });

  it("an exhausted budget refuses the household read, says so, and returns no person", async () => {
    // Too small for any reservation (a header call on the small test page reserves about 330 micro-dollars).
    const r = await rig({ limits: limits({ dailyBudgetMicro: 200 }) });
    for (const n of [2, 3, 4]) await r.cache.putScan({ ed: ED1, file: r.file(ED1, n) }, { v: 1, entries: [entry(1, "200")] });
    await r.cache.putScan({ ed: ED1, file: r.file(ED1, 1) }, { v: 1, entries: [entry(1, "145")] });
    const s = await r.start();
    await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    const read = await r.read(s.lookup_id, [r.file(ED1, 1)]);
    expect(r.model.calls).toHaveLength(0);
    expect(read.notices).toEqual(["budget_exhausted"]);
    expect(read.remaining).toEqual([]);
    const seg = resultOf(read).matches[0].segments[0];
    expect(seg.persons).toEqual([]);
    expect(seg.header).toBeNull();
    expect(resultOf(read).outcome).toBe("found"); // the match itself is real; only the reading is missing
  });

  it("a page cap stop does not block household reads of the pages already matched", async () => {
    const r = await rig({ limits: limits({ maxPages: 1 }) });
    await r.cache.putScan({ ed: ED1, file: r.file(ED1, 1) }, { v: 1, entries: [entry(1, "145")] });
    const s = await r.start();
    const scanned = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]); // page 1 cached; page 2 uses the 1 allowed page; 3-4 refused
    expect(scanned.notices).toEqual(["cap_pages"]);
    expect(scanned.read_plan).toEqual([r.file(ED1, 1)]);
    const read = await r.read(s.lookup_id, [r.file(ED1, 1)]);
    expect(resultOf(read).matches[0].segments[0].persons).toHaveLength(1);
    expect(read.remaining).toEqual([]);
    expect(read.notices).toEqual(["cap_pages"]);
  });
});
