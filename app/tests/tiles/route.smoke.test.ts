// Tile_Proxy smoke test (nyc-map task 3.11). The full example tests are task 3.13, key secrecy task 3.12.
//
// No network: the upstream is an injected mock passed to `handleTileRequest`, never the global fetch, and the
// key is a fake generated per run. Fixture_Mode is not exercised here (task 3.13).
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as routeModule from "@/app/api/tiles/[layer]/[z]/[x]/[y]/route";
import { handleTileRequest, type TileProxyDeps } from "@/lib/tiles/proxy";
import { toneVersion } from "@/lib/tiles/tone";

const FAKE_KEY = `fake-nyc-key-${randomBytes(8).toString("hex")}`;
// The z16 tile holding 74 E 7th St (inside the Manhattan_Tile_Bounds).
const PARAMS = { layer: "1951", z: "16", x: "19299", y: "24636" };
const url = (q = "") => `http://localhost/api/tiles/1951/16/19299/24636${q}`;

async function grayJpeg(): Promise<Uint8Array> {
  const buf = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 120, g: 120, b: 120 } } })
    .jpeg()
    .toBuffer();
  return new Uint8Array(buf);
}

function deps(over: Partial<TileProxyDeps> = {}): TileProxyDeps {
  return { env: { NYC_API_KEY: FAKE_KEY }, fetch: vi.fn<typeof fetch>(), ...over };
}

afterEach(() => vi.restoreAllMocks());

describe("Tile_Proxy route (smoke)", () => {
  it("exports only Next.js route names, nodejs runtime, and 405 for other methods", async () => {
    expect(routeModule.runtime).toBe("nodejs");
    const res = routeModule.POST();
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("tones a 200 upstream tile, sends the key only as the header, and caches by v", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const jpeg = await grayJpeg();
    const up = vi.fn<typeof fetch>(async () => new Response(jpeg as Uint8Array<ArrayBuffer>, {
      status: 200,
      headers: { "x-upstream": "secret-header", "content-type": "image/jpeg" },
    }));
    const res = await handleTileRequest(new Request(url(`?v=${toneVersion()}`)), PARAMS, deps({ fetch: up }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable");
    expect(res.headers.get("cdn-cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-upstream")).toBeNull();
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 256, 256]);

    expect(up).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = up.mock.calls[0];
    expect(String(calledUrl)).not.toContain(FAKE_KEY);
    expect(init?.headers).toEqual({ "Ocp-Apim-Subscription-Key": FAKE_KEY });

    const stale = await handleTileRequest(new Request(url("?v=00000000")), PARAMS, deps({ fetch: up }));
    expect(stale.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300");
    expect(stale.headers.get("cdn-cache-control")).toBe("public, max-age=300");
  });

  it("rejects an extra query key with 404 not_found and no upstream request", async () => {
    const d = deps();
    const res = await handleTileRequest(new Request(url("?v=1&x=2")), PARAMS, d);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("answers a Fallback_Tile with no-store and tiles_unconfigured when the key is unset", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const d = deps({ env: {} });
    const res = await handleTileRequest(new Request(url(), { method: "HEAD" }), PARAMS, d);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tile-fallback")).toBe("1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.body).toBeNull();
    expect(d.fetch).not.toHaveBeenCalled();
    expect(JSON.parse(String(info.mock.calls[0][0])).code).toBe("tiles_unconfigured");
  });

  it("refuses Fixture_Mode in production with 503", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const d = deps({ env: { READER_FIXTURES: "1", VERCEL_ENV: "production", NYC_API_KEY: FAKE_KEY } });
    const res = await handleTileRequest(new Request(url()), PARAMS, d);
    expect(res.status).toBe(503);
    expect(d.fetch).not.toHaveBeenCalled();
  });
});
