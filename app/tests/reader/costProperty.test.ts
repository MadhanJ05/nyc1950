// Property 27: Spend accounting never exceeds the Daily_Budget.
// Validates: Requirements 4.3, 11.1, 11.2, 11.3, 11.4
// Subject: app/src/lib/reader/cost.ts (createCostGuard, Spend_Ledger) on MemoryKv. No network, no model call:
// the guard only does arithmetic on a store, and the money guard of the test setup stays active.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { KvStore } from "../../src/lib/reader/cache";
import {
  type CostLimits,
  costMicro,
  createCostGuard,
  estIn,
  readSpend,
  spendKey,
  usageCostMicro,
  worstMicro,
} from "../../src/lib/reader/cost";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { readCounters } from "../../src/lib/reader/lookup";
import type { CallGuard, ModelUsage } from "../../src/lib/reader/model";
import { HEADER_MODEL, READ_MODEL, SCAN_MODEL } from "../../src/lib/reader/prompts";

const RUNS = { numRuns: 150 };

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = [Date.UTC(2026, 10, 24, 12), Date.UTC(2026, 10, 24, 12) + DAY_MS]; // two UTC days
const HUGE_CAPS = { maxPages: 1_000_000, maxCalls: 1_000_000 };

// ---------- generators ----------

/** Spec of one model call: what is asked of the guard and what the call later reports. */
interface CallSpec {
  lookup: number;
  kind: "scan" | "read" | "header";
  model: string;
  w: number;
  h: number;
  maxTokens: number;
  usageMode: "none" | "plain" | "cache";
  u: number[];
  day: 0 | 1;
  pre: number;
  mid: number;
}

const callArb: fc.Arbitrary<CallSpec> = fc.record({
  lookup: fc.integer({ min: 0, max: 2 }),
  kind: fc.constantFrom("scan", "read", "header"),
  model: fc.constantFrom(SCAN_MODEL, READ_MODEL, HEADER_MODEL),
  w: fc.integer({ min: 50, max: 3000 }),
  h: fc.integer({ min: 50, max: 3000 }),
  maxTokens: fc.integer({ min: 1, max: 16000 }),
  usageMode: fc.constantFrom("none", "plain", "cache"),
  u: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 4, maxLength: 4 }),
  day: fc.constantFrom(0, 1),
  pre: fc.integer({ min: 0, max: 4 }),
  mid: fc.integer({ min: 0, max: 4 }),
}) as fc.Arbitrary<CallSpec>;

const callsArb = fc.array(callArb, { minLength: 1, maxLength: 40 });

/** Budgets from "fits almost nothing" to "fits everything", in micro-dollars (a Haiku scan reserves ~8,400). */
const budgetArb = fc.oneof(
  fc.integer({ min: 1, max: 30_000 }),
  fc.integer({ min: 1, max: 400_000 }),
  fc.integer({ min: 1, max: 5_000_000 }),
);

const worstOf = (s: CallSpec): number => worstMicro(s.model, s.w, s.h, s.maxTokens);

/**
 * Usage a call could really report. Each input-side count is at most a third of the reserved input and the
 * output is at most `maxTokens`, so the actual cost never exceeds the reservation (the API enforces
 * `max_tokens`, and the 25% factor covers the input estimate). Null models a timeout.
 */
function usageOf(s: CallSpec): ModelUsage | null {
  if (s.usageMode === "none") return null;
  const wi = Math.ceil((estIn(s.w, s.h) * 125) / 100);
  const part = (x: number): number => Math.floor((x * wi) / 3);
  const usage: ModelUsage = { input: part(s.u[0]), output: Math.floor(s.u[1] * s.maxTokens) };
  if (s.usageMode === "cache") {
    usage.cacheRead = part(s.u[2]);
    usage.cacheWrite = part(s.u[3]);
  }
  return usage;
}

const bookedOf = (s: CallSpec): number => {
  const u = usageOf(s);
  return u === null ? worstOf(s) : usageCostMicro(s.model, u);
};

// ---------- harness ----------

const ticks = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/** A MemoryKv that records ledger reservations and can inject store errors on a schedule. */
class SpyKv implements KvStore {
  readonly inner = new MemoryKv();
  /** Positive `incrBy` calls on a spend key: the reservations, with the total the store returned. */
  readonly reservations: { delta: number; total: number }[] = [];
  private op = 0;
  constructor(private readonly faults: readonly ("ok" | "before" | "after")[] = []) {}

  private fault(): "ok" | "before" | "after" {
    const f = this.faults[this.op % Math.max(this.faults.length, 1)] ?? "ok";
    this.op++;
    return f;
  }
  get = (k: string) => this.inner.get(k);
  mget = (k: string[]) => this.inner.mget(k);
  set = (k: string, v: string, t?: number) => this.inner.set(k, v, t);
  hgetall = (k: string) => this.inner.hgetall(k);
  async incrBy(key: string, by: number, ttl?: number): Promise<number> {
    const f = this.fault();
    if (f === "before") throw new Error("injected store error");
    const total = await this.inner.incrBy(key, by, ttl);
    if (by > 0 && key.startsWith("rd:v1:spend:")) this.reservations.push({ delta: by, total });
    if (f === "after") throw new Error("injected store error after apply");
    return total;
  }
  async hincrBy(key: string, field: string, by: number, ttl?: number): Promise<number> {
    const f = this.fault();
    if (f === "before") throw new Error("injected store error");
    const n = await this.inner.hincrBy(key, field, by, ttl);
    if (f === "after") throw new Error("injected store error after apply");
    return n;
  }
}

interface Outcome {
  spec: CallSpec;
  admitted: boolean;
  stop?: string;
}

const guardsFor = (store: KvStore, limits: CostLimits, clock: { now: number }): CallGuard[] =>
  [0, 1, 2].map((i) => createCostGuard({ store, lookupId: `lk${i}`, limits, now: () => clock.now }));

/** Runs every call as an independent async flow (admit, wait, settle) so that the store operations interleave. */
async function runParallel(store: KvStore, limits: CostLimits, specs: CallSpec[]): Promise<Outcome[]> {
  const clock = { now: DAYS[0] };
  const guards = guardsFor(store, limits, clock);
  const flow = async (s: CallSpec): Promise<Outcome> => {
    await ticks(s.pre);
    clock.now = DAYS[s.day]; // admitCall reads the clock before its first await
    const adm = await guards[s.lookup].admitCall({
      kind: s.kind,
      model: s.model,
      maxTokens: s.maxTokens,
      imageWidth: s.w,
      imageHeight: s.h,
    });
    if (!adm.ok) return { spec: s, admitted: false, stop: adm.stop };
    await ticks(s.mid);
    const usage = usageOf(s);
    await guards[s.lookup].settle(adm.ticket, {
      kind: s.kind,
      model: s.model,
      usage,
      outcome: usage === null ? "timeout" : "ok",
    });
    return { spec: s, admitted: true };
  };
  return Promise.all(specs.map(flow));
}

const sumBy = (xs: Outcome[], day: 0 | 1, f: (s: CallSpec) => number): number =>
  xs.filter((o) => o.admitted && o.spec.day === day).reduce((a, o) => a + f(o.spec), 0);

// ---------- properties ----------

describe("Property 27: spend accounting never exceeds the Daily_Budget", () => {
  it("parallel calls: the ledger equals the booked cost of the admitted calls and stays within the budget", async () => {
    await fc.assert(
      fc.asyncProperty(budgetArb, callsArb, async (budget, specs) => {
        const store = new SpyKv();
        const limits: CostLimits = { dailyBudgetMicro: budget, ...HUGE_CAPS };
        const outcomes = await runParallel(store, limits, specs);

        for (const day of [0, 1] as const) {
          const ledger = await readSpend(store, DAYS[day]);
          // Req 11.1, 11.2: usage settles to its cost, no usage keeps the worst case. A refused call leaves
          // nothing behind (Req 11.3 roll back), so the ledger is exactly the booked total.
          expect(ledger).toBe(sumBy(outcomes, day, bookedOf));
          // Req 11.3: the final total never exceeds the budget.
          expect(ledger).toBeLessThanOrEqual(budget);
        }

        // Req 11.3: a call starts only when the total after its reservation is within the budget. Every
        // reservation answered with a total over the budget was refused, and every other one was admitted.
        const admitted = outcomes.filter((o) => o.admitted).length;
        expect(store.reservations.filter((r) => r.total <= budget).length).toBe(admitted);
        expect(store.reservations.length).toBe(outcomes.length); // one reservation per call, none for caps here

        // Req 11.4: every refusal names the budget and sets the lookup's sticky stop flag.
        const refused = outcomes.filter((o) => !o.admitted);
        for (const o of refused) expect(o.stop).toBe("budget");
        for (let i = 0; i < 3; i++) {
          const mine = outcomes.filter((o) => o.spec.lookup === i);
          const c = await readCounters(store, `lk${i}`);
          expect(c.budget_stop).toBe(mine.some((o) => !o.admitted));
          // the call counter was rolled back for every refusal
          expect(c.calls).toBe(mine.filter((o) => o.admitted).length);
        }
      }),
      RUNS,
    );
  });

  it("store errors fail closed: no refusal books a call, and the ledger never reads lower than what was spent", async () => {
    const faultArb = fc.array(fc.constantFrom("ok", "ok", "ok", "before", "after"), { minLength: 1, maxLength: 60 });
    await fc.assert(
      fc.asyncProperty(budgetArb, callsArb, faultArb, async (budget, specs, faults) => {
        const store = new SpyKv(faults);
        const limits: CostLimits = { dailyBudgetMicro: budget, ...HUGE_CAPS };
        const outcomes = await runParallel(store, limits, specs);

        for (const o of outcomes) if (!o.admitted) expect(o.stop).toBe("budget");

        for (const day of [0, 1] as const) {
          const ledger = Number((await store.inner.get(spendKey(DAYS[day]))) ?? 0);
          const spent = sumBy(outcomes, day, bookedOf);
          // Errors can only leave the ledger higher (a reservation or worst case stays booked), never lower.
          expect(ledger).toBeGreaterThanOrEqual(spent);
          // What admitted calls can cost never exceeds the budget, whatever the store did.
          expect(spent).toBeLessThanOrEqual(budget);
        }
      }),
      RUNS,
    );
  });

  it("a store that cannot book the ledger admits nothing", async () => {
    for (const mode of ["before", "after"] as const) {
      const store = new SpyKv([mode]); // every store operation fails
      const [guard] = guardsFor(store, { dailyBudgetMicro: 10_000_000, ...HUGE_CAPS }, { now: DAYS[0] });
      const adm = await guard.admitCall({ kind: "scan", model: SCAN_MODEL, maxTokens: 100, imageWidth: 500, imageHeight: 500 });
      expect(adm).toEqual({ ok: false, stop: "budget" });
    }
  });

  it("sequential calls: refusal restores the ledger, admission adds the worst case, settlement the actual cost", async () => {
    await fc.assert(
      fc.asyncProperty(budgetArb, callsArb, async (budget, specs) => {
        const store = new MemoryKv();
        const clock = { now: DAYS[0] };
        const [guard] = guardsFor(store, { dailyBudgetMicro: budget, ...HUGE_CAPS }, clock);
        for (const s of specs) {
          clock.now = DAYS[s.day];
          const before = await readSpend(store, clock.now);
          const worst = worstOf(s);
          const adm = await guard.admitCall({ kind: s.kind, model: s.model, maxTokens: s.maxTokens, imageWidth: s.w, imageHeight: s.h });
          const after = await readSpend(store, clock.now);
          if (before + worst > budget) {
            expect(adm.ok).toBe(false);
            expect(after).toBe(before); // rollback on over-budget (Req 11.3)
            continue;
          }
          expect(adm.ok).toBe(true); // it fits, so it is admitted
          expect(after).toBe(before + worst);
          if (!adm.ok) continue;
          const usage = usageOf(s);
          await guard.settle(adm.ticket, { kind: s.kind, model: s.model, usage, outcome: usage === null ? "timeout" : "ok" });
          const settled = await readSpend(store, clock.now);
          expect(settled).toBe(before + (usage === null ? worst : usageCostMicro(s.model, usage)));
          expect(settled).toBeLessThanOrEqual(budget);
        }
      }),
      RUNS,
    );
  });

  it("a call with no usage keeps its worst case booked (Req 11.2)", async () => {
    await fc.assert(
      fc.asyncProperty(callArb, async (s) => {
        const store = new MemoryKv();
        const clock = { now: DAYS[0] };
        const [guard] = guardsFor(store, { dailyBudgetMicro: 100_000_000, ...HUGE_CAPS }, clock);
        const adm = await guard.admitCall({ kind: s.kind, model: s.model, maxTokens: s.maxTokens, imageWidth: s.w, imageHeight: s.h });
        expect(adm.ok).toBe(true);
        if (!adm.ok) return;
        await guard.settle(adm.ticket, { kind: s.kind, model: s.model, usage: null, outcome: "timeout" });
        expect(await readSpend(store, clock.now)).toBe(worstOf(s));
      }),
      RUNS,
    );
  });

  it("cache-read and cache-write tokens are counted in the cost (Req 11.1)", async () => {
    // Independent reference in BigInt: nano-dollar prices per token, cache write 1.25x, cache read 0.1x.
    const PRICE: Record<string, [bigint, bigint]> = {};
    for (const m of [SCAN_MODEL, HEADER_MODEL]) PRICE[m] = [100n, 500n];
    PRICE[READ_MODEL] = [2000n, 10000n];
    const ref = (model: string, u: ModelUsage): number => {
      const [pin, pout] = PRICE[model];
      const num =
        (BigInt(u.input) * 100n + BigInt(u.cacheWrite ?? 0) * 125n + BigInt(u.cacheRead ?? 0) * 10n) * pin +
        BigInt(u.output) * 100n * pout;
      return Number((num + 99_999n) / 100_000n); // micro-dollars, rounded up
    };
    const usageArb = fc.record(
      {
        input: fc.integer({ min: 0, max: 100_000 }),
        output: fc.integer({ min: 0, max: 16_000 }),
        cacheRead: fc.integer({ min: 0, max: 200_000 }),
        cacheWrite: fc.integer({ min: 0, max: 200_000 }),
      },
      { requiredKeys: ["input", "output"] },
    );
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(SCAN_MODEL, READ_MODEL, HEADER_MODEL), fc.array(usageArb, { minLength: 1, maxLength: 8 }), async (model, usages) => {
        for (const u of usages) {
          expect(usageCostMicro(model, u)).toBe(ref(model, u));
          // cache tokens never make a call cheaper
          expect(usageCostMicro(model, u)).toBeGreaterThanOrEqual(costMicro(model, u.input, u.output));
        }
        // through the guard: reserve a generous worst case, settle on the usage, the ledger holds the exact cost
        const store = new MemoryKv();
        const clock = { now: DAYS[0] };
        const [guard] = guardsFor(store, { dailyBudgetMicro: 1e12, ...HUGE_CAPS }, clock);
        let total = 0;
        for (const u of usages) {
          const adm = await guard.admitCall({ kind: "read", model, maxTokens: 16000, imageWidth: 3000, imageHeight: 3000 });
          expect(adm.ok).toBe(true);
          if (!adm.ok) return;
          await guard.settle(adm.ticket, { kind: "read", model, usage: u, outcome: "ok" });
          total += ref(model, u);
          expect(await readSpend(store, clock.now)).toBe(total);
        }
      }),
      RUNS,
    );
  });

  it("with no usable budget (cache-only mode) no call is admitted and nothing is booked", async () => {
    await fc.assert(
      fc.asyncProperty(callsArb, async (specs) => {
        const store = new SpyKv();
        const outcomes = await runParallel(store, { dailyBudgetMicro: null, ...HUGE_CAPS }, specs);
        for (const o of outcomes) {
          expect(o.admitted).toBe(false);
          expect(o.stop).toBe("budget");
        }
        expect(store.reservations).toEqual([]);
        expect(await readSpend(store, DAYS[0])).toBe(0);
        expect(await readSpend(store, DAYS[1])).toBe(0);
      }),
      { numRuns: 30 },
    );
  });

  it("a model that is not in the Price_Table is refused and books nothing", async () => {
    const store = new MemoryKv();
    const [guard] = guardsFor(store, { dailyBudgetMicro: 1e9, ...HUGE_CAPS }, { now: DAYS[0] });
    const adm = await guard.admitCall({ kind: "scan", model: "claude-unknown", maxTokens: 100, imageWidth: 500, imageHeight: 500 });
    expect(adm).toEqual({ ok: false, stop: "budget" });
    expect(await readSpend(store, DAYS[0])).toBe(0);
  });
});
