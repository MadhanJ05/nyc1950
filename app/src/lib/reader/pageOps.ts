// Shared machinery of `scanPage` and `readPage`: request deadlines, the attempt ledger, the page image
// load (shared per request) and the guarded model-call loop.
// Spec: .kiro/specs/page-reader/design.md, sections 4, 6, 7 and 8; requirements 3.1-3.3, 3.7, 4.3-4.5,
// 6.1-6.4, 7.9, 10.6, 16.3.
//
// Timing (Req 6.1, 6.2): every request records `t0`. No fetch or model attempt starts at or after
// `t0 + 35 s`. Every attempt gets `min(nominal, t0 + 50 s - now)` as its timeout, so it ends by `t0 + 50 s`.
// An attempt cut short by the deadline counts as one failed attempt. The page is then returned unfinished
// and the next request makes the second attempt.
//
// Attempts (design, "Lookup state"): the store hash `rd:v1:lk:<id>:att` counts failed attempts per page and
// kind (`f` fetch, `s` scan, `r` read). A page is `fetch_failed`, `scan_failed` or `read_failed` only after
// 2 failed attempts of that kind. Nothing here writes to the Reader_Cache: callers write after success.
//
// This file reads no environment variable. All I/O (fetch, model, store, clock) is injected.

import type { KvStore, ReaderCache } from "./cache";
import {
  FETCH_TIMEOUT_MS,
  fetchPage,
  type CropResult,
  type FetchFailureReason,
  type FetchLike,
} from "./images";
import {
  callOutcome,
  callStructured,
  type CallGuard,
  type GuardStop,
  type ModelClient,
} from "./model";
import type { Page } from "./pageIndex";
import type { ReaderCallKind, ReaderRequestSpec } from "./prompts";

// ---------- deadlines ----------

/** No new fetch or model attempt starts once this much time has passed since the request began. */
export const START_LIMIT_MS = 35_000;
/** Every attempt ends by this time after the request began. */
export const END_LIMIT_MS = 50_000;
/** Nominal per-attempt timeouts (Req 3.1, 4.5, 7.9). */
export const FETCH_NOMINAL_MS = FETCH_TIMEOUT_MS;
export const SCAN_CALL_NOMINAL_MS = 30_000;
export const READ_CALL_NOMINAL_MS = 45_000;
export const HEADER_CALL_NOMINAL_MS = 30_000;
/** Failed attempts of one kind after which a page is finally failed (1 try + 1 retry). */
export const MAX_ATTEMPTS = 2;

export interface Deadline {
  /** `now()` at the moment the request was received, in ms. */
  readonly t0: number;
}

export function createDeadline(now: () => number): Deadline {
  return { t0: now() };
}

/** True while a new attempt may still start. */
export function canStart(deadline: Deadline, nowMs: number): boolean {
  return nowMs - deadline.t0 < START_LIMIT_MS;
}

/** The nominal timeout, capped so that the attempt ends by `t0 + 50 s`. At least 1 ms. */
export function attemptTimeout(deadline: Deadline, nowMs: number, nominalMs: number): number {
  return Math.max(1, Math.min(nominalMs, deadline.t0 + END_LIMIT_MS - nowMs));
}

// ---------- attempt ledger ----------

export type AttemptKind = "f" | "s" | "r";

export interface AttemptLedger {
  /** Failed attempts so far for this page and kind. */
  count(kind: AttemptKind, file: string): Promise<number>;
  /** Records one failed attempt. With `final`, the count becomes at least `MAX_ATTEMPTS` (no retry is allowed). */
  fail(kind: AttemptKind, file: string, final?: boolean): Promise<number>;
}

/** Site of the lookup's attempt hash. Task 5.7 owns the other `rd:v1:lk:` keys. */
export const lookupAttemptsKey = (lookupId: string): string => `rd:v1:lk:${lookupId}:att`;
export const LOOKUP_TTL_SEC = 24 * 60 * 60;

function toCount(v: string | undefined): number {
  if (v === undefined) return 0;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * The attempt ledger of one Lookup, kept in the store hash `rd:v1:lk:<id>:att` (24 h TTL, field `<kind>:<file>`).
 * A store error never stops a lookup: the ledger then counts in memory for the rest of this instance's life,
 * which keeps the per-page limit of 2 attempts in force.
 */
export function createAttemptLedger(store: KvStore, lookupId: string): AttemptLedger {
  const key = lookupAttemptsKey(lookupId);
  const local = new Map<string, number>();
  const field = (kind: AttemptKind, file: string) => `${kind}:${file}`;
  return {
    async count(kind, file) {
      const f = field(kind, file);
      let stored = 0;
      try {
        stored = toCount((await store.hgetall(key))[f]);
      } catch {
        /* use the in-memory count */
      }
      return Math.max(stored, local.get(f) ?? 0);
    },
    async fail(kind, file, final = false) {
      const f = field(kind, file);
      const before = local.get(f) ?? 0;
      let next = before + 1;
      try {
        next = Math.max(await store.hincrBy(key, f, 1, LOOKUP_TTL_SEC), before);
        if (final && next < MAX_ATTEMPTS) {
          next = await store.hincrBy(key, f, MAX_ATTEMPTS - next, LOOKUP_TTL_SEC);
        }
      } catch {
        if (final) next = Math.max(next, MAX_ATTEMPTS);
      }
      local.set(f, next);
      return next;
    },
  };
}

/** A ledger with no store, for offline tools that run without a Lookup. */
export function createLocalAttemptLedger(): AttemptLedger {
  const counts = new Map<string, number>();
  return {
    async count(kind, file) {
      return counts.get(`${kind}:${file}`) ?? 0;
    },
    async fail(kind, file, final = false) {
      const f = `${kind}:${file}`;
      const next = final ? Math.max((counts.get(f) ?? 0) + 1, MAX_ATTEMPTS) : (counts.get(f) ?? 0) + 1;
      counts.set(f, next);
      return next;
    },
  };
}

// ---------- page image ----------

export type PageImage =
  | { ok: true; bytes: Uint8Array; width: number; height: number }
  | { ok: false; reason: "fetch_failed" | "deadline" };

/**
 * Per-request memo of page loads, keyed by image file name. `readPage` and, later, `readHeader` share one
 * so that a page is fetched from S3 once per request even when two calls need it.
 */
export type ImageMemo = Map<string, Promise<PageImage>>;

/** Only a timeout, a connection error or a 5xx may be retried (Req 3.2). Everything else is final. */
export function isRetryableFetchFailure(reason: FetchFailureReason): boolean {
  return reason === "timeout" || reason === "network" || reason === "http_5xx";
}

export interface FetchDeps {
  fetch: FetchLike;
  attempts: AttemptLedger;
  now: () => number;
  imageMemo?: ImageMemo;
}

/**
 * Loads a page image from S3 with the deadline and attempt rules above. Never throws.
 * `fetch_failed` after 2 failed attempts (or one final failure); `deadline` when time stops a (re)try.
 */
export function loadPageImage(page: Page, deps: FetchDeps, deadline: Deadline): Promise<PageImage> {
  const memo = deps.imageMemo;
  const hit = memo?.get(page.file);
  if (hit) return hit;
  const pending = loadUncached(page, deps, deadline);
  memo?.set(page.file, pending);
  return pending;
}

async function loadUncached(page: Page, deps: FetchDeps, deadline: Deadline): Promise<PageImage> {
  for (;;) {
    if ((await deps.attempts.count("f", page.file)) >= MAX_ATTEMPTS) return { ok: false, reason: "fetch_failed" };
    if (!canStart(deadline, deps.now())) return { ok: false, reason: "deadline" };
    const timeoutMs = attemptTimeout(deadline, deps.now(), FETCH_NOMINAL_MS);
    // One attempt per call: this loop owns the retry so that every failure is counted.
    const r = await fetchPage(page, { fetch: deps.fetch, timeoutMs, maxAttempts: 1 });
    if (r.ok) return { ok: true, bytes: r.bytes, width: r.width, height: r.height };
    await deps.attempts.fail("f", page.file, !isRetryableFetchFailure(r.reason));
  }
}

// ---------- guarded model call loop ----------

export type PageStop = GuardStop | "deadline";

export interface PageOpDeps extends FetchDeps {
  cache: ReaderCache;
  /** Null when no API key is configured: cached pages are served, nothing else is attempted. */
  model: ModelClient | null;
  guard: CallGuard;
}

export interface ModelPageConfig<T> {
  kind: ReaderCallKind;
  /** Attempt counter kind: `s` for a scan, `r` for a read. */
  ledger: "s" | "r";
  request: ReaderRequestSpec;
  /**
   * Cuts the images of the call from the fetched page, in the order they are sent. A scan cuts the Address_Crop and
   * the Street_Crop, a read the Household_Crop. Throws `ImageDecodeError` when any cannot be cut.
   */
  makeCrops: (bytes: Uint8Array) => Promise<readonly CropResult[]>;
  nominalTimeoutMs: number;
  /** Parses the model text. Null is a failed attempt. */
  parse: (text: string | null, stopReason: string | null) => T | null;
}

export type ModelPageResult<T> =
  | { state: "ok"; value: T }
  | { state: "fetch_failed" }
  | { state: "model_failed" }
  | { state: "unfinished"; stop: PageStop };

/**
 * guard -> fetch (1 retry) -> crop -> call (1 retry) -> parse, for a page that is not in the cache.
 * The caller has already checked the cache and writes the result to it. Never throws for model, fetch or
 * decode failures.
 *
 * Image decode errors from `makeCrop` count as a final failed fetch attempt (design decision, review of
 * task 5.4): the page becomes `fetch_failed`, no model call is made and nothing is cached.
 */
export async function runModelPage<T>(
  page: Page,
  deps: PageOpDeps,
  deadline: Deadline,
  cfg: ModelPageConfig<T>,
): Promise<ModelPageResult<T>> {
  // Pages that already used up their attempts in this lookup are final, with no fetch and no call.
  if ((await deps.attempts.count("f", page.file)) >= MAX_ATTEMPTS) return { state: "fetch_failed" };
  if ((await deps.attempts.count(cfg.ledger, page.file)) >= MAX_ATTEMPTS) return { state: "model_failed" };
  if (!canStart(deadline, deps.now())) return { state: "unfinished", stop: "deadline" };

  // Guards, in order: model present, caps and budget (the guard).
  const model = deps.model;
  if (model === null) return { state: "unfinished", stop: "unavailable" };
  const refused = await deps.guard.admitPage({ kind: cfg.kind, ed: page.ed, file: page.file });
  if (refused !== null) return { state: "unfinished", stop: refused };

  const img = await loadPageImage(page, deps, deadline);
  if (!img.ok) return img.reason === "deadline" ? { state: "unfinished", stop: "deadline" } : { state: "fetch_failed" };

  let crops: readonly CropResult[];
  try {
    crops = await cfg.makeCrops(img.bytes);
  } catch {
    await deps.attempts.fail("f", page.file, true);
    return { state: "fetch_failed" };
  }

  for (;;) {
    if ((await deps.attempts.count(cfg.ledger, page.file)) >= MAX_ATTEMPTS) return { state: "model_failed" };
    if (!canStart(deadline, deps.now())) return { state: "unfinished", stop: "deadline" };

    const admission = await deps.guard.admitCall({
      kind: cfg.kind,
      model: cfg.request.model,
      maxTokens: cfg.request.maxTokens,
      imageWidth: crops[0].width,
      imageHeight: crops[0].height,
      extraImages: crops.slice(1).map((c) => ({ width: c.width, height: c.height })),
    });
    if (!admission.ok) return { state: "unfinished", stop: admission.stop };

    const timeoutMs = attemptTimeout(deadline, deps.now(), cfg.nominalTimeoutMs);
    const result = await callStructured(model, cfg.request, crops.map((c) => c.jpeg), timeoutMs);
    const value = result.error ? null : cfg.parse(result.text, result.stopReason);
    try {
      await deps.guard.settle(admission.ticket, {
        kind: cfg.kind,
        model: cfg.request.model,
        usage: result.usage,
        outcome: callOutcome(result, value !== null),
      });
    } catch {
      /* the worst case stays reserved when a settlement fails */
    }
    if (value !== null) return { state: "ok", value };
    await deps.attempts.fail(cfg.ledger, page.file);
  }
}
