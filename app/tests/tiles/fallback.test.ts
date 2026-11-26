// Fallback_Tile example tests (nyc-map task 3.10; Req 10.1 to 10.5, 11.2).
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  FALLBACK_LIFETIME,
  FALLBACK_TILE_LENGTH,
  type FallbackKind,
  fallbackHead,
  fallbackTileBytes,
} from "@/lib/tiles/fallback";

describe("Fallback_Tile bytes", () => {
  it("decode as a 256 x 256 PNG with every pixel fully transparent", async () => {
    const bytes = fallbackTileBytes();
    expect(Buffer.from(bytes.subarray(0, 8)).toString("hex")).toBe("89504e470d0a1a0a");
    const meta = await sharp(bytes).metadata();
    expect(meta.format).toBe("png");
    expect([meta.width, meta.height]).toEqual([256, 256]);
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    let maxAlpha = 0;
    for (let i = 3; i < data.length; i += 4) maxAlpha = Math.max(maxAlpha, data[i]);
    expect(maxAlpha).toBe(0);
  });

  it("are a fresh copy per call, so a caller cannot change what later responses send", () => {
    const a = fallbackTileBytes();
    const before = Buffer.from(fallbackTileBytes()).toString("hex");
    a.fill(0xff);
    expect(Buffer.from(fallbackTileBytes()).toString("hex")).toBe(before);
    expect(a.byteLength).toBe(FALLBACK_TILE_LENGTH);
  });
});

describe("fallbackHead", () => {
  const timed: [FallbackKind, number][] = [
    ["tile_upstream_error", 60], // Req 10.1
    ["tile_decode_failed", 60], // Req 10.1
    ["tile_upstream_rate_limited", 60], // Req 10.2
    ["tile_upstream_no_imagery", 86400], // Req 10.3
    ["tile_upstream_timeout", 60], // Req 10.4
    ["tile_fixture_missing", 60], // Req 11.2
  ];

  it.each(timed)("%s: 200, PNG, X-Tile-Fallback and max-age=%i in Cache-Control and CDN-Cache-Control", (kind, n) => {
    const head = fallbackHead(kind);
    expect(head.status).toBe(200);
    expect(head.headers).toEqual({
      "Content-Type": "image/png",
      "Content-Length": String(FALLBACK_TILE_LENGTH),
      "X-Tile-Fallback": "1",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": `public, max-age=${n}, s-maxage=${n}`,
      "CDN-Cache-Control": `public, max-age=${n}`,
    });
  });

  it("tiles_unconfigured: Cache-Control no-store only, no CDN-Cache-Control (Req 10.5)", () => {
    const head = fallbackHead("tiles_unconfigured");
    expect(head.status).toBe(200);
    expect(head.headers["Cache-Control"]).toBe("no-store");
    expect(head.headers).not.toHaveProperty("CDN-Cache-Control");
    expect(head.headers["X-Tile-Fallback"]).toBe("1");
    expect(head.headers["Content-Type"]).toBe("image/png");
  });

  it("covers every Fallback kind and no other, and returns frozen objects", () => {
    expect(Object.keys(FALLBACK_LIFETIME).sort()).toEqual([...timed.map(([k]) => k), "tiles_unconfigured"].sort());
    const head = fallbackHead("tile_upstream_error");
    expect(Object.isFrozen(head)).toBe(true);
    expect(Object.isFrozen(head.headers)).toBe(true);
    expect(Object.isFrozen(FALLBACK_LIFETIME)).toBe(true);
    expect(() => fallbackHead("fixture_refused" as FallbackKind)).toThrow();
  });
});
