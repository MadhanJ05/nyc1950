// Removal_Request storage and abuse limits (experience Req 21.2, 21.5, 21.6).
//
//   rm:v1:req:<YYYY-MM-DD>:<n>      the request as JSON, expires 90 days after creation (Req 21.2)
//   rm:v1:day:<YYYY-MM-DD>          accepted requests of that UTC day; also the sequence for <n>
//   rm:v1:rl:<clientKey>:<bucket>   accepted requests of one Client_Key in a 600 s bucket; expires after 600 s (Req 21.6)
//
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

const count = (v: string | null): number => {
  const n = v === null ? 0 : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Reads both counters. Writes nothing. Throws when the store fails. */
export async function checkLimits(kv: KvStore, key: string, nowMs: number): Promise<Admission> {
  const [mine, today] = await kv.mget([clientBucketKey(key, nowMs), dayKey(utcDay(nowMs))]);
  if (count(mine) >= CLIENT_LIMIT) return "client_limit";
  if (count(today) >= DAY_LIMIT) return "day_limit";
  return "ok";
}

/**
 * Stores an accepted request and counts it against the day and against the Client_Key. Throws when the store fails.
 * Returns the number the request got that day.
 */
export async function saveRemoval(kv: KvStore, key: string, request: RemovalRequest, nowMs: number): Promise<number> {
  const day = utcDay(nowMs);
  const n = await kv.incrBy(dayKey(day), 1, DAY_COUNTER_TTL_SEC);
  await kv.set(requestKey(day, n), JSON.stringify(request), REMOVAL_TTL_SEC);
  await kv.incrBy(clientBucketKey(key, nowMs), 1, CLIENT_WINDOW_SEC);
  return n;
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
