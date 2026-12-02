// The Block_Route, `GET /api/block?bbl=<BBL>[&t=<Photo_Token>]` (nyc-map task 30.3, Req 67.1; design section 28). Server
// only. Every 1939–41 photo of the lot's block, in lot order, for the Block_Walk.
//
// The route file `app/api/block/route.ts` binds this to the process environment, the global fetch and the Lot_Index;
// tests call `handleBlockRequest` with an injected fetch, so the Component_Tests never reach the Archives.
//
// Order of work:
//   1. method GET (HEAD through GET), else 405; `bbl` first, then optionally a Photo_Token `t`, nothing else; a BBL of
//      the five boroughs; else 404 (cached a day)
//   2. Fixture_Mode `refused` -> 503; no Photo_Token secret -> 404 (no listing could be signed)
//   3. the same admission as the Photo_Route: a Manhattan BBL in `lotBbls` or with its Photo_Token, any other borough's
//      with its Photo_Token; else 404
//   4. Fixture_Mode `on`: the recorded listing `tests/fixtures/blocks/<boro>-<block5>.json` only, no network
//   5. the Photo_Store's listing of the block (`ph:v2:blk:v1:<boro><block5>`, 30 days), else the portal: the block's
//      search pages in order until a page has fewer than 24 results, at most 12; each under the Photo_Route's search
//      timeout, size cap and user agent, inside the shared Gate, and each one lookup against DAILY_FETCH_CAP
//   6. only the block's own identifiers, one per lot (the plain file, else the first lettered one), in lot order; each
//      lot's record seeded in the Photo_Store, so its photo request skips the search
//   7. 200 `{ boro, block, lots: [{ bbl, lot, title, t, thumb }] }`, cached 30 days at the CDN
//
// The stored listing (cache and fixture) holds each lot's number, record and title only; the Photo_Token and the
// Thumb_Token are signed on every answer with this environment's key, so a fixture recorded anywhere verifies under
// the E2E run's key and a changed key never leaves stale tokens in the store. A log line holds a code and numbers only.

import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fixtureMode, type FixtureEnv } from "../fixtures/mode";
import { upstashCredentials } from "../resolver/cache/upstash";
import { blockLotOf, CITY_PHOTO_BBL_RE, PHOTO_BBL_RE, PHOTO_TOKEN_RE } from "./archive";
import { block5, blockLots, blockSearchUrl, listingKey, lotBbl, MAX_PAGES, PAGE_SIZE, readListing, type ListedLot, type StoredListing } from "./blockList";
import { ARCHIVE_USER_AGENT, DAILY_FETCH_CAP, Gate, recordValue, SEARCH_MAX_BYTES, SEARCH_TIMEOUT_MS } from "./photoRoute";
import { parseSearchPage, type ArchiveRecord } from "./search";

export { blockLots, blockSearchUrl, listingKey, lotBbl, MAX_PAGES, PAGE_SIZE, readListing, type ListedLot, type StoredListing, type StoredLot } from "./blockList";
import { MemoryPhotoStore, UpstashPhotoStore, type PhotoStore } from "./store";
import { photoToken, photoTokenSecret, thumbToken, verifyPhotoToken } from "./token";

export const LISTING_TTL_S = 30 * 24 * 3600;

export const BLOCK_FOUND_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=2592000, s-maxage=2592000",
  "CDN-Cache-Control": "public, max-age=2592000",
});
export const BLOCK_NONE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=86400, s-maxage=86400",
  "CDN-Cache-Control": "public, max-age=86400",
});
export const BLOCK_BUSY_HEADERS = Object.freeze({ "Cache-Control": "public, max-age=60, s-maxage=60", "Retry-After": "60" });
export const BLOCK_FAILED_HEADERS = Object.freeze({ "Cache-Control": "public, max-age=3600, s-maxage=3600" });
const NOSNIFF = { "X-Content-Type-Options": "nosniff" } as const;

export const BLOCK_LOG_CODES = [
  "block_ok",
  "block_cached",
  "block_bad_request",
  "block_not_admitted",
  "block_capped",
  "block_busy",
  "block_upstream_error",
  "block_upstream_timeout",
  "block_lot_index_unavailable",
  "block_fixture_missing",
  "fixture_refused",
] as const;
export type BlockLogCode = (typeof BLOCK_LOG_CODES)[number];

export interface BlockLogFields {
  ms: number;
  lots?: number;
  pages?: number;
  status?: number;
}

export function formatBlockLog(code: BlockLogCode, f: BlockLogFields): string {
  const keep: Record<string, number | string> = { code };
  for (const k of ["ms", "lots", "pages", "status"] as const) {
    const v = f[k];
    if (typeof v === "number" && Number.isFinite(v)) keep[k] = Math.round(v);
  }
  return `block ${JSON.stringify(keep)}`;
}

export interface BlockQuery {
  bbl: string;
  token: string | null;
}

/** `bbl` first, then optionally `t`, nothing else; a BBL of the five boroughs and a 16-hex token. */
export function parseBlockQuery(params: URLSearchParams): BlockQuery | null {
  const keys = [...params.keys()];
  if (keys[0] !== "bbl" || keys.length > 2 || (keys.length === 2 && keys[1] !== "t")) return null;
  const bbl = params.get("bbl") ?? "";
  if (!CITY_PHOTO_BBL_RE.test(bbl)) return null;
  const token = params.get("t");
  if (token !== null && !PHOTO_TOKEN_RE.test(token)) return null;
  return { bbl, token };
}

/** The answer's lots, each signed with this environment's key. */
export function signListing(listing: StoredListing, secret: string): { boro: number; block: number; lots: ListedLot[] } {
  return {
    boro: listing.boro,
    block: listing.block,
    lots: listing.lots.map((l) => {
      const bbl = lotBbl(listing.boro, listing.block, l.lot);
      return { bbl, lot: l.lot, title: l.title, t: photoToken(bbl, secret), thumb: `/api/photo/thumb?io=${l.io}&t=${thumbToken(l.io, secret)}` };
    }),
  };
}

export interface BlockRouteDeps {
  env: FixtureEnv;
  fetch: typeof fetch;
  /** The Manhattan lots that may be looked up (the Photo_Route's): rejects when the Lot_Index can't be read. */
  lotBbls: () => Promise<ReadonlySet<string>>;
  store?: PhotoStore;
  gate?: Gate;
  clock?: () => number;
  now?: () => number;
  fixtureRoot?: string;
  searchTimeoutMs?: number;
  dailyCap?: number;
  log?: (line: string) => void;
}

function json(body: object, status: number, headers: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...NOSNIFF, ...headers } });
}
const notFound = (): Response => json({ error: "not_found" }, 404, BLOCK_NONE_HEADERS);
const busy = (error: "busy" | "capped" | "unavailable"): Response => json({ error }, 503, BLOCK_BUSY_HEADERS);
const failed = (): Response => json({ error: "unavailable" }, 502, BLOCK_FAILED_HEADERS);

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

const memoryStore = new MemoryPhotoStore();
let upstash: { key: string; store: PhotoStore } | null = null;
const sharedGate = new Gate();

function storeFor(deps: BlockRouteDeps): PhotoStore {
  if (deps.store) return deps.store;
  const creds = upstashCredentials(deps.env);
  if (!creds) return memoryStore;
  if (!upstash || upstash.key !== `${creds.url}\u0000${creds.token}`) {
    upstash = { key: `${creds.url}\u0000${creds.token}`, store: new UpstashPhotoStore(creds.url, creds.token, { fetch: deps.fetch, fallback: memoryStore }) };
  }
  return upstash.store;
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

type Fetched = { kind: "ok"; records: ArchiveRecord[]; pages: number } | { kind: "capped" } | { kind: "failed"; status?: number; timeout?: boolean };

/** The block's search pages, in order, until a short page or MAX_PAGES. */
async function searchBlock(boro: number, block: number, deps: BlockRouteDeps, store: PhotoStore): Promise<Fetched> {
  const records: ArchiveRecord[] = [];
  const day = utcDay((deps.clock ?? Date.now)());
  const cap = deps.dailyCap ?? DAILY_FETCH_CAP;
  for (let page = 1; page <= MAX_PAGES; page++) {
    if ((await store.countFetch(day)) > cap) return { kind: "capped" };
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS);
    try {
      const res = await deps.fetch(blockSearchUrl(boro, block, page), {
        headers: { "User-Agent": ARCHIVE_USER_AGENT, Accept: "text/html" },
        signal: ac.signal,
        cache: "no-store",
      });
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        return { kind: "failed", status: res.status };
      }
      const bytes = await readCapped(res, SEARCH_MAX_BYTES);
      if (!bytes) return { kind: "failed", status: 200 };
      const items = parseSearchPage(new TextDecoder("utf-8").decode(bytes));
      records.push(...items);
      if (items.length < PAGE_SIZE) return { kind: "ok", records, pages: page };
    } catch {
      return { kind: "failed", timeout: timedOut };
    } finally {
      clearTimeout(timer);
    }
  }
  return { kind: "ok", records, pages: MAX_PAGES };
}

export async function handleBlockRequest(req: Request, deps: BlockRouteDeps): Promise<Response> {
  const now = deps.now ?? (() => performance.now());
  const start = now();
  const log = (code: BlockLogCode, f: Omit<BlockLogFields, "ms"> = {}): void => (deps.log ?? console.info)(formatBlockLog(code, { ms: now() - start, ...f }));

  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return json({ error: "method_not_allowed" }, 405, { "Cache-Control": "no-store", Allow: "GET, HEAD" });
  const q = parseBlockQuery(new URL(req.url).searchParams);
  if (!q) {
    log("block_bad_request");
    return notFound();
  }
  const mode = fixtureMode(deps.env);
  if (mode === "refused") {
    log("fixture_refused");
    return json({ error: "fixture_refused" }, 503, { "Cache-Control": "no-store" });
  }
  const secret = photoTokenSecret(deps.env);
  if (!secret) {
    log("block_not_admitted");
    return notFound();
  }
  if (!verifyPhotoToken(q.bbl, q.token, secret)) {
    if (!PHOTO_BBL_RE.test(q.bbl)) {
      log("block_not_admitted");
      return notFound();
    }
    let lots: ReadonlySet<string>;
    try {
      lots = await deps.lotBbls();
    } catch {
      log("block_lot_index_unavailable");
      return busy("unavailable");
    }
    if (!lots.has(q.bbl)) {
      log("block_not_admitted");
      return notFound();
    }
  }

  const { boro, block } = blockLotOf(q.bbl);

  if (mode === "on") {
    const file = path.join(deps.fixtureRoot ?? process.cwd(), "tests", "fixtures", "blocks", `${boro}-${block5(block)}.json`);
    const listing = readListing(await readFile(file, "utf8").catch(() => null), boro, block);
    if (!listing) {
      log("block_fixture_missing");
      return notFound();
    }
    log("block_ok", { lots: listing.lots.length });
    return json(signListing(listing, secret), 200, BLOCK_FOUND_HEADERS);
  }

  const store = storeFor(deps);
  const key = listingKey(boro, block);
  const cached = readListing(await store.getValue(key), boro, block);
  if (cached) {
    log("block_cached", { lots: cached.lots.length });
    return json(signListing(cached, secret), 200, BLOCK_FOUND_HEADERS);
  }

  const gate = deps.gate ?? sharedGate;
  if (!(await gate.enter())) {
    log("block_busy");
    return busy("busy");
  }
  let fetched: Fetched;
  try {
    fetched = await searchBlock(boro, block, deps, store);
  } finally {
    gate.leave();
  }
  if (fetched.kind === "capped") {
    log("block_capped");
    return busy("capped");
  }
  if (fetched.kind === "failed") {
    log(fetched.timeout ? "block_upstream_timeout" : "block_upstream_error", { status: fetched.status });
    return failed();
  }

  const listing: StoredListing = { boro, block, lots: blockLots(fetched.records, boro, block) };
  // A lost write only costs one more archive search later.
  await Promise.all([
    store.putValue(key, JSON.stringify(listing), LISTING_TTL_S),
    ...listing.lots.map((l) => store.putRecord(lotBbl(boro, block, l.lot), recordValue(l.io, l.title)).catch(() => undefined)),
  ]).catch(() => undefined);
  log("block_ok", { lots: listing.lots.length, pages: fetched.pages });
  return json(signListing(listing, secret), 200, BLOCK_FOUND_HEADERS);
}
