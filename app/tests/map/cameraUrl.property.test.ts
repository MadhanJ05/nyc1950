// Property 21: The Camera_URL round-trips, and malformed values are ignored (nyc-map task 9.12; Validates: Requirements
// 52.1, 52.3, 52.4). Property 37: The Base round-trips in the Camera_URL (task 6B.7; Validates: Requirement 60.3).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatAt, formatCameraQuery, formatZoom, mapAppUrl, parseAt, parseBase, parseCameraQuery, withBase } from "@/lib/map/cameraUrl";
import { CITY_TILE_BOUNDS } from "@/lib/tiles/bounds";

// The whole city and zoom 8.5 to 19.5 since 1 Dec 2026 (nyc-map task 25).
const [W, S, E, N] = CITY_TILE_BOUNDS;
const RUNS = process.env.PROPERTY_QUICK ? 60 : 300;
const camera = fc.record({
  lon: fc.double({ min: W, max: E, noNaN: true }),
  lat: fc.double({ min: S, max: N, noNaN: true }),
  zoom: fc.double({ min: 8.5, max: 19.5, noNaN: true }),
});
const card = fc.oneof(
  fc.constant(null),
  fc.stringMatching(/^1\d{9}$/).map((bbl) => ({ kind: "place" as const, bbl })),
  fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,20}$/).map((id) => ({ kind: "landmark" as const, id })),
);
const round = (v: number, d: number): number => Number(v.toFixed(d));

describe("Property 21: the Camera_URL round-trips", () => {
  it("parses a formatted camera to that camera at the URL's precision, and formats a parsed canonical string to itself", () => {
    fc.assert(
      fc.property(camera, fc.constantFrom("photo" as const, "map" as const), card, (c, base, k) => {
        const s = formatCameraQuery({ camera: c, base, card: k });
        const back = parseCameraQuery(s);
        const want = { lon: round(c.lon, 5), lat: round(c.lat, 5), zoom: round(c.zoom, 2) };
        // A camera on the bounds edge can round just outside them; it is then ignored, as criterion 4 says.
        const [w, so, e, n] = CITY_TILE_BOUNDS;
        const inside = want.lon >= w && want.lon <= e && want.lat >= so && want.lat <= n;
        expect(back.camera).toEqual(inside ? want : null);
        expect(back.base).toBe(base);
        expect(back.card).toEqual(k);
        if (inside) expect(formatCameraQuery(back)).toBe(s);
      }),
      { numRuns: RUNS },
    );
  });

  it("ignores malformed, out-of-bounds and out-of-range values, and both cards at once, without throwing", () => {
    fc.assert(
      fc.property(fc.string(), (junk) => {
        const r = parseCameraQuery(`at=${encodeURIComponent(junk)}&place=${encodeURIComponent(junk)}`);
        expect(r.camera === null || (r.camera.zoom >= 8.5 && r.camera.zoom <= 19.5)).toBe(true);
      }),
      { numRuns: RUNS },
    );
    expect(parseAt("40.72680,-73.98620,17z")).toEqual({ lat: 40.7268, lon: -73.9862, zoom: 17 });
    expect(parseCameraQuery("?at=40.72680%2C-73.98620%2C17z").camera).toEqual({ lat: 40.7268, lon: -73.9862, zoom: 17 });
    expect(parseAt("40.72680,-73.98620,8.4z")).toBeNull();
    expect(parseAt("40.67200,-73.98000,10.9z")).toEqual({ lat: 40.672, lon: -73.98, zoom: 10.9 }); // Park Slope, the whole city
    expect(parseAt("40.72680,-73.98620,19.6z")).toBeNull();
    expect(parseAt("41.5,-73.98620,15z")).toBeNull();
    expect(parseAt("40.7268,-73.9862,15")).toBeNull();
    expect(parseAt("abc")).toBeNull();
    expect(parseCameraQuery("at=1&at=2").camera).toBeNull();
    expect(parseCameraQuery("place=1004480021&landmark=penn-station").card).toBeNull();
    expect(parseCameraQuery("place=2004480021").card).toBeNull();
    expect(parseCameraQuery("landmark=Penn Station").card).toBeNull();
  });

  it("writes the canonical form of criterion 1 and keeps only its own parameters", () => {
    expect(formatAt({ lat: 40.7268, lon: -73.9862, zoom: 17 })).toBe("at=40.72680,-73.98620,17z");
    expect([formatZoom(16.5), formatZoom(16.25), formatZoom(16.256), formatZoom(17.0)]).toEqual(["16.5", "16.25", "16.26", "17"]);
    const s = { camera: { lat: 40.7268, lon: -73.9862, zoom: 17 }, base: "photo" as const, card: { kind: "place" as const, bbl: "1004480021" } };
    expect(mapAppUrl("/record/manhattan/74-E-7th-St", s)).toBe("/record/manhattan/74-E-7th-St?at=40.72680,-73.98620,17z&place=1004480021");
    expect(mapAppUrl("/", { camera: null, base: "photo", card: null })).toBe("/");
  });
});

describe("Property 37: the Base round-trips in the Camera_URL", () => {
  it("reads base=map only for exactly one base=map, and withBase sets or removes it keeping the rest", () => {
    fc.assert(
      fc.property(fc.constantFrom("photo" as const, "map" as const), fc.constantFrom("", "?at=40.72680,-73.98620,17z", "?x=1"), (b, q) => {
        expect(parseBase(withBase(q, b))).toBe(b);
      }),
      { numRuns: 20 },
    );
    expect(parseBase("?base=map&base=map")).toBe("photo");
    expect(parseBase("?base=Map")).toBe("photo");
  });
});
