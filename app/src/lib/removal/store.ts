// Removal_Request storage and abuse limits (experience Req 21.2, 21.5, 21.6).
//
//   rm:v1:req:<YYYY-MM-DD>:<n>      the request as JSON, expires 90 days after creation (Req 21.2)
//   rm:v1:day:<YYYY-MM-DD>          accepted requests of that UTC day; also the sequence for <n>
//   rm:v1:rl:<clientKey>:<bucket>   accepted requests of one Client_Key in a 600 s bucket; expires after 600 s (Req 21.6)
//
// Both counters are incremented first and compared afterwards (atomic), then given back when the request is refused.
// The Client_Key appears only in the counter key. The request holds no IP, no key and no hash of either.
import type { KvStore } from "../reader/cache";
import type { RemovalFields } from "./validate";

export const REMOVAL_PREFIX = "rm:v1:";
export const REMOVAL_TTL_SEC = 90 * 86400;
/** The day counter outlives the newest request it numbers by one day, so every listed number resolves. */
export const DAY_COUNTER_TTL_SEC = REMOVAL_TTL_SEC + 86400;
export const CLIENT_WINDOW_SEC = 600;
export const CLIENT_LIMIT = 5;
export const DAY_LIMIT = 100;

/** What is stored under a `rm:v1:req:` key. */
export interface RemovalRequest extends RemovalFields {
  v: 1;
  id: string;
  /** ISO 8601, UTC. */
  created: string;
}

export type Admission = "ok" | "client_limit" | "day_limit";

/** `YYYY-MM-DD` of a time in UTC. */
export const utcDay = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);
export const dayKey = (day: string): string => `${REMOVAL_PREFIX}day:${day}`;
export const requestKey = (day: string, n: number): string => `${REMOVAL_PREFIX}req:${day}:${n}`;
export const clientBucketKey = (key: string, nowMs: number): string =>
  `${REMOVAL_PREFIX}rl:${key}:${Math.floor(nowMs / 1000 / CLIENT_WINDOW_SEC)}`;

/**
 * Admits a request atomically: count it first (INCR is atomic), then compare with the limit. Two simultaneous requests at
 * the limit cannot both pass, because each compares a total that already includes its own increment. A refused request
 * gives its counts back (best effort), so refusals neither use up the window nor leave gaps in the day's numbering.
 * "ok" carries the number the request got that day. Throws when the store fails.
 */
export async function admitRemoval(
  kv: KvStore,
  key: string,
  nowMs: number,
): Promise<{ admission: "ok"; n: number } | { admission: "client_limit" | "day_limit" }> {
  const refund = async (k: string, ttl: number): Promise<void> => {
    try {
      await kv.incrBy(k, -1, ttl);
    } catch {
      /* a counter left one too high errs on the side of the limit */
    }
  };
  const clientKeyName = clientBucketKey(key, nowMs);
  const mine = await kv.incrBy(clientKeyName, 1, CLIENT_WINDOW_SEC);
  if (mine > CLIENT_LIMIT) {
    await refund(clientKeyName, CLIENT_WINDOW_SEC);
    return { admission: "client_limit" };
  }
  const day = dayKey(utcDay(nowMs));
  let n: number;
  try {
    n = await kv.incrBy(day, 1, DAY_COUNTER_TTL_SEC);
  } catch (e) {
    await refund(clientKeyName, CLIENT_WINDOW_SEC);
    throw e;
  }
  if (n > DAY_LIMIT) {
    await refund(day, DAY_COUNTER_TTL_SEC);
    await refund(clientKeyName, CLIENT_WINDOW_SEC);
    return { admission: "day_limit" };
  }
  return { admission: "ok", n };
}

/** Stores an admitted request under the number `admitRemoval` gave it. Throws when the store fails. */
export async function saveRemoval(kv: KvStore, request: RemovalRequest, n: number, nowMs: number): Promise<void> {
  await kv.set(requestKey(utcDay(nowMs), n), JSON.stringify(request), REMOVAL_TTL_SEC);
}

/** The request under a stored value, or null when it is empty (a deleted request) or not a version-1 request. */
export function parseRemovalRequest(text: string | null): RemovalRequest | null {
  if (text === null || text === "") return null;
  try {
    const o = JSON.parse(text) as Partial<RemovalRequest> | null;
    if (o === null || typeof o !== "object" || o.v !== 1 || typeof o.id !== "string" || typeof o.created !== "string") return null;
    return o as RemovalRequest;
  } catch {
    return null;
  }
}
