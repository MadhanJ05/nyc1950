// Tile log example tests (nyc-map task 3.10; Req 10.7).
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatTileLog, logTile, TILE_LOG_CODES, type TileLogCode, type TileLogFields } from "@/lib/tiles/log";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("formatTileLog", () => {
  it("writes code, layer, z, status and ms in that order", () => {
    expect(formatTileLog("tile_upstream_error", { layer: "1951", z: 16, status: 502, ms: 123.6 })).toBe(
      '{"code":"tile_upstream_error","layer":"1951","z":16,"status":502,"ms":124}',
    );
  });

  it("omits status when there was no upstream response", () => {
    expect(formatTileLog("tile_upstream_timeout", { layer: "today", z: 12, ms: 8001 })).toBe(
      '{"code":"tile_upstream_timeout","layer":"today","z":12,"ms":8001}',
    );
  });

  it("accepts every Tile_Log_Code", () => {
    for (const code of TILE_LOG_CODES) {
      expect(JSON.parse(formatTileLog(code, { layer: "1924", z: 11, ms: 0 })).code).toBe(code);
    }
  });

  it("drops anything smuggled in by a cast: x, y, url, headers, key, message, and values of the wrong shape", () => {
    const secret = "FAKE-KEY-0123456789";
    const smuggled = {
      layer: "1951",
      z: 16,
      ms: 5,
      status: 429,
      x: 19300,
      y: 24626,
      url: `https://api.nyc.gov/x?key=${secret}`,
      headers: { "Ocp-Apim-Subscription-Key": secret },
      key: secret,
      message: secret,
      ip: "203.0.113.9",
    } as unknown as TileLogFields;
    const line = formatTileLog("tile_upstream_rate_limited", smuggled);
    expect(Object.keys(JSON.parse(line))).toEqual(["code", "layer", "z", "status", "ms"]);
    expect(line).not.toContain(secret);
    expect(line).not.toContain("19300");
    expect(line).not.toContain("api.nyc.gov");

    const bad = formatTileLog(`oops ${secret}` as TileLogCode, {
      layer: secret,
      z: "16",
      status: 99.5,
      ms: Number.NaN,
    } as unknown as TileLogFields);
    expect(bad).toBe('{"code":"invalid_log_code"}');
  });
});

describe("logTile", () => {
  it("writes exactly one console.info line", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    logTile("tile_upstream_no_imagery", { layer: "1924", z: 18, status: 404, ms: 40 });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]).toEqual(['{"code":"tile_upstream_no_imagery","layer":"1924","z":18,"status":404,"ms":40}']);
  });

  it("never throws when the sink throws", () => {
    vi.spyOn(console, "info").mockImplementation(() => {
      throw new Error("sink down");
    });
    expect(() => logTile("tiles_unconfigured", { layer: "1951", z: 14, ms: 1 })).not.toThrow();
  });
});
