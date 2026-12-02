// The Thumb_Route, `GET /api/photo/thumb?io=<IO_uuid>&t=<Thumb_Token>` (nyc-map task 30.2, Req 67.3). Server only.
// Downloads and serves the portal's 150×150 thumbnail unchanged.

import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fixtureMode, type FixtureEnv } from "../fixtures/mode";
import { ARCHIVE_ORIGIN, IO_RE } from "./archive";
import { ARCHIVE_USER_AGENT, MAX_IN_FLIGHT, MAX_WAITING, type Gate } from "./photoRoute";
import { type PhotoStore } from "./store";
import { photoTokenSecret, verifyThumbToken } from "./token";

export const THUMB_TIMEOUT_MS = 8000;
export const THUMB_MAX_BYTES = 256 * 1024;
export const DAILY_THUMB_CAP = 6000;

export const THUMB_FOUND_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
  "CDN-Cache-Control": "public, max-age=31536000, immutable",
});
export const THUMB_NONE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=86400, s-maxage=86400",
  "CDN-Cache-Control": "public, max-age=86400",
});
export const THUMB_BUSY_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=60, s-maxage=60",
  "Retry-After": "60",
});
export const THUMB_FAILED_HEADERS = Object.freeze({ "Cache-Control": "no-store" });

const NOSNIFF = { "X-Content-Type-Options": "nosniff" } as const;

function json(body: object, status: number, headers: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...NOSNIFF, ...headers },
  });
}

const notFound = (): Response => json({ error: "not_found" }, 404, THUMB_NONE_HEADERS);
const busy = (error: "busy" | "capped"): Response => json({ error }, 503, THUMB_BUSY_HEADERS);
const failed = (): Response => json({ error: "unavailable" }, 502, THUMB_FAILED_HEADERS);

export const THUMB_LOG_CODES = ["thumb_ok", "thumb_bad_request", "thumb_capped", "thumb_upstream_error", "fixture_refused"] as const;
export type ThumbLogCode = (typeof THUMB_LOG_CODES)[number];

export interface ThumbLogFields {
  ms: number;
  status?: number;
}

export function formatThumbLog(code: ThumbLogCode, f: ThumbLogFields): string {
  const keep: Record<string, number | string> = { code };
  for (const k of ["ms", "status"] as const) {
    const v = f[k];
    if (typeof v === "number" && Number.isFinite(v)) keep[k] = Math.round(v);
  }
  return `thumb ${JSON.stringify(keep)}`;
}

export interface ThumbQuery {
  io: string;
  token: string;
}

export function parseThumbQuery(params: URLSearchParams): ThumbQuery | null {
  const io = params.get("io");
  const token = params.get("t");
  if (!io || !IO_RE.test(io) || !token || !/^[0-9a-f]{16}$/.test(token)) return null;
  return { io, token };
}

async function readFixtureThumbnail(cwd: string, io: string): Promise<Uint8Array | null> {
  try {
    const bytes = await readFile(path.join(cwd, "tests", "fixtures", "thumbs", `${io}.png`));
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } catch {
    return null;
  }
}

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

function utcDay(clock: () => number): string {
  const d = new Date(clock());
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export interface ThumbRouteDeps {
  env: FixtureEnv;
  fetch: typeof fetch;
  store?: PhotoStore;
  gate?: Gate;
  clock?: () => number;
  now?: () => number;
  fixtureRoot?: string;
  timeoutMs?: number;
  dailyCap?: number;
  log?: (line: string) => void;
}

export async function handleThumbRequest(req: Request, deps: ThumbRouteDeps): Promise<Response> {
  const now = deps.now ?? (() => performance.now());
  const start = now();
  const log = (code: ThumbLogCode, status?: number): void =>
    (deps.log ?? console.info)(formatThumbLog(code, { ms: now() - start, status }));

  const mode = fixtureMode(deps.env);
  if (mode === "refused") {
    log("fixture_refused");
    return busy("capped");
  }

  let q: ThumbQuery | null;
  try {
    q = parseThumbQuery(new URL(req.url).searchParams);
  } catch {
    q = null;
  }
  if (!q) {
    log("thumb_bad_request");
    return notFound();
  }

  const secret = photoTokenSecret(deps.env);
  if (!secret || !verifyThumbToken(q.io, q.token, secret)) {
    log("thumb_bad_request");
    return notFound();
  }

  if (mode === "on") {
    const bytes = await readFixtureThumbnail(deps.fixtureRoot ?? process.cwd(), q.io);
    if (!bytes) {
      log("thumb_bad_request");
      return notFound();
    }
    log("thumb_ok");
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(bytes.byteLength),
        ...NOSNIFF,
        ...THUMB_FOUND_HEADERS,
      },
    });
  }

  // Check daily cap and increment
  if (deps.store) {
    const clock = deps.clock ?? Date.now;
    const day = utcDay(clock);
    const count = await deps.store.countFetch(`thumb:${day}`);
    if (count > (deps.dailyCap ?? DAILY_THUMB_CAP)) {
      log("thumb_capped");
      return busy("capped");
    }
  }

  // Try gate
  if (deps.gate) {
    const entered = await deps.gate.enter();
    if (!entered) {
      log("thumb_capped");
      return busy("busy");
    }
  }

  try {
    const url = `${ARCHIVE_ORIGIN}/download/thumbnail/${q.io}?fallback-thumbnail=1`;
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, deps.timeoutMs ?? THUMB_TIMEOUT_MS);

    let status: number | undefined;
    try {
      const res = await deps.fetch(url, {
        method: "GET",
        headers: { "User-Agent": ARCHIVE_USER_AGENT, Accept: "*/*" },
        signal: ac.signal,
        cache: "no-store",
      });
      status = res.status;
      clearTimeout(timer);

      if (status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        log("thumb_upstream_error", status);
        return failed();
      }

      const contentType = res.headers.get("content-type");
      if (!contentType || (!contentType.includes("image/png") && !contentType.includes("image/jpeg"))) {
        await res.body?.cancel().catch(() => undefined);
        log("thumb_upstream_error", status);
        return failed();
      }

      const bytes = await readCapped(res, THUMB_MAX_BYTES);
      if (!bytes) {
        log("thumb_upstream_error", status);
        return failed();
      }

      log("thumb_ok", status);
      return new Response(bytes as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(bytes.byteLength),
          ...NOSNIFF,
          ...THUMB_FOUND_HEADERS,
        },
      });
    } catch (err) {
      clearTimeout(timer);
      log("thumb_upstream_error", status);
      return failed();
    }
  } finally {
    if (deps.gate) deps.gate.leave();
  }
}
