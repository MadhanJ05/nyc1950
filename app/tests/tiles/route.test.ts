// Tile_Proxy example tests (nyc-map task 3.13; Req 8.5, 9.6, 9.7, 9.9, 10.1 to 10.6, 11.1 to 11.3, 34.3).
//
// No network: the upstream is a mock injected into `handleTileRequest` (`deps.fetch`), never the global fetch, and
// the global fetch is spied on to show that nothing else is called (the noNycApi guard of tests/setup stays on).
// The key is a fake generated per run. Fixture_Mode uses a temporary Fixture_Tile_Set under tests/results/tmp/
// (`makeTmpDir`, removed after every test), passed as `deps.fixtureRoot`; the committed set (task 4.4) is not used.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as routeModule from "@/app/api/tiles/[layer]/[z]/[x]/[y]/route";
import { fallbackTileBytes } from "@/lib/tiles/fallback";
import { fixtureTileKey } from "@/lib/tiles/fixtureTiles";
import {
  handleTileRequest,
  UPSTREAM_MAX_BYTES,
  UPSTREAM_TIMEOUT_MS,
  type TileProxyDeps,
  type TileRouteParams,
} from "@/lib/tiles/proxy";
import { toneVersion } from "@/lib/tiles/tone";
import type { TileAddress } from "@/lib/tiles/validate";
import { makeTmpDir } from "../ui/tmpDir";

const FAKE_KEY = `fake-nyc-key-${randomBytes(8).toString("hex")}`;
// The z16 tile holding 74 E 7th St (inside the Manhattan_Tile_Bounds).
const ADDR: TileAddress = { layer: "1951", z: 16, x: 19299, y: 24636 };
const PARAMS: TileRouteParams = { layer: "1951", z: "16", x: "19299", y: "24636" };
const url = (q = "") => `http://localhost/api/tiles/1951/16/19299/24636${q}`;
const req = (q = "", method = "GET") => new Request(url(q), { method });

let GRAY: Uint8Array;
async function grayJpeg(): Promise<Uint8Array> {
  const buf = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 120, g: 110, b: 100 } } })
    .jpeg()
    .toBuffer();
  return new Uint8Array(buf);
}

/** Headers an upstream might send; none may reach the response (Req 9.9). */
const UPSTREAM_HEADERS = {
  "content-type": "image/png",
  "cache-control": "private, max-age=5",
  etag: '"upstream-etag"',
  "last-modified": "Tue, 01 Jan 2002 00:00:00 GMT",
  "set-cookie": "session=upstream",
  "x-upstream": "1",
  "access-control-allow-origin": "*",
};

const upstreamOk = () =>
  vi.fn<typeof fetch>(async () => new Response(GRAY.slice() as Uint8Array<ArrayBuffer>, { status: 200, headers: UPSTREAM_HEADERS }));
const upstreamStatus = (status: number) =>
  vi.fn<typeof fetch>(async () => new Response("upstream body text", { status, headers: UPSTREAM_HEADERS }));

function deps(over: Partial<TileProxyDeps> = {}): TileProxyDeps {
  return { env: { NYC_API_KEY: FAKE_KEY }, fetch: vi.fn<typeof fetch>(), ...over };
}

let info: MockInstance<typeof console.info>;
let globalFetch: MockInstance<typeof fetch>;

/** The parsed tile log lines written during the test. */
function logs(): Record<string, unknown>[] {
  return info.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
}

function headerMap(res: Response): Record<string, string> {
  return Object.fromEntries([...res.headers.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The exact headers of a Fallback_Tile with a lifetime of `n` seconds. */
const fallbackHeaders = (n: number) => ({
  "cache-control": `public, max-age=${n}, s-maxage=${n}`,
  "cdn-cache-control": `public, max-age=${n}`,
  "content-length": String(fallbackTileBytes().byteLength),
  "content-type": "image/png",
  "x-content-type-options": "nosniff",
  "x-tile-fallback": "1",
});

/** Asserts a Fallback_Tile response: status 200, the exact headers, the frozen PNG bytes (an image, Req 10.6). */
async function expectFallback(res: Response, headers: Record<string, string>): Promise<void> {
  expect(res.status).toBe(200);
  expect(headerMap(res)).toEqual(headers);
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect(bytes).toEqual(fallbackTileBytes());
  const meta = await sharp(Buffer.from(bytes)).metadata();
  expect([meta.format, meta.width, meta.height]).toEqual(["png", 256, 256]);
}

beforeEach(async () => {
  GRAY ??= await grayJpeg();
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  globalFetch = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  expect(globalFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("methods and query (Req 8.5, 8.3)", () => {
  it("answers 405 with Allow for every method but GET and HEAD, from the handler and the route exports", async () => {
    const d = deps();
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const res = await handleTileRequest(req("", method), PARAMS, d);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
      expect(await res.json()).toEqual({ error: "method_not_allowed" });
    }
    for (const fn of [routeModule.POST, routeModule.PUT, routeModule.PATCH, routeModule.DELETE, routeModule.OPTIONS]) {
      const res = fn();
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    }
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs()).toEqual([]);
  });

  it("answers 404 not_found for an extra query key, with no upstream request and no log", async () => {
    const d = deps({ fetch: upstreamOk() });
    for (const q of ["?v=1&x=2", "?foo=1", `?v=${toneVersion()}&key=${FAKE_KEY}`]) {
      const res = await handleTileRequest(req(q), PARAMS, d);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs()).toEqual([]);
  });
});

describe("toned tiles: cache headers by v, no upstream header (Req 9.6, 9.7, 9.9)", () => {
  const TONED_CURRENT = {
    "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable",
    "cdn-cache-control": "public, max-age=31536000, immutable",
    "content-type": "image/jpeg",
    "x-content-type-options": "nosniff",
  };
  const TONED_STALE = {
    "cache-control": "public, max-age=300, s-maxage=300",
    "cdn-cache-control": "public, max-age=300",
    "content-type": "image/jpeg",
    "x-content-type-options": "nosniff",
  };

  it("a current v gets the one-year immutable lifetime in Cache-Control (with s-maxage) and CDN-Cache-Control", async () => {
    const up = upstreamOk();
    const res = await handleTileRequest(req(`?v=${toneVersion()}`), PARAMS, deps({ fetch: up }));
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(headerMap(res)).toEqual({ ...TONED_CURRENT, "content-length": String(bytes.byteLength) });
    const meta = await sharp(Buffer.from(bytes)).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 256, 256]);
    expect(up).toHaveBeenCalledTimes(1);
    expect(logs()).toEqual([]);
  });

  it.each([
    ["missing", ""],
    ["different", "?v=00000000"],
    ["empty", "?v="],
    ["repeated", `?v=${toneVersion()}&v=${toneVersion()}`],
  ])("a %s v gets the 300 s lifetime in Cache-Control (with s-maxage) and CDN-Cache-Control", async (_, q) => {
    const res = await handleTileRequest(req(q), PARAMS, deps({ fetch: upstreamOk() }));
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(headerMap(res)).toEqual({ ...TONED_STALE, "content-length": String(bytes.byteLength) });
  });

  it("HEAD sends the same headers with no body", async () => {
    const res = await handleTileRequest(req(`?v=${toneVersion()}`, "HEAD"), PARAMS, deps({ fetch: upstreamOk() }));
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(res.headers.get("cache-control")).toBe(TONED_CURRENT["cache-control"]);
    expect(res.headers.get("cdn-cache-control")).toBe(TONED_CURRENT["cdn-cache-control"]);
  });

  it("copies no upstream header and sends the key only as Ocp-Apim-Subscription-Key", async () => {
    const up = upstreamOk();
    const res = await handleTileRequest(req(`?v=${toneVersion()}`), PARAMS, deps({ fetch: up }));
    for (const name of Object.keys(UPSTREAM_HEADERS)) {
      if (name === "content-type" || name === "cache-control") continue; // set by the proxy, checked below
      expect(res.headers.get(name)).toBeNull();
    }
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).not.toContain("private");
    expect(res.headers.get("etag")).toBeNull();
    const [calledUrl, init] = up.mock.calls[0];
    expect(String(calledUrl)).not.toContain(FAKE_KEY);
    expect(init?.headers).toEqual({ "Ocp-Apim-Subscription-Key": FAKE_KEY });
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("upstream failures answer a Fallback_Tile (Req 10.1 to 10.6)", () => {
  it.each([500, 502, 503, 400, 403, 401, 301])("status %i: max-age 60 and tile_upstream_error (10.1)", async (status) => {
    const up = upstreamStatus(status);
    await expectFallback(await handleTileRequest(req(), PARAMS, deps({ fetch: up })), fallbackHeaders(60));
    expect(up).toHaveBeenCalledTimes(1);
    expect(logs()).toEqual([{ code: "tile_upstream_error", layer: "1951", z: 16, status, ms: expect.any(Number) }]);
  });

  it("a fetch that throws: max-age 60 and tile_upstream_error with no status (10.1)", async () => {
    const up = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed: upstream says <html>stack</html>");
    });
    const res = await handleTileRequest(req(), PARAMS, deps({ fetch: up }));
    await expectFallback(res, fallbackHeaders(60));
    expect(logs()).toEqual([{ code: "tile_upstream_error", layer: "1951", z: 16, ms: expect.any(Number) }]);
  });

  it.each([
    ["no Content-Length", {}],
    ["a declared Content-Length over 1 MB", { "content-length": String(UPSTREAM_MAX_BYTES + 1) }],
  ])("a body over 1 MB with %s: max-age 60 and tile_upstream_error (10.1)", async (_, headers) => {
    const big = new Uint8Array(UPSTREAM_MAX_BYTES + 1).fill(0x41);
    const up = vi.fn<typeof fetch>(async () => {
      const r = new Response(big as Uint8Array<ArrayBuffer>, { status: 200 });
      for (const [k, v] of Object.entries(headers)) r.headers.set(k, v);
      return r;
    });
    await expectFallback(await handleTileRequest(req(), PARAMS, deps({ fetch: up })), fallbackHeaders(60));
    expect(logs()).toEqual([{ code: "tile_upstream_error", layer: "1951", z: 16, status: 200, ms: expect.any(Number) }]);
  });

  it("a 200 body that is not an image: max-age 60 and tile_decode_failed (10.1)", async () => {
    const up = vi.fn<typeof fetch>(async () => new Response("<html><body>Error</body></html>", { status: 200, headers: UPSTREAM_HEADERS }));
    const res = await handleTileRequest(req(), PARAMS, deps({ fetch: up }));
    await expectFallback(res, fallbackHeaders(60));
    expect(logs()).toEqual([{ code: "tile_decode_failed", layer: "1951", z: 16, status: 200, ms: expect.any(Number) }]);
  });

  it("429: max-age 60, tile_upstream_rate_limited and no retry (10.2)", async () => {
    const up = upstreamStatus(429);
    await expectFallback(await handleTileRequest(req(), PARAMS, deps({ fetch: up })), fallbackHeaders(60));
    expect(up).toHaveBeenCalledTimes(1);
    expect(logs()).toEqual([
      { code: "tile_upstream_rate_limited", layer: "1951", z: 16, status: 429, ms: expect.any(Number) },
    ]);
  });

  it("404: max-age 86400 and tile_upstream_no_imagery (10.3)", async () => {
    const up = upstreamStatus(404);
    await expectFallback(await handleTileRequest(req(), PARAMS, deps({ fetch: up })), fallbackHeaders(86400));
    expect(up).toHaveBeenCalledTimes(1);
    expect(logs()).toEqual([
      { code: "tile_upstream_no_imagery", layer: "1951", z: 16, status: 404, ms: expect.any(Number) },
    ]);
  });

  it("an upstream slower than the timeout is aborted: max-age 60 and tile_upstream_timeout (10.4)", async () => {
    expect(UPSTREAM_TIMEOUT_MS).toBe(8000);
    let aborted = false;
    const up = vi.fn<typeof fetch>(
      (_u, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const res = await handleTileRequest(req(), PARAMS, deps({ fetch: up, timeoutMs: 20 }));
    await expectFallback(res, fallbackHeaders(60));
    expect(aborted).toBe(true);
    expect(up).toHaveBeenCalledTimes(1);
    expect(logs()).toEqual([{ code: "tile_upstream_timeout", layer: "1951", z: 16, ms: expect.any(Number) }]);
  });

  it.each([
    ["unset", {}],
    ["empty", { NYC_API_KEY: "" }],
    ["blank", { NYC_API_KEY: "   " }],
  ])("key %s and Fixture_Mode off: no-store, tiles_unconfigured, no upstream request (10.5)", async (_, env) => {
    const d = deps({ env, fetch: upstreamOk() });
    const res = await handleTileRequest(req(`?v=${toneVersion()}`), PARAMS, d);
    const { "cache-control": _c, "cdn-cache-control": _cdn, ...rest } = fallbackHeaders(60);
    await expectFallback(res, { ...rest, "cache-control": "no-store" });
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs()).toEqual([{ code: "tiles_unconfigured", layer: "1951", z: 16, ms: expect.any(Number) }]);
  });

  it("the route binds the process environment: an empty key answers tiles_unconfigured with no fetch (10.5)", async () => {
    vi.stubEnv("NYC_API_KEY", "");
    vi.stubEnv("READER_FIXTURES", "");
    const res = await routeModule.GET(req(), { params: Promise.resolve(PARAMS) });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tile-fallback")).toBe("1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(logs().map((l) => l.code)).toEqual(["tiles_unconfigured"]);
  });

  it("no failure answers HTML, a stack trace or the upstream body (10.6)", async () => {
    const marker = "UPSTREAM-BODY-MARKER";
    for (const status of [200, 404, 429, 500]) {
      const up = vi.fn<typeof fetch>(async () => new Response(`<html>${marker}</html>`, { status }));
      const res = await handleTileRequest(req(), PARAMS, deps({ fetch: up }));
      expect(res.headers.get("content-type")).toBe("image/png");
      const text = Buffer.from(await res.arrayBuffer()).toString("latin1");
      expect(text).not.toContain(marker);
      expect(text).not.toMatch(/<html|at \w+ \(/i);
    }
  });
});

describe("Fixture_Mode (Req 11.1 to 11.3)", () => {
  let root: string;
  const FIXTURE_ENV = { READER_FIXTURES: "1", NYC_API_KEY: FAKE_KEY };

  beforeEach(() => {
    root = makeTmpDir("route-fixture-tiles-");
    const dir = path.join(root, ADDR.layer, String(ADDR.z), String(ADDR.x));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${ADDR.y}.jpg`), GRAY);
    const sha256 = createHash("sha256").update(GRAY).digest("hex");
    writeFileSync(path.join(root, "manifest.json"), JSON.stringify({ tiles: { [fixtureTileKey(ADDR)]: { bytes: GRAY.byteLength, sha256 } } }));
  });

  it("a hit is read from the Fixture_Tile_Set, toned with the same Tone_Map, with no network (11.1)", async () => {
    const d = deps({ env: FIXTURE_ENV, fetch: upstreamOk(), fixtureRoot: root });
    const res = await handleTileRequest(req(`?v=${toneVersion()}`), PARAMS, d);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-tile-fallback")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable");
    const fixtureBytes = new Uint8Array(await res.arrayBuffer());
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs()).toEqual([]);

    // Same raw bytes through the upstream path give the same toned tile.
    const live = await handleTileRequest(req(`?v=${toneVersion()}`), PARAMS, deps({ fetch: upstreamOk() }));
    expect(new Uint8Array(await live.arrayBuffer())).toEqual(fixtureBytes);
  });

  it("a miss answers a Fallback_Tile, logs tile_fixture_missing and makes no network request (11.2)", async () => {
    const d = deps({ env: FIXTURE_ENV, fetch: upstreamOk(), fixtureRoot: root });
    const res = await handleTileRequest(new Request("http://localhost/api/tiles/1951/16/19300/24636"), { ...PARAMS, x: "19300" }, d);
    await expectFallback(res, fallbackHeaders(60));
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs()).toEqual([{ code: "tile_fixture_missing", layer: "1951", z: 16, ms: expect.any(Number) }]);
  });

  it("a miss with no key set still makes no request and is not tiles_unconfigured (11.2)", async () => {
    const d = deps({ env: { READER_FIXTURES: "1" }, fetch: upstreamOk(), fixtureRoot: path.join(root, "absent") });
    await expectFallback(await handleTileRequest(req(), PARAMS, d), fallbackHeaders(60));
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs().map((l) => l.code)).toEqual(["tile_fixture_missing"]);
  });

  it("production refuses Fixture_Mode: 503, fixture_refused, no tile and no request (11.3)", async () => {
    const d = deps({ env: { ...FIXTURE_ENV, VERCEL_ENV: "production" }, fetch: upstreamOk(), fixtureRoot: root });
    const res = await handleTileRequest(req(`?v=${toneVersion()}`), PARAMS, d);
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(d.fetch).not.toHaveBeenCalled();
    expect(logs()).toEqual([{ code: "fixture_refused", layer: "1951", z: 16, ms: expect.any(Number) }]);
  });
});
