// TMS conversion and upstream URL examples (nyc-map task 3.2; Req 8.4). Property 5 is task 3.4.
import { describe, expect, it } from "vitest";
import { tmsY, UPSTREAM_LAYER, UPSTREAM_ROOT, upstreamUrl } from "@/lib/tiles/tms";
import type { TileAddress } from "@/lib/tiles/validate";

describe("tmsY", () => {
  it("flips the y axis: 2^z - 1 - y", () => {
    expect(tmsY(11, 0)).toBe(2047);
    expect(tmsY(11, 2047)).toBe(0);
    expect(tmsY(16, 24640)).toBe(65535 - 24640);
    expect(tmsY(16, tmsY(16, 24640))).toBe(24640);
  });
});

describe("upstreamUrl", () => {
  it("uses the fixed root, the GeoWebCache layer name and z/x/y_tms.jpeg", () => {
    expect(upstreamUrl({ layer: "1951", z: 16, x: 19300, y: 24640 })).toBe(
      "https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/photo%3A1951@EPSG%3A900913@jpeg/16/19300/40895.jpeg",
    );
  });

  it("maps each Aerial_Layer to its Upstream_Layer", () => {
    expect(UPSTREAM_LAYER).toEqual({ "1951": "photo%3A1951", "1924": "photo%3A1924", today: "photo%3A2024" });
    expect(upstreamUrl({ layer: "1924", z: 11, x: 603, y: 769 })).toBe(
      `${UPSTREAM_ROOT}photo%3A1924@EPSG%3A900913@jpeg/11/603/1278.jpeg`,
    );
    expect(upstreamUrl({ layer: "today", z: 11, x: 603, y: 769 })).toBe(
      `${UPSTREAM_ROOT}photo%3A2024@EPSG%3A900913@jpeg/11/603/1278.jpeg`,
    );
  });

  it("carries no query string, key or credential", () => {
    const url = new URL(upstreamUrl({ layer: "1951", z: 18, x: 77200, y: 98560 }));
    expect(url.search).toBe("");
    expect(url.username + url.password).toBe("");
    expect(url.host).toBe("api.nyc.gov");
  });

  it("throws on an address that validation would have rejected", () => {
    const bad: unknown[] = [
      { layer: "2024", z: 11, x: 0, y: 0 },
      { layer: "toString", z: 11, x: 0, y: 0 },
      { layer: "1951", z: 11, x: -1, y: 0 },
      { layer: "1951", z: 11, x: 0, y: 2048 },
      { layer: "1951", z: 11, x: 1.5, y: 0 },
      { layer: "1951", z: Number.NaN, x: 0, y: 0 },
    ];
    for (const a of bad) expect(() => upstreamUrl(a as TileAddress)).toThrow(RangeError);
  });
});
