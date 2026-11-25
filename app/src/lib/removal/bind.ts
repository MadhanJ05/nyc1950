// Binds the Removal_Route (experience design section 13). Takes the environment object from the route file.
//
//   READER_FIXTURES=1, VERCEL_ENV=production   refused: null (503)
//   READER_FIXTURES=1                          one in-memory store per process; the Upstash variables are ignored
//   a complete Upstash pair                    UpstashKv (the same choice rule as the reader: `upstashCredentials`)
//   half a pair or a malformed URL             null (503)
//   no Upstash variable                        in-memory store, except on Vercel production, where it is refused (503)
//
// `REMOVAL_HASH_SECRET` is passed on trimmed; the handler answers 503 when it is missing (Req 21.7). It is never logged.
import { fixtureMode } from "../fixtures/mode";
import type { KvStore } from "../reader/cache";
import { MemoryKv } from "../reader/kv/memory";
import { UpstashKv } from "../reader/kv/upstash";
import { silentLogger } from "../reader/log";
import { loadPageIndex } from "../reader/pageIndex";
import { upstashCredentials } from "../resolver/cache/upstash";
import { defaultRandomId, defaultRemovalLog, type RemovalDeps } from "./handler";

export type RemovalEnv = Readonly<Record<string, string | undefined>>;

/** Test seams. The route passes none of them. */
export type RemovalOverrides = Partial<RemovalDeps>;

const MEMORY_KEY = Symbol.for("previous-occupants.removal.memoryKv");

/** The one in-memory store of removals in this process (on `globalThis`: the bundler may duplicate this module). */
export function sharedRemovalMemoryKv(): MemoryKv {
  const holder = globalThis as unknown as Record<symbol, MemoryKv | undefined>;
  return (holder[MEMORY_KEY] ??= new MemoryKv());
}

/** Drops the process-wide store. For tests. */
export function resetSharedRemovalMemoryKv(): void {
  delete (globalThis as unknown as Record<symbol, MemoryKv | undefined>)[MEMORY_KEY];
}

const present = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";
const STORE_VARS = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"] as const;

function bindStore(env: RemovalEnv): KvStore | null {
  const mode = fixtureMode(env);
  if (mode === "refused") return null;
  if (mode === "on") return sharedRemovalMemoryKv();
  const creds = upstashCredentials(env);
  if (creds !== null) {
    try {
      return new UpstashKv(creds.url, creds.token, { logger: silentLogger });
    } catch {
      return null;
    }
  }
  if (STORE_VARS.some((k) => present(env[k]))) return null;
  if (env.NODE_ENV === "production" && present(env.VERCEL)) return null; // memory is per serverless instance
  return sharedRemovalMemoryKv();
}

/** The dependencies of one request, or null when no store can be bound (the handler answers 503). Never throws. */
export function bindRemoval(env: RemovalEnv, overrides: RemovalOverrides = {}): RemovalDeps | null {
  const store = overrides.store ?? bindStore(env);
  if (store === null) return null;
  return {
    store,
    secret: "secret" in overrides ? overrides.secret : present(env.REMOVAL_HASH_SECRET) ? env.REMOVAL_HASH_SECRET.trim() : undefined,
    pageIndex: overrides.pageIndex ?? loadPageIndex,
    now: overrides.now ?? Date.now,
    randomId: overrides.randomId ?? defaultRandomId,
    log: overrides.log ?? defaultRemovalLog,
  };
}
