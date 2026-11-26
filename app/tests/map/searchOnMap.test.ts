// A Search on the map (nyc-map task 8.3; Requirements 13.4, 13.5, 13.13, 17.2 to 17.6, 17.12).
import { describe, expect, it } from "vitest";
import { createMapController } from "@/lib/map/controller";
import { pinOf, ringBox, searchCamera, searchOverlay } from "@/lib/map/searchOnMap";
import type { ResolveResponse } from "@/lib/resolver/types";

const RING: [number, number][] = [
  [-73.9875, 40.7266],
  [-73.9851, 40.7278],
  [-73.9842, 40.7266],
  [-73.9866, 40.7254],
  [-73.9875, 40.7266],
];

function response(over: Partial<ResolveResponse> = {}): ResolveResponse {
  return {
    status: "resolved",
    city: "manhattan",
    candidates: [
      { ed: "31-533", quality: "exact", reason: null, basis: "contains", confidence: "high", distance_m: 0, sides: ["E. 7th", "2nd Ave"], geometry: { type: "Polygon", coordinates: [RING] }, notes: [] },
    ],
    candidate_total: 1,
    side_point: null,
    tie_break: null,
    address_exists_today: true,
    map_position: { kind: "point", lat: 40.727296, lon: -73.986638 },
    message: "",
    ...over,
  } as ResolveResponse;
}

describe("searchOverlay", () => {
  it("draws every candidate, the Pin at the point, and the found Pin_Tag", () => {
    const o = searchOverlay(response(), "74 E 7th St", "found");
    expect(o.districts.map((d) => d.ed)).toEqual(["31-533"]);
    expect(o.pin).toEqual({ lon: -73.986638, lat: 40.727296, estimated: false, tag: "74 E 7TH ST · APRIL 1950" });
    expect(o.vanished).toBeNull();
  });

  it("makes an Estimated_Pin and a Vanished_Segment for a street that no longer exists", () => {
    const r = response({ map_position: { kind: "segment", a: [40.771, -73.988], b: [40.772, -73.985] } });
    const o = searchOverlay(r, "201 W 63rd St", null);
    expect(o.pin?.estimated).toBe(true);
    expect(o.pin?.tag).toBe("201 W 63RD ST · ABOUT HERE");
    expect(o.vanished?.geometry).toEqual({ type: "LineString", coordinates: [[-73.988, 40.771], [-73.985, 40.772]] });
    expect(pinOf(response({ map_position: null }))).toBeNull();
  });

  it("selects nothing: several candidates are all drawn, in the response order", () => {
    const r = response();
    r.candidates = ["31-1", "31-2", "31-3"].map((ed) => ({ ...r.candidates[0], ed }));
    expect(searchOverlay(r, "x", null).districts.map((d) => d.ed)).toEqual(["31-1", "31-2", "31-3"]);
  });
});

describe("searchCamera", () => {
  it("lands on the Pin at zoom 16 to 18 with the district in view, at both Viewports", () => {
    for (const v of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const c = searchCamera(response(), v)!;
      expect(c.zoom).toBeGreaterThanOrEqual(16);
      expect(c.zoom).toBeLessThanOrEqual(18);
      expect(c.lon).toBeCloseTo(-73.986638, 5);
    }
    expect(ringBox(RING)).toEqual([-73.9875, 40.7254, -73.9842, 40.7278]);
  });

  it("returns null with neither a position nor a geometry", () => {
    const r = response({ map_position: null });
    r.candidates = r.candidates.map((c) => ({ ...c, geometry: null }));
    expect(searchCamera(r, { width: 1440, height: 900 })).toBeNull();
  });
});

describe("the controller keeps the last Flight for an island that mounts later", () => {
  it("lastFly is the latest request", () => {
    const c = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 12 } });
    expect(c.lastFly()).toBeNull();
    c.flyTo({ lon: -73.98, lat: 40.72, zoom: 17 }, { reducedMotion: false });
    expect(c.lastFly()?.camera).toEqual({ lon: -73.98, lat: 40.72, zoom: 17 });
  });
});
