// The Photo_Route, `GET /api/photo?bbl=<BBL>` (nyc-map Req 62.1, 62.2, 62.7 to 62.10; design "Lot_Photo"). Server only.
//
// The route file `app/api/photo/route.ts` binds this to the process environment, the global fetch and the Lot_Index; tests call
// `handlePhotoRequest` with an injected fetch, so the Component_Tests never reach the Archives.
//
// Order of work:
//   1. method GET (HEAD through GET), else 405; `bbl` first, then optionally the current `v`, a Photo_Token `t` and
//      `meta=1`, nothing else; a BBL of the five boroughs; else 404 (cached a day)
//   2. Fixture_Mode: `refused` -> 503; `on` -> the Fixture_Photo_Set only, no network
//   3. no lookups of made-up numbers, else 404: a Manhattan BBL must be a Lot_Index lot or a Landmark_Photo lot (task 28,
//      both in `lotBbls`); a lot of another borough must
//      carry the Photo_Token the Here_Route gave its tap (lib/photos/token.ts; nyc-map task 27)
//   4. the Photo_Store: a lot known to have no photo -> 404; a known record skips the search
//   5. the daily cap and the concurrency gate (gentle on the city's site), else 503
//   6. search the portal by file name, download the record (8 s, 15 s, 10 MB cap, no retry), trim and resize
//   7. 200 image/jpeg cached for a year at the CDN (the resized copy is what the CDN keeps), 404 no photo, 502 failed
//   `meta=1` (task 27): the search only, no download; 200 `{"title": "58 Brooklyn Avenue" | null}` (the Archives' 1940
//   title of the record, kept with it in the Photo_Store), cached 30 days; 404 no photo
//
// Concurrent requests for one lot share one archive fetch. A log line holds a code and timings only: no URL, no BBL,
// no upstream body, no store URL or token.

import "server-only";
import { fixtureMode, type FixtureEnv } from "../fixtures/mode";
import { upstashCredentials } from "../resolver/cache/upstash";
import { archiveDownloadUrl, archiveFileName, archiveSearchUrl, CITY_PHOTO_BBL_RE, IO_RE, PHOTO_BBL_RE, PHOTO_TOKEN_RE, PHOTO_URL_VERSION } from "./archive";
import { readFixturePhoto } from "./fixturePhotos";
import { resizePhoto } from "./resize";
import { findRecord } from "./search";
import { MemoryPhotoStore, NONE, UpstashPhotoStore, type PhotoStore } from "./store";
import { photoTokenSecret, verifyPhotoToken } from "./token";

export const SEARCH_TIMEOUT_MS = 8000;
export const DOWNLOAD_TIMEOUT_MS = 15000;
export const SEARCH_MAX_BYTES = 2 * 1024 * 1024;
export const DOWNLOAD_MAX_BYTES = 10 * 1024 * 1024;
/**
 * Archive lookups per UTC day across all instances (counted in the Photo_Store). 800, not 3,000 (1 Dec 2026): a resize
 * costs about 0.25 s of CPU, so even a crawler at the cap every day stays near 1.7 CPU-hours a month, well inside the
 * Vercel Hobby plan's 4, and the site can't be paused for judges by photo traffic. A resized photo is CDN-cached for a
 * year, so repeat taps never count.
 */
export const DAILY_FETCH_CAP = 800;
/** Archive lookups at once on one instance, and how many may wait for a turn. */
export const MAX_IN_FLIGHT = 4;
export const MAX_WAITING = 24;
/** No identifying detail: a generic client name. */
export const ARCHIVE_USER_AGENT = "Mozilla/5.0 (compatible; history-map/1.0)";

export const PHOTO_FOUND_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
  "CDN-Cache-Control": "public, max-age=31536000, immutable",
});
export const PHOTO_NONE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=86400, s-maxage=86400",
  "CDN-Cache-Control": "public, max-age=86400",
});
/** The meta answer (the record's title): stable, but the Archives may retitle; a month. */
export const PHOTO_META_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=2592000, s-maxage=2592000",
  "CDN-Cache-Control": "public, max-age=2592000",
});
export const PHOTO_BUSY_HEADERS = Object.freeze({ "Cache-Control": "public, max-age=60, s-maxage=60", "Retry-After": "60" });
export const PHOTO_FAILED_HEADERS = Object.freeze({ "Cache-Control": "no-store" });

export const PHOTO_LOG_CODES = [
  "photo_found",
  "photo_none",
  "photo_upstream_error",
  "photo_upstream_timeout",
  "photo_decode_failed",
  "photo_capped",
  "photo_busy",
  "photo_lot_index_unavailable",
  "photo_fixture_missing",
  "fixture_refused",
] as const;
export type PhotoLogCode = (typeof PHOTO_LOG_CODES)[number];

export interface PhotoLogFields {
  ms: number;
  search_ms?: number;
  download_ms?: number;
  resize_ms?: number;
  bytes?: number;
  status?: number;
}

export function formatPhotoLog(code: PhotoLogCode, f: PhotoLogFields): string {
  const keep: Record<string, number | string> = { code };
  for (const k of ["ms", "search_ms", "download_ms", "resize_ms", "bytes", "status"] as const) {
    const v = f[k];
    if (typeof v === "number" && Number.isFinite(v)) keep[k] = Math.round(v);
  }
  return `photo ${JSON.stringify(keep)}`;
}

/** At most `max` tasks at once, `waiting` more queued; beyond that `enter` answers false at once. */
export class Gate {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  constructor(
    private readonly max: number = MAX_IN_FLIGHT,
    private readonly waiting: number = MAX_WAITING,
  ) {}
  async enter(): Promise<boolean> {
    if (this.active < this.max) {
      this.active++;
      return true;
    }
    if (this.queue.length >= this.waiting) return false;
    await new Promise<void>((resolve) => this.queue.push(resolve));
    return true;
  }
  leave(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.active = Math.max(0, this.active - 1);
  }
}

export interface PhotoRouteDeps {
  env: FixtureEnv;
  /** The archive fetch (and the Photo_Store's, when it is Upstash). */
  fetch: typeof fetch;
  /** The Manhattan lots that may be looked up: the Lot_Index's BBLs and the Landmark_Photo lots. Rejects when the Lot_Index can't be read. */
  lotBbls: () => Promise<ReadonlySet<string>>;
  store?: PhotoStore;
  gate?: Gate;
  /** Wall clock in ms, for the day of the cap. */
  clock?: () => number;
  /** Monotonic ms, for the timings in log lines. */
  now?: () => number;
  fixtureRoot?: string;
  searchTimeoutMs?: number;
  downloadTimeoutMs?: number;
  dailyCap?: number;
  resize?: (bytes: Uint8Array) => Promise<Uint8Array>;
  log?: (line: string) => void;
}

const NOSNIFF = { "X-Content-Type-Options": "nosniff" } as const;

function json(body: object, status: number, headers: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...NOSNIFF, ...headers } });
}

const notFound = (): Response => json({ error: "not_found" }, 404, PHOTO_NONE_HEADERS);
const noPhoto = (): Response => json({ error: "no_photo" }, 404, PHOTO_NONE_HEADERS);
const busy = (error: "busy" | "capped"): Response => json({ error }, 503, PHOTO_BUSY_HEADERS);
const failed = (status: 502 | 503): Response => json({ error: "unavailable" }, status, PHOTO_FAILED_HEADERS);
const metaJson = (title: string | null): Response => json({ title }, 200, PHOTO_META_HEADERS);

function image(jpeg: Uint8Array): Response {
  return new Response(jpeg as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.byteLength), ...NOSNIFF, ...PHOTO_FOUND_HEADERS },
  });
}

export function photoMethodNotAllowed(): Response {
  return json({ error: "method_not_allowed" }, 405, { "Cache-Control": "no-store", Allow: "GET, HEAD" });
}

export interface PhotoQuery {
  bbl: string;
  /** The Photo_Token of a lot outside Manhattan, or null. */
  token: string | null;
  /** `meta=1`: the record's title, not the photo. */
  meta: boolean;
}

/**
 * A query of `bbl` first, then optionally `v` (the current PHOTO_URL_VERSION), `t` (16 hex) and `meta=1`, each once,
 * in that order (the order `photoPath` and `photoMetaPath` write), and nothing else; a BBL of the five boroughs. Else
 * null.
 */
export function parsePhotoQuery(params: URLSearchParams): PhotoQuery | null {
  const keys = [...params.keys()];
  if (keys[0] !== "bbl") return null;
  const order = ["bbl", "v", "t", "meta"];
  let at = 0;
  for (const k of keys) {
    const i = order.indexOf(k);
    if (i < at) return null; // unknown, repeated or out of order
    at = i + 1;
  }
  if (params.has("v") && params.get("v") !== PHOTO_URL_VERSION) return null;
  const token = params.get("t");
  if (token !== null && !PHOTO_TOKEN_RE.test(token)) return null;
  if (params.has("meta") && params.get("meta") !== "1") return null;
  const bbl = params.get("bbl") ?? "";
  return CITY_PHOTO_BBL_RE.test(bbl) ? { bbl, token, meta: params.has("meta") } : null;
}

/** A Photo_Store record: `IO_<uuid>`, then a tab and the Archives' title when known (task 27); or null. */
export function parseRecord(value: string | null): { io: string; title: string | null } | null {
  if (value === null) return null;
  const [io, ...rest] = value.split("\t");
  if (!IO_RE.test(io)) return null;
  const title = rest.join("\t").trim();
  return { io, title: title || null };
}

export const recordValue = (io: string, title: string | null): string => (title ? `${io}\t${title.replace(/[\t\r\n]+/g, " ").trim()}` : io);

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

type Get = { ok: true; bytes: Uint8Array; status: number } | { ok: false; timeout: boolean; status?: number };

async function get(deps: PhotoRouteDeps, url: string, timeoutMs: number, max: number): Promise<Get> {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);
  let status: number | undefined;
  try {
    const res = await deps.fetch(url, { method: "GET", headers: { "User-Agent": ARCHIVE_USER_AGENT, Accept: "*/*" }, signal: ac.signal, cache: "no-store" });
    status = res.status;
    if (status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, timeout: false, status };
    }
    const bytes = await readCapped(res, max);
    return bytes === null ? { ok: false, timeout: false, status } : { ok: true, bytes, status };
  } catch {
    return { ok: false, timeout: timedOut, status };
  } finally {
    clearTimeout(timer);
  }
}

const isJpeg = (b: Uint8Array): boolean => b.byteLength > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

type Lookup =
  | { kind: "found"; jpeg: Uint8Array; fields: PhotoLogFields }
  | { kind: "meta"; title: string | null; fields: PhotoLogFields }
  | { kind: "none"; fields: PhotoLogFields }
  | { kind: "failed"; code: "photo_upstream_error" | "photo_upstream_timeout" | "photo_decode_failed"; fields: PhotoLogFields };

async function lookUp(
  bbl: string,
  known: string | null,
  store: PhotoStore,
  deps: PhotoRouteDeps,
  now: () => number,
  start: number,
  metaOnly = false,
): Promise<Lookup> {
  const fields: PhotoLogFields = { ms: 0 };
  const done = <T extends Lookup>(l: T): T => ({ ...l, fields: { ...l.fields, ms: now() - start } });
  let io = known;
  if (io === null) {
    const t = now();
    const page = await get(deps, archiveSearchUrl(bbl), deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS, SEARCH_MAX_BYTES);
    fields.search_ms = now() - t;
    if (!page.ok) return done({ kind: "failed", code: page.timeout ? "photo_upstream_timeout" : "photo_upstream_error", fields: { ...fields, status: page.status } });
    const record = findRecord(new TextDecoder().decode(page.bytes), archiveFileName(bbl));
    if (!record) {
      await store.putRecord(bbl, NONE);
      return done({ kind: "none", fields });
    }
    io = record.io;
    await store.putRecord(bbl, recordValue(io, record.title));
    if (metaOnly) return done({ kind: "meta", title: record.title, fields });
  }
  const t = now();
  const file = await get(deps, archiveDownloadUrl(io), deps.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS, DOWNLOAD_MAX_BYTES);
  fields.download_ms = now() - t;
  if (!file.ok) {
    // A record that went away: forget it, so the next request searches again.
    if (file.status === 404 || file.status === 410) await store.putRecord(bbl, "");
    return done({ kind: "failed", code: file.timeout ? "photo_upstream_timeout" : "photo_upstream_error", fields: { ...fields, status: file.status } });
  }
  if (!isJpeg(file.bytes)) return done({ kind: "failed", code: "photo_decode_failed", fields });
  const r = now();
  try {
    const jpeg = await (deps.resize ?? resizePhoto)(file.bytes);
    return done({ kind: "found", jpeg, fields: { ...fields, resize_ms: now() - r, bytes: jpeg.byteLength } });
  } catch {
    return done({ kind: "failed", code: "photo_decode_failed", fields });
  }
}

// Shared by every request on this instance (the route file passes no store or gate).
const memoryStore = new MemoryPhotoStore();
let upstash: { key: string; store: PhotoStore } | null = null;
const sharedGate = new Gate();
type Outcome = Lookup | { kind: "capped" } | { kind: "busy" };
/** True when the lot may be looked up: in Manhattan one of `lotBbls` (Lot_Index and Landmark_Photo lots), or any Manhattan BBL with a valid Photo_Token; elsewhere a lot with its Photo_Token. */
async function allowed(q: PhotoQuery, deps: PhotoRouteDeps): Promise<boolean | "lot_index_unavailable"> {
  if (!PHOTO_BBL_RE.test(q.bbl)) return verifyPhotoToken(q.bbl, q.token, photoTokenSecret(deps.env));
  // Manhattan: admit lots in lotBbls OR with a valid token (task 30.2)
  if (verifyPhotoToken(q.bbl, q.token, photoTokenSecret(deps.env))) return true;
  try {
    return (await deps.lotBbls()).has(q.bbl);
  } catch {
    return "lot_index_unavailable";
  }
}
const pending = new Map<string, Promise<Outcome>>();

function storeFor(deps: PhotoRouteDeps): PhotoStore {
  if (deps.store) return deps.store;
  const creds = upstashCredentials(deps.env);
  if (!creds) return memoryStore;
  if (!upstash || upstash.key !== creds.url) {
    upstash = { key: creds.url, store: new UpstashPhotoStore(creds.url, creds.token, { fetch: deps.fetch, fallback: memoryStore }) };
  }
  return upstash.store;
}

/** Handles one Photo_Route request. Never throws; never returns an upstream body or an error message. */
export async function handlePhotoRequest(req: Request, deps: PhotoRouteDeps): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return photoMethodNotAllowed();
  const now = deps.now ?? (() => performance.now());
  const start = now();
  const log = (code: PhotoLogCode, f: Partial<PhotoLogFields> = {}): void => (deps.log ?? console.info)(formatPhotoLog(code, { ms: now() - start, ...f }));
  try {
    let q: PhotoQuery | null;
    try {
      q = parsePhotoQuery(new URL(req.url).searchParams);
    } catch {
      q = null;
    }
    if (q === null) return notFound();
    const { bbl, meta } = q;

    const mode = fixtureMode(deps.env);
    if (mode === "refused") {
      log("fixture_refused");
      return failed(503);
    }
    if (mode === "on") {
      // The same rule as live (a lot outside Manhattan needs its token), then the Fixture_Photo_Set only.
      if (!PHOTO_BBL_RE.test(bbl) && !verifyPhotoToken(bbl, q.token, photoTokenSecret(deps.env))) return notFound();
      const f = await readFixturePhoto(bbl, deps.fixtureRoot);
      if (f.ok) return meta ? metaJson(f.title) : image(f.bytes);
      if (f.reason !== "none" && f.reason !== "not_listed") log("photo_fixture_missing");
      return noPhoto();
    }

    const ok = await allowed(q, deps);
    if (ok === "lot_index_unavailable") {
      log("photo_lot_index_unavailable");
      return failed(503);
    }
    if (!ok) return notFound();

    const store = storeFor(deps);
    const known = await store.getRecord(bbl);
    if (known === NONE) return noPhoto();
    const parsed = parseRecord(known);
    // The title is known with the record: no archive request (a record kept before titles were stored has none).
    if (meta && parsed) return metaJson(parsed.title);
    const record = parsed ? parsed.io : null;

    // Set before any await, so a second request for the lot finds this one's job.
    const jobKey = meta ? `meta:${bbl}` : bbl;
    let job = pending.get(jobKey);
    if (!job) {
      const gate = deps.gate ?? sharedGate;
      const day = new Date((deps.clock ?? Date.now)()).toISOString().slice(0, 10);
      const run = async (): Promise<Outcome> => {
        if ((await store.countFetch(day)) > (deps.dailyCap ?? DAILY_FETCH_CAP)) return { kind: "capped" };
        if (!(await gate.enter())) return { kind: "busy" };
        try {
          return await lookUp(bbl, record, store, deps, now, start, meta);
        } finally {
          gate.leave();
        }
      };
      const p = run().finally(() => pending.delete(jobKey));
      job = p;
      pending.set(jobKey, p);
    }
    const result = await job;
    if (result.kind === "capped" || result.kind === "busy") {
      log(result.kind === "capped" ? "photo_capped" : "photo_busy");
      return busy(result.kind);
    }
    if (result.kind === "found") {
      log("photo_found", result.fields);
      return image(result.jpeg);
    }
    if (result.kind === "meta") {
      log("photo_found", result.fields);
      return metaJson(result.title);
    }
    if (result.kind === "none") {
      log("photo_none", result.fields);
      return noPhoto();
    }
    log(result.code, result.fields);
    return failed(502);
  } catch {
    log("photo_upstream_error");
    return failed(502);
  }
}
