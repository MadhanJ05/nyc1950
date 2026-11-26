// Feature: nyc-map, Property 10: The key never leaves the server
// Validates: Requirements 10.8
//
// Subject: `handleTileRequest` (src/lib/tiles/proxy.ts) with an injected upstream `fetch` (`deps.fetch`), never
// the global fetch, so the NYC guard of tests/setup/noNycApi.ts is not involved and nothing reaches the network.
//
// For a generated fake key (`fake-` prefix, 16 to 64 characters), a generated in-bounds Tile_Address, GET or
// HEAD, with or without `v`, and a generated upstream behaviour that echoes the key everywhere it can:
//   - a non-2xx status (301, 302, 400, 401, 403, 404, 429, 500, 502, 503) with the key in body, headers and
//     statusText;
//   - a fetch that throws (synchronously or as a rejection) an Error whose message and cause hold the key;
//   - a slow upstream (headers or body) that only ends when the injected short timeout aborts it, with the key
//     in the abort error;
//   - a streamed body over 1 MB with the key in every chunk, with a true, a lying or no Content-Length;
//   - a 200 with a valid small JPEG and the key in its headers;
//   - a 200 with garbage bytes holding the key;
// the response (every header name and value, every body byte read as latin1 and as utf8) and every captured
// console line (all levels, so `logTile` output included) contain neither the key nor its base64, base64url
// or URL-encoded forms. The mock receives the key only as the `Ocp-Apim-Subscription-Key` request header,
// never in the URL or any other request option.
//
// Offline: no network, no model call. Sharp-backed (the 200 paths tone the tile), so at most 20 runs.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import { inspect } from "node:util";
import fc from "fast-check";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleTileRequest, type TileRouteParams } from "@/lib/tiles/proxy";
import { toneVersion } from "@/lib/tiles/tone";
import { AERIAL_LAYERS, PROXIED_ZOOM, type AerialLayer } from "@/lib/tiles/validate";

const QUICK = process.env.PROPERTY_QUICK === "1";
const SHARP_RUNS = QUICK ? 5 : 20;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 10 (keySecrecy.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

/** Injected upstream timeout: short, so the slow cases cost a few milliseconds. */
const TIMEOUT_MS = 15;
const MB = 1024 * 1024;

// ---------- generators ----------

// Header-token characters only, so the key also fits in an upstream header name. `+` and `~` make the
// URL-encoded and base64 forms differ from the key itself.
const KEY_CHARS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~+"];
const keyArb = fc
  .string({ unit: fc.constantFrom(...KEY_CHARS), minLength: 11, maxLength: 59 })
  .map((s) => `fake-${s}`);

/** A point strictly inside the Manhattan_Tile_Bounds, so its tile overlaps them at every zoom. */
const addrArb = fc
  .record({
    layer: fc.constantFrom<AerialLayer>(...AERIAL_LAYERS),
    z: fc.integer({ min: PROXIED_ZOOM.min, max: PROXIED_ZOOM.max }),
    lon: fc.double({ min: -74.0, max: -73.92, noNaN: true }),
    lat: fc.double({ min: 40.71, max: 40.87, noNaN: true }),
  })
  .map(({ layer, z, lon, lat }): TileRouteParams => {
    const n = 2 ** z;
    const x = Math.floor(((lon + 180) / 360) * n);
    const r = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    return { layer, z: String(z), x: String(x), y: String(y) };
  });

type Behaviour =
  | { kind: "status"; status: number }
  | { kind: "throw"; sync: boolean }
  | { kind: "slow_headers" }
  | { kind: "slow_body" }
  | { kind: "oversize"; length: "true" | "lying" | "none" }
  | { kind: "jpeg"; which: number }
  | { kind: "garbage"; bytes: Uint8Array };

// The status arm holds ten statuses and three proxy branches, so it gets a third of the draws; the
// hand-built case below still pins every behaviour once.
const behaviourArb: fc.Arbitrary<Behaviour> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("status" as const),
      status: fc.constantFrom(301, 302, 400, 401, 403, 404, 429, 500, 502, 503),
    }),
  },
  fc.record({ kind: fc.constant("throw" as const), sync: fc.boolean() }),
  fc.constant({ kind: "slow_headers" as const }),
  fc.constant({ kind: "slow_body" as const }),
  fc.record({ kind: fc.constant("oversize" as const), length: fc.constantFrom("true" as const, "lying" as const, "none" as const) }),
  fc.record({ kind: fc.constant("jpeg" as const), which: fc.nat({ max: 1 }) }),
  fc.record({ kind: fc.constant("garbage" as const), bytes: fc.uint8Array({ minLength: 0, maxLength: 512 }) }),
);

// ---------- the mocked upstream ----------

let JPEGS: Uint8Array[] = [];

beforeAll(async () => {
  const make = async (side: number, g: number) =>
    new Uint8Array(
      await sharp({ create: { width: side, height: side, channels: 3, background: { r: g, g, b: g } } })
        .jpeg()
        .toBuffer(),
    );
  JPEGS = [await make(8, 90), await make(256, 160)];
});

const enc = new TextEncoder();

/** Upstream headers that carry the key in names and values. */
function keyHeaders(key: string, extra: Record<string, string> = {}): Headers {
  const h = new Headers(extra);
  h.set("x-echo-key", key);
  h.set(`x-k-${key}`, "1");
  h.set("www-authenticate", `Bearer realm="${key}"`);
  h.set("set-cookie", `sub=${key}; Path=/`);
  h.set("location", `https://api.nyc.gov/elsewhere?subscription-key=${encodeURIComponent(key)}`);
  h.set("x-error", `invalid subscription key ${key}`);
  return h;
}

function keyError(key: string, what: string): Error {
  return new Error(`${what}: Ocp-Apim-Subscription-Key ${key} rejected`, {
    cause: new Error(`upstream said ${key}`, { cause: { key } }),
  });
}

/** A body stream of 64 KiB chunks, each holding the key, totalling more than 1 MB; lazy, so a cancel stops it. */
function oversizeStream(key: string): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024);
  const k = enc.encode(key);
  for (let off = 0; off + k.length <= chunk.length; off += k.length + 1) chunk.set(k, off);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent > MB + chunk.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunk.slice());
      sent += chunk.length;
    },
  });
}

function upstreamFor(b: Behaviour, key: string): (url: string, init: RequestInit) => Promise<Response> {
  return async (_url, init) => {
    const signal = init.signal ?? undefined;
    switch (b.kind) {
      case "status":
        return new Response(`{"error":"denied","key":"${key}"}`, {
          status: b.status,
          statusText: `Denied ${key}`,
          headers: keyHeaders(key, { "content-type": "application/json" }),
        });
      case "throw":
        throw keyError(key, "fetch failed");
      case "slow_headers":
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(keyError(key, "aborted")), { once: true });
        });
      case "slow_body": {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(`partial ${key}`));
            signal?.addEventListener("abort", () => controller.error(keyError(key, "body aborted")), { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: keyHeaders(key, { "content-type": "image/jpeg" }) });
      }
      case "oversize": {
        const extra: Record<string, string> = { "content-type": "image/jpeg" };
        if (b.length === "true") extra["content-length"] = String(MB + 128 * 1024);
        if (b.length === "lying") extra["content-length"] = "1000";
        return new Response(oversizeStream(key), { status: 200, headers: keyHeaders(key, extra) });
      }
      case "jpeg":
        return new Response(JPEGS[b.which] as Uint8Array<ArrayBuffer>, {
          status: 200,
          statusText: `OK ${key}`,
          headers: keyHeaders(key, { "content-type": "image/jpeg" }),
        });
      case "garbage": {
        const k = enc.encode(key);
        const bytes = new Uint8Array(b.bytes.length + k.length * 2);
        bytes.set(k, 0);
        bytes.set(b.bytes, k.length);
        bytes.set(k, k.length + b.bytes.length);
        return new Response(bytes, { status: 200, headers: keyHeaders(key, { "content-type": "image/jpeg" }) });
      }
    }
  };
}

// ---------- leak checks ----------

/** The key and its encoded forms that must never appear. */
function forbiddenForms(key: string): string[] {
  const b64 = Buffer.from(key, "utf8").toString("base64");
  const b64url = Buffer.from(key, "utf8").toString("base64url");
  return [...new Set([key, b64, b64.replace(/=+$/, ""), b64url, encodeURIComponent(key)])];
}

function findLeak(text: string, forms: readonly string[], caseInsensitive = false): string | null {
  const hay = caseInsensitive ? text.toLowerCase() : text;
  for (const f of forms) if (hay.includes(caseInsensitive ? f.toLowerCase() : f)) return f;
  return null;
}

const CONSOLE_LEVELS = ["log", "info", "warn", "error", "debug", "trace"] as const;

function captureConsole(): string[] {
  const lines: string[] = [];
  for (const level of CONSOLE_LEVELS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: Infinity, showHidden: true }))).join(" "));
    });
  }
  return lines;
}

afterEach(() => vi.restoreAllMocks());

/** The Tile_Log_Code lines the proxy should write for each behaviour (a toned tile logs nothing). */
function expectedCodes(b: Behaviour): string[] {
  switch (b.kind) {
    case "status":
      return [b.status === 404 ? "tile_upstream_no_imagery" : b.status === 429 ? "tile_upstream_rate_limited" : "tile_upstream_error"];
    case "throw":
    case "oversize":
      return ["tile_upstream_error"];
    case "slow_headers":
    case "slow_body":
      return ["tile_upstream_timeout"];
    case "jpeg":
      return [];
    case "garbage":
      return ["tile_decode_failed"];
  }
}

// ---------- property ----------

describe("Property 10: the key never leaves the server", () => {
  it("no response header, body byte or log line holds the key, and the key goes upstream only as the header", async () => {
    let cases = 0;
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        addrArb,
        fc.constantFrom("GET", "HEAD"),
        fc.boolean(),
        behaviourArb,
        async (key, params, method, withV, behaviour) => {
          const forms = forbiddenForms(key);
          const logs = captureConsole();
          try {
            const impl = upstreamFor(behaviour, key);
            const upstream = vi.fn((url: string | URL | Request, init?: RequestInit): Promise<Response> => {
              if (behaviour.kind === "throw" && behaviour.sync) throw keyError(key, "sync fetch failure");
              return impl(String(url), init ?? {});
            });
            const reqUrl = `http://localhost/api/tiles/${params.layer}/${params.z}/${params.x}/${params.y}${
              withV ? `?v=${toneVersion()}` : ""
            }`;
            const res = await handleTileRequest(new Request(reqUrl, { method }), params, {
              env: { NYC_API_KEY: key },
              fetch: upstream as unknown as typeof fetch,
              timeoutMs: TIMEOUT_MS,
            });

            // Every response is an image (a toned tile or the Fallback_Tile), never an upstream echo.
            expect(res.status).toBe(200);
            expect(res.headers.get("content-type")).toMatch(/^image\/(jpeg|png)$/);

            // Headers: names and values, compared case-insensitively.
            for (const [name, value] of res.headers.entries()) {
              expect(findLeak(`${name}: ${value}`, forms, true), `response header ${name}`).toBeNull();
            }
            expect(findLeak(res.statusText, forms), "statusText").toBeNull();

            // Body: every byte, read as latin1 and as utf8.
            const bytes = Buffer.from(await res.arrayBuffer());
            if (method === "HEAD") expect(bytes.byteLength).toBe(0);
            expect(findLeak(bytes.toString("latin1"), forms), "body (latin1)").toBeNull();
            expect(findLeak(bytes.toString("utf8"), forms), "body (utf8)").toBeNull();

            // Logs: every captured console line, all levels (logTile writes with console.info).
            for (const line of logs) expect(findLeak(line, forms), `log line ${line}`).toBeNull();

            // Upstream: called once, key only in the Ocp-Apim-Subscription-Key header, never in the URL.
            expect(upstream).toHaveBeenCalledTimes(1);
            const [calledUrl, init] = upstream.mock.calls[0];
            expect(typeof calledUrl).toBe("string");
            expect(findLeak(String(calledUrl), forms, true), "upstream URL").toBeNull();
            expect(init?.headers).toEqual({ "Ocp-Apim-Subscription-Key": key });
            const { headers: _h, signal: _s, ...rest } = init ?? {};
            expect(findLeak(JSON.stringify(rest), forms), "other request options").toBeNull();
            cases++;
          } finally {
            vi.restoreAllMocks();
          }
        },
      ),
      { numRuns: SHARP_RUNS, seed: SEED },
    );
    expect(cases).toBe(SHARP_RUNS);
  }, 60_000);

  it("covers every upstream behaviour at least once (each case built by hand, same checks)", async () => {
    // fast-check may skip a branch in a short run; this pins each behaviour with one fixed fake key.
    const key = "fake-0123456789abcdef~+._-XYZ";
    const forms = forbiddenForms(key);
    const params: TileRouteParams = { layer: "1951", z: "16", x: "19299", y: "24636" };
    const behaviours: Behaviour[] = [
      ...[301, 302, 400, 401, 403, 404, 429, 500, 502, 503].map((status) => ({ kind: "status" as const, status })),
      { kind: "throw", sync: false },
      { kind: "throw", sync: true },
      { kind: "slow_headers" },
      { kind: "slow_body" },
      { kind: "oversize", length: "true" },
      { kind: "oversize", length: "lying" },
      { kind: "oversize", length: "none" },
      { kind: "jpeg", which: 0 },
      { kind: "jpeg", which: 1 },
      { kind: "garbage", bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]) },
    ];
    for (const method of ["GET", "HEAD"]) {
      for (const behaviour of behaviours) {
        const logs = captureConsole();
        const impl = upstreamFor(behaviour, key);
        const upstream = vi.fn((url: string | URL | Request, init?: RequestInit): Promise<Response> => {
          if (behaviour.kind === "throw" && behaviour.sync) throw keyError(key, "sync fetch failure");
          return impl(String(url), init ?? {});
        });
        const res = await handleTileRequest(
          new Request("http://localhost/api/tiles/1951/16/19299/24636", { method }),
          params,
          { env: { NYC_API_KEY: key }, fetch: upstream as unknown as typeof fetch, timeoutMs: TIMEOUT_MS },
        );
        const label = `${method} ${JSON.stringify(behaviour, (_k, v) => (v instanceof Uint8Array ? "bytes" : v))}`;
        expect(res.status, label).toBe(200);
        for (const [name, value] of res.headers.entries()) {
          expect(findLeak(`${name}: ${value}`, forms, true), `${label} header ${name}`).toBeNull();
        }
        const bytes = Buffer.from(await res.arrayBuffer());
        expect(findLeak(bytes.toString("latin1"), forms), `${label} body`).toBeNull();
        expect(findLeak(bytes.toString("utf8"), forms), `${label} body`).toBeNull();
        for (const line of logs) expect(findLeak(line, forms), `${label} log`).toBeNull();
        // The log line is the whitelisted tile line or nothing else.
        for (const line of logs) expect(Object.keys(JSON.parse(line)).every((k) => ["code", "layer", "z", "status", "ms"].includes(k))).toBe(true);
        // Each mock reaches the branch it is meant to exercise.
        const codes = logs.map((l) => JSON.parse(l).code as string);
        expect(codes, label).toEqual(expectedCodes(behaviour));
        expect(res.headers.get("x-tile-fallback"), label).toBe(behaviour.kind === "jpeg" ? null : "1");
        expect(String(upstream.mock.calls[0][0])).not.toContain(key);
        expect(upstream.mock.calls[0][1]?.headers).toEqual({ "Ocp-Apim-Subscription-Key": key });
        vi.restoreAllMocks();
      }
    }
  }, 60_000);
});
