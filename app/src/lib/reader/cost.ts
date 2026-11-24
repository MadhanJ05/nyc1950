// Cost controls of the page reader: the Price_Table, token estimates, the daily Spend_Ledger and the
// per-lookup Lookup_Caps, packaged as the `CallGuard` that every model call goes through.
// Spec: .kiro/specs/page-reader/design.md, section 7 and section 17 (header calls);
// requirements 4.3, 11.1-11.9 and 18.10.
//
// Units. Money is kept in integer micro-dollars (1 micro-dollar = $0.000001), so INCRBY is exact.
// Prices are kept in nano-dollars per token, which is the same number as USD per MTok times 1000
// (Haiku input $0.10/MTok = 100). All cost arithmetic is integer, so no float rounding can push a cost
// across a ceiling. Costs always round up.
//
// Spend_Ledger (`rd:v1:spend:<UTC day>`, 8-day expiry):
//   admit   `INCRBY worst`; over the Daily_Budget -> `INCRBY -worst` and refuse (Req 11.3).
//   settle  `INCRBY (actual - worst)` when the call reported usage; nothing when it did not, so the worst
//           case stays booked (Req 11.1, 11.2). Settlement goes to the day that was reserved on.
//   Any ledger error refuses the call (fail closed, Req 11.9).
// Lookup_Caps (hash `rd:v1:lk:<id>:n`): `pages` counts Pages that needed a model scan (once per Page, however
//   many requests ask), `calls` counts every model call including retries, header calls and household reads
//   (Req 11.6, 18.10). Header calls never count a page. A counter that goes over its cap is decremented back
//   and the call is refused.
// A refusal sets the lookup's sticky stop flag through `markStop` (lookup.ts), which the progress and outcome
// code turn into the `budget_exhausted`, `cap_pages` and `cap_calls` notices and the `incomplete` or
// `budget_exhausted` outcome.
//
// An unset or invalid READER_DAILY_BUDGET_USD means `dailyBudgetMicro: null`: cache-only mode. The guard then
// refuses every page and call before anything is fetched (Req 11.5).
//
// This file reads no environment variable: route files pass the raw values to `parseLimits`.

import type { KvStore } from "./cache";
import { DEFAULT_MAX_CALLS, DEFAULT_MAX_PAGES } from "./config";
import { type LogEvent, type ReaderLogger, safeLog } from "./log";
import { LOOKUP_TTL_SEC, lookupCountersKey, markStop } from "./lookup";
import type { CallAdmission, CallGuard, CallInfo, CallReport, GuardStop, ModelUsage } from "./model";
import { HEADER_MODEL, READ_MODEL, SCAN_MODEL } from "./prompts";

// ---------- Price_Table ----------

export interface ModelPrice {
  /** Nano-dollars per input token (= USD per MTok x 1000). */
  inputNano: number;
  /** Nano-dollars per output token. */
  outputNano: number;
}

/**
 * Prices from `pipeline/run_pages.py` `PRICE` (USD per MTok): Haiku 0.10 in / 0.50 out, Sonnet 2.00 / 10.00.
 * A model that is not listed cannot be priced, so the guard refuses its calls.
 */
const HAIKU_PRICE: ModelPrice = { inputNano: 100, outputNano: 500 };
const SONNET_PRICE: ModelPrice = { inputNano: 2000, outputNano: 10000 };

/**
 * The Price_Table. The scan and header models share the Haiku price today. A model that is not listed
 * cannot be priced, so the guard refuses its calls.
 */
const PRICES: Record<string, ModelPrice> = {};
PRICES[SCAN_MODEL] = HAIKU_PRICE;
PRICES[HEADER_MODEL] = HAIKU_PRICE; // the same model today, listed so a later change cannot leave it unpriced
PRICES[READ_MODEL] = SONNET_PRICE;
export const PRICE_TABLE: Readonly<Record<string, ModelPrice>> = Object.freeze(PRICES);

/** Message Batches API price: 50% of the normal price (Showcase_Preread only). */
export const BATCH_PERCENT = 50;
/** Prompt-cache write tokens cost 1.25x the input price, cache read tokens 0.1x (Anthropic pricing). */
export const CACHE_WRITE_PERCENT = 125;
export const CACHE_READ_PERCENT = 10;
/** Safety factor on the input estimate used for a worst-case reservation (design section 7). */
export const ESTIMATE_SAFETY_PERCENT = 125;

const priceOf = (model: string): ModelPrice => {
  const p = Object.prototype.hasOwnProperty.call(PRICE_TABLE, model) ? PRICE_TABLE[model] : undefined;
  if (p === undefined) throw new RangeError("model is not in the Price_Table");
  return p;
};

/** A token count made safe for money arithmetic: a non-negative integer, rounded up. Garbage throws. */
function tokens(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1e7) throw new RangeError("bad token count");
  return Math.ceil(n);
}

/**
 * Cost in micro-dollars, rounded up: `ceil((in*pIn + out*pOut) * (batch ? 0.5 : 1))`, plus the prompt-cache
 * tokens when given (`cache.write` at 1.25x the input price, `cache.read` at 0.1x), so a call that used the
 * cache is never under-counted. `input` is the uncached input token count, as the API reports it.
 * Throws `RangeError` for an unknown model or an unusable token count.
 */
export function costMicro(
  model: string,
  input: number,
  output: number,
  batch = false,
  cache: { read?: number; write?: number } = {},
): number {
  const p = priceOf(model);
  const inTok = tokens(input);
  const outTok = tokens(output);
  const read = cache.read === undefined ? 0 : tokens(cache.read);
  const write = cache.write === undefined ? 0 : tokens(cache.write);
  // Units: nano-dollars x 100 (the percent scale).
  const scaled = (inTok * 100 + write * CACHE_WRITE_PERCENT + read * CACHE_READ_PERCENT) * p.inputNano + outTok * 100 * p.outputNano;
  // nano -> micro is /1000, percent scale is /100, batch percent is /100.
  return Math.ceil((scaled * (batch ? BATCH_PERCENT : 100)) / 1e7);
}

/** The cost of a call from the usage it reported. */
export function usageCostMicro(model: string, usage: ModelUsage, batch = false): number {
  return costMicro(model, usage.input, usage.output, batch, { read: usage.cacheRead, write: usage.cacheWrite });
}

/**
 * Input token estimate of a crop: the image-token formula of Claude's vision docs (`w*h/750`) plus a fixed
 * allowance of 600 for prompt and schema. For a 558 x 2,564 Address_Crop it gives 2,508 (measured 2,673).
 */
export function estIn(width: number, height: number, extraImages: readonly { width: number; height: number }[] = []): number {
  const w = tokens(width);
  const h = tokens(height);
  let total = Math.ceil((w * h) / 750) + 600;
  // Further images of the same call (the scan's Street_Crop, about 250 tokens): the image formula, no second allowance.
  for (const e of extraImages) total += Math.ceil((tokens(e.width) * tokens(e.height)) / 750);
  return total;
}

/**
 * The most a call can cost: the input estimate with the 25% safety factor, plus `maxTokens` of output.
 * This is the amount reserved in the Spend_Ledger before a call.
 */
export function worstMicro(
  model: string,
  width: number,
  height: number,
  maxTokens: number,
  extraImages: readonly { width: number; height: number }[] = [],
): number {
  const input = Math.ceil((estIn(width, height, extraImages) * ESTIMATE_SAFETY_PERCENT) / 100);
  return costMicro(model, input, maxTokens);
}

// ---------- environment values ----------

/** Highest Daily_Budget that is accepted: $1,000,000. A larger value is treated as invalid (cache-only). */
export const MAX_BUDGET_MICRO = 1e12;

const DECIMAL = /^[+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * `READER_DAILY_BUDGET_USD` as micro-dollars, or null (cache-only mode) when the value is unset, empty, not a
 * plain decimal number, not greater than 0 once rounded down to a micro-dollar, or over $1,000,000
 * (Req 11.5). The amount is rounded down, so a budget is never overspent by rounding.
 */
export function parseBudget(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!DECIMAL.test(s)) return null;
  const usd = Number(s);
  if (!Number.isFinite(usd) || usd <= 0) return null;
  const micro = Math.floor(usd * 1e6);
  return micro >= 1 && micro <= MAX_BUDGET_MICRO ? micro : null;
}

/**
 * A Lookup_Cap from `READER_MAX_PAGES` or `READER_MAX_CALLS`: a whole number greater than 0, else `fallback`
 * (Req 11.7).
 */
export function parseCap(value: string | null | undefined, fallback: number): number {
  if (typeof value !== "string") return fallback;
  const s = value.trim();
  if (!/^\d+$/.test(s)) return fallback;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export interface CostLimits {
  /** Micro-dollars per UTC day, or null: cache-only mode, no model call is ever made. */
  dailyBudgetMicro: number | null;
  maxPages: number;
  maxCalls: number;
}

/** The three limits from the raw environment values. The route files read the variables and pass them here. */
export function parseLimits(raw: {
  dailyBudgetUsd?: string | null;
  maxPages?: string | null;
  maxCalls?: string | null;
}): CostLimits {
  return {
    dailyBudgetMicro: parseBudget(raw.dailyBudgetUsd),
    maxPages: parseCap(raw.maxPages, DEFAULT_MAX_PAGES),
    maxCalls: parseCap(raw.maxCalls, DEFAULT_MAX_CALLS),
  };
}

// ---------- Spend_Ledger ----------

/** The ledger entry of a UTC day expires after 8 days. */
export const SPEND_TTL_SEC = 8 * 24 * 60 * 60;

/** `rd:v1:spend:<YYYY-MM-DD>` for the UTC day of `nowMs`. Throws on a clock value that is not a date. */
export function spendKey(nowMs: number): string {
  return `rd:v1:spend:${new Date(nowMs).toISOString().slice(0, 10)}`;
}

/** Micro-dollars booked for the UTC day of `nowMs`. Reads as 0 when nothing is booked. Throws on a store error. */
export async function readSpend(store: KvStore, nowMs: number): Promise<number> {
  const v = await store.get(spendKey(nowMs));
  if (v === null) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ---------- the guard ----------

export interface CostGuardDeps {
  store: KvStore;
  lookupId: string;
  limits: CostLimits;
  /** Milliseconds. The UTC day of the Spend_Ledger comes from it. */
  now: () => number;
  log?: ReaderLogger;
}

interface CostTicket {
  dayKey: string;
  worst: number;
  model: string;
}

const isTicket = (t: unknown): t is CostTicket =>
  typeof t === "object" &&
  t !== null &&
  typeof (t as CostTicket).dayKey === "string" &&
  Number.isSafeInteger((t as CostTicket).worst) &&
  typeof (t as CostTicket).model === "string";

const pageField = (ed: string, file: string): string => `pg:${ed}|${file}`;

/**
 * The `CallGuard` of one Lookup: Lookup_Caps, then Spend_Ledger.
 *
 * - `admitPage` (before any S3 fetch): refuses when no budget is configured. For a scan it counts the Page
 *   against `maxPages`, once per Page (a marker field in the counters hash makes a repeat request free).
 *   Household reads and headers count no page (Req 18.10).
 * - `admitCall` (before every call, retries and header calls included): counts the call against `maxCalls`,
 *   then reserves the worst-case cost in the ledger. A refusal rolls back what it took.
 * - `settle` (after every admitted call): replaces the reservation by the actual cost when usage was
 *   reported, and leaves the worst case booked when it was not.
 *
 * Every refusal marks the sticky stop of the lookup (`budget`, `cap_pages` or `cap_calls`). A store error
 * refuses with `budget`: nothing is called while the ledger or counters cannot be trusted (Req 11.9).
 * Never throws.
 */
export function createCostGuard(deps: CostGuardDeps): CallGuard {
  const { store, lookupId, limits, now } = deps;
  const countersKey = lookupCountersKey(lookupId);

  const refuse = async (stop: Exclude<GuardStop, "unavailable">): Promise<Exclude<GuardStop, "unavailable">> => {
    try {
      await markStop(store, lookupId, stop);
    } catch {
      /* the stop is still returned to this request */
    }
    const e: LogEvent = { code: "call_refused", lookup_id: lookupId };
    if (deps.log) safeLog(deps.log, e);
    return stop;
  };

  const undo = async (field: string): Promise<void> => {
    try {
      await store.hincrBy(countersKey, field, -1, LOOKUP_TTL_SEC);
    } catch {
      /* best effort: an uncorrected count only makes the cap stricter */
    }
  };

  return {
    async admitPage(info): Promise<GuardStop | null> {
      const budget = limits.dailyBudgetMicro;
      if (budget === null) return refuse("budget"); // cache-only mode (Req 11.5)
      if (info.kind !== "scan") return null;
      const marker = pageField(info.ed, info.file);
      let counted = false;
      try {
        const seen = await store.hincrBy(countersKey, marker, 1, LOOKUP_TTL_SEC);
        if (seen > 1) return null; // already counted by an earlier request of this lookup
        counted = true;
        const pages = await store.hincrBy(countersKey, "pages", 1, LOOKUP_TTL_SEC);
        if (pages > limits.maxPages) {
          await undo("pages");
          await undo(marker);
          return refuse("cap_pages");
        }
        return null;
      } catch {
        if (counted) await undo(marker);
        return refuse("budget");
      }
    },

    async admitCall(info: CallInfo): Promise<CallAdmission> {
      const budget = limits.dailyBudgetMicro;
      if (budget === null) return { ok: false, stop: await refuse("budget") };

      let worst: number;
      let dayKey: string;
      try {
        worst = worstMicro(info.model, info.imageWidth, info.imageHeight, info.maxTokens, info.extraImages);
        dayKey = spendKey(now());
      } catch {
        return { ok: false, stop: await refuse("budget") }; // cannot price the call: do not make it
      }

      // 1. Lookup_Caps: every call counts, retries and header calls included (Req 11.6, 18.10).
      try {
        const calls = await store.hincrBy(countersKey, "calls", 1, LOOKUP_TTL_SEC);
        if (calls > limits.maxCalls) {
          await undo("calls");
          return { ok: false, stop: await refuse("cap_calls") };
        }
      } catch {
        return { ok: false, stop: await refuse("budget") };
      }

      // 2. Spend_Ledger: atomic reservation of the worst case (Req 11.3).
      try {
        const total = await store.incrBy(dayKey, worst, SPEND_TTL_SEC);
        if (total > budget) {
          try {
            await store.incrBy(dayKey, -worst);
          } catch {
            /* the reservation stays booked, which only makes the ledger stricter */
          }
          await undo("calls");
          return { ok: false, stop: await refuse("budget") };
        }
      } catch {
        await undo("calls");
        return { ok: false, stop: await refuse("budget") }; // ledger error: no call (Req 11.9)
      }
      const ticket: CostTicket = { dayKey, worst, model: info.model };
      return { ok: true, ticket };
    },

    async settle(ticket: unknown, report: CallReport): Promise<void> {
      if (!isTicket(ticket)) return;
      if (report.usage === null) return; // no usage reported: the worst case stays booked (Req 11.2)
      try {
        const delta = usageCostMicro(ticket.model, report.usage) - ticket.worst;
        if (delta !== 0) await store.incrBy(ticket.dayKey, delta, SPEND_TTL_SEC);
      } catch {
        /* unusable usage or a ledger error: the worst case stays booked */
      }
    },
  };
}
