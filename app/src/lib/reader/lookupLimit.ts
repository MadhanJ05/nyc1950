// Per-client limit on New_Lookups (experience Req 29, Req 16.4). Called by `handleLookup` after validation and before
// `startLookup`: a refused request starts no Lookup, makes no S3 request and no model call.
//
// A Cache_Served_Lookup is one the reader completes from the Reader_Cache with no model call: the scan is finished from
// cached scans alone, and every Page of the read plan has a cached reading and a cached header. It is never counted and
// never limited (29.2, 29.3). Every other Lookup is a New_Lookup.
//
// Counters: `rd:v1:rl:lookup:<Client_Key>:<bucket>`, one per 10-minute bucket (`floor(now / 600 s)`), TTL 3900 s. The
// limit is 10 New_Lookups over the current and the five previous buckets, so the effective window is 50 to 60 minutes
// (design open point 4). The Client_Key is an HMAC of the address (`removal/clientKey.ts`); no raw address is stored or
// logged (29.4). The read and the increment are not one atomic step, so two simultaneous requests can pass at the limit.
import { clientIp, clientKey } from "../removal/clientKey";
import { format as formatStreetKey } from "../resolver/streetKey";
import type { PageRef } from "./cache";
import type { ReaderDeps } from "./handlers";
import { buildLookupRecord, emptyInputs, progress, readPlan, type KnownStreetSets, type LookupInputs } from "./lookup";
import type { AliasIndex } from "./match";
import type { PageIndex } from "./pageIndex";
import type { LookupRecord, LookupRequest } from "./types";

/** New_Lookups allowed per Client_Key in the window (29.1). */
export const NEW_LOOKUP_LIMIT = 10;
/** Bucket length in milliseconds (10 minutes). */
export const BUCKET_MS = 600_000;
/** Buckets summed: the current one and the five before it. */
export const BUCKET_COUNT = 6;
/** Expiry of a counter, in seconds: the 3600 s window plus one bucket of slack. Under the 24 h of Req 29.4. */
export const COUNTER_TTL_SEC = 3900;

/** `rd:v1:rl:lookup:<Client_Key>:<bucket>`. */
export const lookupLimitKey = (key: string, bucket: number): string => `rd:v1:rl:lookup:${key}:${bucket}`;

export type Admission = "ok" | "rate_limited" | "unavailable";

/** What `admitLookup` needs beyond the request: the loaded static data of the request. */
export interface AdmitContext {
  pageIndex: PageIndex;
  aliases: AliasIndex;
  /** The Known_Street_Set of every scanned ED of the record, as the scan and result use them. Absent: no snap. */
  known?: (record: LookupRecord, inputs: LookupInputs) => Promise<KnownStreetSets>;
}

type AdmitDeps = Pick<ReaderDeps, "cache" | "store" | "now" | "randomId" | "secret" | "limitIdentity">;

/**
 * True when the reader would complete this Lookup with no model call: the pure `progress()` over the cached scans has
 * nothing left to scan and every Page of `readPlan()` has a cached reading and a cached header.
 */
export async function cacheServed(record: LookupRecord, deps: Pick<AdmitDeps, "cache">, ctx: AdmitContext): Promise<boolean> {
  const refs: PageRef[] = record.eds.flatMap((e) => e.pages.map((p) => ({ ed: e.ed, file: p.file })));
  const scans = await deps.cache.getScans(refs);
  const inputs = emptyInputs();
  const map = new Map(inputs.scans);
  refs.forEach((r, i) => {
    const s = scans[i];
    if (s) map.set(`${r.ed}|${r.file}`, s);
  });
  const withScans: LookupInputs = { ...inputs, scans: map };
  const known = ctx.known === undefined ? undefined : await ctx.known(record, withScans);
  const p = progress(record, withScans, ctx.aliases, { stop: null, known });
  if (p.next !== null) return false;
  const plan = readPlan(p.matches, record.request.eds);
  for (const page of plan) {
    // A suppressed header does not count as cached: the reader still asks the model for an uncached one.
    const [reading, header] = await Promise.all([deps.cache.getReading(page), deps.cache.getHeader(page)]);
    if (reading === null || header === null) return false;
  }
  return true;
}

/**
 * Decides whether a validated lookup request may start (Req 29).
 *   "ok"           a Cache_Served_Lookup (no counter read or written), or a New_Lookup under the limit (counted).
 *   "rate_limited" the Client_Key has started 10 New_Lookups in the window: the handler answers 429.
 *   "unavailable"  a New_Lookup with no `deps.secret`, or a counter that cannot be moved: the handler answers 503.
 * Throws when the cached scans cannot be tested for a reason other than a store error (a store error reads as a miss,
 * which makes the Lookup a New_Lookup).
 */
export async function admitLookup(req: Request, v: LookupRequest, deps: AdmitDeps, ctx: AdmitContext): Promise<Admission> {
  const record = buildLookupRecord(v, { pageIndex: ctx.pageIndex, now: deps.now, randomId: deps.randomId });
  const secret = deps.secret;
  if (secret === undefined) return "ok"; // no limiter configured (see `ReaderDeps.secret`)
  if (await cacheServed(record, deps, ctx)) return "ok";
  if (secret === null || secret.trim() === "") return "unavailable";

  const identity = deps.limitIdentity !== undefined ? deps.limitIdentity(req, formatStreetKey(record.street_key)) : clientIp(req);
  const key = clientKey(identity, secret);
  const bucket = Math.floor(deps.now() / BUCKET_MS);
  const keys = Array.from({ length: BUCKET_COUNT }, (_, i) => lookupLimitKey(key, bucket - i));
  // Atomic admission: count this New_Lookup first (INCR is atomic), then compare the total with the limit. Two requests at
  // the limit cannot both pass, because each sees a total that already includes the other's increment or its own.
  let mine: number;
  try {
    mine = await deps.store.incrBy(keys[0]!, 1, COUNTER_TTL_SEC);
  } catch {
    return "unavailable"; // a counter that cannot be moved must not let a New_Lookup through
  }
  let earlier: (string | null)[];
  try {
    earlier = await deps.store.mget(keys.slice(1));
  } catch (e) {
    await refund(deps.store, keys[0]!);
    throw e;
  }
  const before = earlier.reduce((sum, c) => sum + (c !== null && Number.isInteger(Number(c)) ? Number(c) : 0), 0);
  if (mine + before > NEW_LOOKUP_LIMIT) {
    await refund(deps.store, keys[0]!); // a refused attempt does not count against the window
    return "rate_limited";
  }
  return "ok";
}

/** Takes back one count. Best effort: a failure leaves the counter one too high, which errs on the side of the limit. */
async function refund(store: AdmitDeps["store"], key: string): Promise<void> {
  try {
    await store.incrBy(key, -1, COUNTER_TTL_SEC);
  } catch {
    /* see above */
  }
}
