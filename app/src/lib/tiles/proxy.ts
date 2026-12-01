// Tile_Proxy request handler (nyc-map Req 8, 9.6 to 9.9, 10, 11.1 to 11.3; design section 2).
//
// Server only. The route file `app/api/tiles/[layer]/[z]/[x]/[y]/route.ts` only wires this to Next.js with
// the process environment and `globalThis.fetch` (this file never reads the environment itself: it gets
// `deps.env`); tests call `handleTileRequest` with an injected `fetch`, so a mocked
// upstream never goes through the global fetch (which the NYC guard of the Component_Tests blocks).
//
// Order of work:
//   1. method: GET and HEAD only, else 405
//   2. validation (pure, before any fetch and before sharp): else 404 `{"error":"not_found"}`
//   3. Fixture_Mode: `refused` -> 503 and `fixture_refused`; `on` -> the Fixture_Tile_Set only, no network
//   4. `NYC_API_KEY` unset -> Fallback_Tile, `no-store`, `tiles_unconfigured`, no upstream request
//   5. upstream fetch (key only in `Ocp-Apim-Subscription-Key`, 8 s abort, 1 MB streamed cap, no retry), toning
//
// Secrecy (Req 10.7, 10.8): the key is read from `deps.env` at request time and used only as one request header
// value. No upstream header, body or error message reaches the response or a log line: every failure becomes a
// Fallback_Tile, and `logTile` takes only a code, the layer, z, the upstream status and the elapsed ms.

import "server-only";
import { fixtureMode, type FixtureEnv } from "../fixtures/mode";
import { fallbackHead, fallbackTileBytes, type FallbackKind } from "./fallback";
import { readFixtureTile } from "./fixtureTiles";
import { logTile, type TileLogFields } from "./log";
import { upstreamUrl } from "./tms";
import { inkTile, toneTile, toneVersion } from "./tone";
import { outsideSurvey, type TileAddress, validateTileRequest } from "./validate";

/** Upstream timeout (Req 10.4). */
export const UPSTREAM_TIMEOUT_MS = 8000;
/** Upstream body cap (Req 10.1). */
export const UPSTREAM_MAX_BYTES = 1024 * 1024;

/** Lifetime of a toned tile whose `v` is the current Tone_Version (Req 9.6) and of one whose `v` is not (Req 9.7). */
export const TONED_CURRENT_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
  "CDN-Cache-Control": "public, max-age=31536000, immutable",
});
export const TONED_STALE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=300, s-maxage=300",
  "CDN-Cache-Control": "public, max-age=300",
});

export interface TileRouteParams {
  layer: string;
  z: string;
  x: string;
  y: string;
}

export interface TileProxyDeps {
  /** The environment, read at request time (`NYC_API_KEY`, `READER_FIXTURES`, `VERCEL_ENV`). */
  env: FixtureEnv;
  /** The upstream fetch. Only ever called with `upstreamUrl(addr)`. */
  fetch: typeof fetch;
  /** Fixture_Tile_Set root; defaults to the committed set. */
  fixtureRoot?: string;
  /** Milliseconds clock for the elapsed time in log lines. */
  now?: () => number;
  /** Upstream timeout; defaults to 8 s. Tests may shorten it. */
  timeoutMs?: number;
}

const NOSNIFF = { "X-Content-Type-Options": "nosniff" } as const;

function jsonResponse(body: object, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...NOSNIFF, ...extra },
  });
}

/** 405 for every method but GET and HEAD (Req 8.5). */
export function tileMethodNotAllowed(): Response {
  return jsonResponse({ error: "method_not_allowed" }, 405, { Allow: "GET, HEAD" });
}

function notFound(): Response {
  return jsonResponse({ error: "not_found" }, 404);
}

function body(bytes: Uint8Array, head: boolean): BodyInit | null {
  return head ? null : (bytes as Uint8Array<ArrayBuffer>);
}

function fallbackResponse(kind: FallbackKind, head: boolean): Response {
  const h = fallbackHead(kind);
  return new Response(body(fallbackTileBytes(), head), { status: h.status, headers: { ...h.headers } });
}

function tonedResponse(jpeg: Uint8Array, current: boolean, head: boolean): Response {
  return new Response(body(jpeg, head), {
    status: 200,
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(jpeg.byteLength),
      ...NOSNIFF,
      ...(current ? TONED_CURRENT_HEADERS : TONED_STALE_HEADERS),
    },
  });
}

/** True when the request carries exactly one `v` and it equals the current Tone_Version. */
function isCurrentVersion(search: URLSearchParams): boolean {
  const vs = search.getAll("v");
  return vs.length === 1 && vs[0] === toneVersion();
}

type UpstreamResult =
  | { ok: true; bytes: Uint8Array; status: number }
  | { ok: false; kind: FallbackKind; status?: number };

/** Releases an unread upstream body. Never throws. */
async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* nothing to release */
  }
}

/** Reads the body up to `max` bytes; null when it is larger (the stream is cancelled). */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await discard(res);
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
      try {
        await reader.cancel();
      } catch {
        /* already closed */
      }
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

async function fetchUpstream(addr: TileAddress, key: string, deps: TileProxyDeps): Promise<UpstreamResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS);
  let status: number | undefined;
  try {
    const res = await deps.fetch(upstreamUrl(addr), {
      method: "GET",
      headers: { "Ocp-Apim-Subscription-Key": key },
      signal: controller.signal,
      // A redirect would carry the key header to another URL: refuse it (counted as an upstream error).
      redirect: "error",
      cache: "no-store",
    });
    status = res.status;
    if (status === 404) {
      await discard(res);
      return { ok: false, kind: "tile_upstream_no_imagery", status };
    }
    if (status === 429) {
      await discard(res); // no retry (Req 10.2)
      return { ok: false, kind: "tile_upstream_rate_limited", status };
    }
    if (status !== 200) {
      await discard(res);
      return { ok: false, kind: "tile_upstream_error", status };
    }
    const bytes = await readCapped(res, UPSTREAM_MAX_BYTES);
    if (bytes === null) return { ok: false, kind: "tile_upstream_error", status };
    return { ok: true, bytes, status };
  } catch {
    // The error is dropped, not wrapped or rethrown: its message may carry upstream text.
    return { ok: false, kind: timedOut ? "tile_upstream_timeout" : "tile_upstream_error", status };
  } finally {
    clearTimeout(timer);
  }
}

/** Handles one Tile_Proxy request. Never throws; never returns an HTML page, a stack trace or an upstream body. */
export async function handleTileRequest(
  req: Request,
  params: TileRouteParams,
  deps: TileProxyDeps,
): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return tileMethodNotAllowed();
  const head = method === "HEAD";

  let search: URLSearchParams;
  try {
    search = new URL(req.url).searchParams;
  } catch {
    return notFound();
  }
  const v = validateTileRequest({ ...params, searchKeys: [...search.keys()], toneValues: search.getAll("tone") });
  if (!v.ok) return notFound();
  const addr = v.addr;

  const now = deps.now ?? (() => performance.now());
  const start = now();
  const fields = (status?: number): TileLogFields => ({
    layer: addr.layer,
    z: addr.z,
    ...(status === undefined ? {} : { status }),
    ms: Math.max(0, now() - start),
  });
  const fallback = (kind: FallbackKind, status?: number): Response => {
    logTile(kind, fields(status));
    return fallbackResponse(kind, head);
  };

  try {
    const current = isCurrentVersion(search);
    const mode = fixtureMode(deps.env);
    if (mode === "refused") {
      logTile("fixture_refused", fields());
      return jsonResponse({ error: "unavailable" }, 503);
    }

    // A tile outside its layer's survey (a 1924 tile off Manhattan, nyc-map task 25): the ink ground, nothing fetched.
    if (outsideSurvey(addr)) return tonedResponse(await inkTile(), current, head);

    let raw: Uint8Array;
    let status: number | undefined;
    if (mode === "on") {
      const tile = await readFixtureTile(addr, deps.fixtureRoot === undefined ? {} : { root: deps.fixtureRoot });
      if (!tile.ok) return fallback("tile_fixture_missing");
      raw = tile.bytes;
    } else {
      const key = deps.env.NYC_API_KEY;
      if (typeof key !== "string" || key.trim() === "") return fallback("tiles_unconfigured");
      const up = await fetchUpstream(addr, key, deps);
      if (!up.ok) return fallback(up.kind, up.status);
      raw = up.bytes;
      status = up.status;
    }

    let jpeg: Uint8Array;
    try {
      jpeg = await toneTile(raw, addr.layer, addr, v.tone);
    } catch {
      return fallback("tile_decode_failed", status);
    }
    return tonedResponse(jpeg, current, head);
  } catch {
    // Unexpected: still an image, never a stack trace (Req 10.6).
    return fallback("tile_upstream_error");
  }
}
