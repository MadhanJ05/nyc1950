// Binds the real dependencies of the reader routes (page-reader task 9.2).
// Spec: .kiro/specs/page-reader/design.md sections 1 and 11; requirements 2.4, 10.4, 10.5, 11.5, 12.5, 12.6, 18.13-18.15.
//
// This file never reads the process environment itself. The five route files are the only reader files that do
// (the env-reader test allows exactly those): each passes the environment object in, and the handlers see only
// the bound `ReaderDeps`.
//
// ---------- Environment combinations ----------
//
//   Upstash pair (UPSTASH_REDIS_REST_* or KV_REST_API_*, same choice rule as the resolver's `upstashCredentials`)
//     complete                      -> `UpstashKv` (durable, shared across instances). The only production binding.
//     none of the four variables    -> `MemoryKv`, ONE per process (see below), except on Vercel production (next)
//     NODE_ENV=production AND VERCEL set, no pair -> refused: 503 `reader_unavailable`
//     some variable set but no complete pair (half a pair) -> misconfiguration: 503 `reader_unavailable`
//     a complete pair that is not a valid URL                -> 503 `reader_unavailable`
//
//   !! The memory binding is NOT shared across serverless instances. A Lookup is stored in the store between the
//   !! lookup, scan and read requests, and those can land on different instances (or on a cold one). On Vercel
//   !! without Upstash the reader would lose its lookup state and answer `invalid_request` to a client that did
//   !! nothing wrong, and the daily Spend_Ledger would be per instance, so the budget would not hold. That is why
//   !! production on Vercel refuses the fallback with 503, and the fallback stays for `next dev`, `next start`
//   !! on one machine and tests.
//
//   ANTHROPIC_API_KEY
//     set (non-blank)               -> the real `anthropicClient` (built lazily: no network until the first call)
//     unset or blank                -> `null`: no model call is ever made, cached pages are still served
//
//   READER_DAILY_BUDGET_USD         unset, blank, not a number or <= 0 -> cache-only: the guard refuses every call
//   READER_MAX_PAGES, READER_MAX_CALLS   a whole number > 0, else the defaults (200 and 250)
//
// The money guard is always bound (`createCostGuard`), whether or not a client exists.
//
// Secrets: the key, the Upstash URL and token are used only to build the bindings. A failure to bind logs a fixed
// code and returns a fixed 503; no value, variable name or error message goes to a response body or a log line.

import { fixtureOverrides } from "../fixtures/bind";
import { fixtureMode, fixtureWorld } from "../fixtures/mode";
import { loadAliases } from "./aliases";
import { createReaderCache, type KvStore } from "./cache";
import { createCostGuard, parseLimits } from "./cost";
import { loadSuppressions } from "./evidence";
import type { ReaderDeps } from "./handlers";
import type { FetchLike } from "./images";
import { MemoryKv } from "./kv/memory";
import { UpstashKv } from "./kv/upstash";
import { consoleLogger, safeLog, type ReaderLogger } from "./log";
import { anthropicClient, type ModelClient } from "./model";
import { loadPageIndex } from "./pageIndex";
import { loadKnownStreets } from "./streetNames";
import { upstashCredentials } from "../resolver/cache/upstash";

export type ReaderEnv = Readonly<Record<string, string | undefined>>;

/** Why the reader could not be bound. Fixed codes: they never carry a value. */
export type BindFailure = "store_misconfigured" | "store_required_in_production" | "fixture_refused";

export type Binding = { ok: true; deps: ReaderDeps } | { ok: false; reason: BindFailure };

/** Test seams. The routes pass none of them. */
export interface BindOverrides {
  pageIndex?: ReaderDeps["pageIndex"];
  aliases?: ReaderDeps["aliases"];
  knownStreets?: ReaderDeps["knownStreets"];
  suppressions?: ReaderDeps["suppressions"];
  fetch?: FetchLike;
  now?: () => number;
  log?: ReaderLogger;
  /** Replaces `anthropicClient`. Tests use it so that no real client is ever built. */
  makeClient?: (apiKey: string) => ModelClient;
  /** Replaces the process-wide `MemoryKv`. */
  memoryStore?: KvStore;
  /** Replaces `env.REMOVAL_HASH_SECRET` as the key of the New_Lookup limit's Client_Key (Fixture_Mode, tests). */
  secret?: string | null;
  /** Replaces the address as the identity of the Client_Key (Fixture_Mode). */
  limitIdentity?: ReaderDeps["limitIdentity"];
  /** The coverage of a cached reading that is not the Household_Crop (Fixture_Mode's Household_Fixture). */
  readingCoverage?: ReaderDeps["readingCoverage"];
}

const MEMORY_KEY = Symbol.for("previous-occupants.reader.memoryKv");

/**
 * The one in-memory store of this process. It sits on `globalThis`, not in a module variable, because the
 * bundler may give each route file its own copy of this module, and the lookup, scan and read routes must see
 * the same Lookup records. Not shared across processes or serverless instances (see the header).
 */
export function sharedMemoryKv(): MemoryKv {
  const holder = globalThis as unknown as Record<symbol, MemoryKv | undefined>;
  return (holder[MEMORY_KEY] ??= new MemoryKv());
}

/** Drops the process-wide memory store. For tests. */
export function resetSharedMemoryKv(): void {
  delete (globalThis as unknown as Record<symbol, MemoryKv | undefined>)[MEMORY_KEY];
}

const present = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";

const STORE_VARS = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"] as const;

/** True for a deployment on Vercel's production build (also a preview): serverless instances, no shared memory. */
export function isServerlessProduction(env: ReaderEnv): boolean {
  return env.NODE_ENV === "production" && present(env.VERCEL);
}

/** Late-bound, so a test (or the platform) can replace `globalThis.fetch`. */
const globalFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

let warnedMemory = false;

/** One real client per key and instance, so the SDK is loaded and built once. Held in memory only. */
let clientFor: { key: string; client: ModelClient } | null = null;
function sharedClient(apiKey: string): ModelClient {
  if (clientFor === null || clientFor.key !== apiKey) clientFor = { key: apiKey, client: anthropicClient(apiKey) };
  return clientFor.client;
}

function bindStore(env: ReaderEnv, o: BindOverrides, log: ReaderLogger): { ok: true; store: KvStore } | { ok: false; reason: BindFailure } {
  const creds = upstashCredentials(env);
  if (creds !== null) {
    try {
      return { ok: true, store: new UpstashKv(creds.url, creds.token, { logger: log }) };
    } catch {
      return { ok: false, reason: "store_misconfigured" }; // malformed URL: nothing about it is reported
    }
  }
  // No complete pair. A variable that is set without its partner is a mistake, not "no Upstash".
  if (STORE_VARS.some((k) => present(env[k]))) return { ok: false, reason: "store_misconfigured" };
  if (o.memoryStore === undefined && isServerlessProduction(env)) return { ok: false, reason: "store_required_in_production" };
  if (!warnedMemory && o.memoryStore === undefined) {
    warnedMemory = true;
    console.warn("reader: no Upstash store configured; lookup state is in memory (one process only, not for production)");
  }
  return { ok: true, store: o.memoryStore ?? sharedMemoryKv() };
}

/** Variables that Fixture_Mode never passes on: the model key, the Upstash pair (both spellings) and the money limit. */
const FIXTURE_DROPPED_VARS = ["ANTHROPIC_API_KEY", ...STORE_VARS, "READER_DAILY_BUDGET_USD"] as const;

/** The environment of a Fixture_Mode binding: no Anthropic key, no Upstash variable, no budget (Req 24.1). */
export function sanitizedFixtureEnv(env: ReaderEnv): ReaderEnv {
  const out: Record<string, string | undefined> = { ...env };
  for (const k of FIXTURE_DROPPED_VARS) delete out[k];
  return out;
}

/**
 * The `ReaderDeps` for one request, from the environment object the route passes in. Never throws: a failure is
 * `{ ok: false }` and the route answers 503 `reader_unavailable` (`readerUnavailableResponse`).
 *
 * Fixture_Mode (experience Req 24): `READER_FIXTURES=1` with `VERCEL_ENV=production` is refused (`fixture_refused` is
 * logged, nothing is bound). Otherwise it binds the sanitized environment with the fixture overrides (memory store,
 * no-network fetch). A caller's own overrides still win, for tests.
 */
export function bindReader(env: ReaderEnv, overrides: BindOverrides = {}): Binding {
  const mode = fixtureMode(env);
  if (mode === "refused") {
    safeLog(overrides.log ?? consoleLogger, { code: "fixture_refused" });
    return { ok: false, reason: "fixture_refused" };
  }
  if (mode === "on") return bindWith(sanitizedFixtureEnv(env), { ...fixtureOverrides(fixtureWorld(env)), ...overrides });
  return bindWith(env, overrides);
}

function bindWith(env: ReaderEnv, overrides: BindOverrides): Binding {
  const log = overrides.log ?? consoleLogger;
  const bound = bindStore(env, overrides, log);
  if (!bound.ok) {
    safeLog(log, { code: "reader_unavailable" });
    return bound;
  }
  const store = bound.store;
  const now = overrides.now ?? Date.now;
  const limits = parseLimits({
    dailyBudgetUsd: env.READER_DAILY_BUDGET_USD,
    maxPages: env.READER_MAX_PAGES,
    maxCalls: env.READER_MAX_CALLS,
  });
  const apiKey = env.ANTHROPIC_API_KEY;
  let model: ModelClient | null = null;
  if (present(apiKey)) {
    model = overrides.makeClient !== undefined ? overrides.makeClient(apiKey.trim()) : sharedClient(apiKey.trim());
  }
  return {
    ok: true,
    deps: {
      pageIndex: overrides.pageIndex ?? loadPageIndex,
      aliases: overrides.aliases ?? loadAliases,
      knownStreets: overrides.knownStreets ?? loadKnownStreets,
      suppressions: overrides.suppressions ?? loadSuppressions,
      cache: createReaderCache(store, log),
      store,
      model,
      pageCap: limits.maxPages,
      createGuard: (lookupId) => createCostGuard({ store, lookupId, limits, now, log }),
      fetch: overrides.fetch ?? globalFetch,
      now,
      log,
      // The New_Lookup limit's key (experience Req 29.5). Trimmed; blank is unset. Never logged.
      secret: overrides.secret !== undefined ? overrides.secret : present(env.REMOVAL_HASH_SECRET) ? env.REMOVAL_HASH_SECRET.trim() : null,
      limitIdentity: overrides.limitIdentity,
      readingCoverage: overrides.readingCoverage,
    },
  };
}
