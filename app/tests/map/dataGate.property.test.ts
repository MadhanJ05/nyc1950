// Property 32: Map_Data is requested only when its layer is on and its zoom is reached (nyc-map task 6.14;
// Requirements 39.4, 54.2, 37.7).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  availableSets,
  FIRST_ZOOM,
  filesToRequest,
  MAP_DATA_SETS,
  mapDataUrl,
  setIsOn,
  type MapDataSet,
} from "@/lib/map/dataGate";

const RUNS = { numRuns: process.env.PROPERTY_QUICK === "1" ? 100 : 400, ...(process.env.PROPERTY_QUICK === "1" ? { seed: 20261126 } : {}) };
const toggles = fc.record({ districts: fc.boolean(), landmarks: fc.boolean(), streets: fc.boolean(), neighbourhoods: fc.boolean() });
const subset = fc.subarray([...MAP_DATA_SETS]).map((a) => new Set<MapDataSet>(a));

describe("Property 32: the Map_Data gate", () => {
  it("returns exactly the available, unrequested sets that are on and whose first zoom is reached, after the first frame", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.double({ min: 10, max: 20, noNaN: true }), toggles, subset, subset, (firstFrame, zoom, t, requested, available) => {
        const got = filesToRequest({ firstFrame, zoom, toggles: t, requested, available });
        const want = firstFrame
          ? MAP_DATA_SETS.filter((s) => available.has(s) && !requested.has(s) && setIsOn(s, t) && zoom >= FIRST_ZOOM[s])
          : [];
        expect(got).toEqual(want);
        for (const s of got) {
          expect(zoom).toBeGreaterThanOrEqual(FIRST_ZOOM[s]);
          expect(setIsOn(s, t)).toBe(true);
          expect(requested.has(s)).toBe(false);
        }
      }),
      RUNS,
    );
  });

  it("requests each set at most once over any sequence of camera stops and toggle changes", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.double({ min: 10, max: 20, noNaN: true }), toggles), { maxLength: 30 }), (stops) => {
        const requested = new Set<MapDataSet>();
        const counts = new Map<MapDataSet, number>();
        for (const [zoom, t] of stops) {
          for (const s of filesToRequest({ firstFrame: true, zoom, toggles: t, requested, available: new Set(MAP_DATA_SETS) })) {
            requested.add(s);
            counts.set(s, (counts.get(s) ?? 0) + 1);
          }
        }
        for (const n of counts.values()) expect(n).toBe(1);
      }),
      RUNS,
    );
  });
});

describe("the Map_Data gate (examples)", () => {
  const all = new Set(MAP_DATA_SETS);
  const on = { districts: true, landmarks: true, streets: true, neighbourhoods: true };
  it("follows the first zooms of design section 15", () => {
    const at = (zoom: number) => filesToRequest({ firstFrame: true, zoom, toggles: on, requested: new Set(), available: all });
    // The Place_Names (`names`, Req 64) from the whole city; the places from 14.5 and the house numbers from 17.
    expect(at(10.9)).toEqual(["names"]);
    expect(at(11)).toEqual(["names", "landmarks"]);
    expect(at(13)).toEqual(["names", "landmarks", "avenues"]);
    expect(at(13.5)).toEqual(["names", "landmarks", "avenues", "districts"]);
    expect(at(14)).toEqual(["names", "landmarks", "avenues", "districts", "vanished"]);
    expect(at(14.5)).toEqual(["names", "landmarks", "avenues", "districts", "vanished", "streets", "places"]);
    expect(at(17)).toEqual(MAP_DATA_SETS.filter((s) => s !== "basemap")); // the Basemap_Set only in Map
  });
  it("asks for nothing before the first frame or with every layer off", () => {
    expect(filesToRequest({ firstFrame: false, zoom: 18, toggles: on, requested: new Set(), available: all })).toEqual([]);
    const off = { districts: false, landmarks: false, streets: false, neighbourhoods: false };
    expect(filesToRequest({ firstFrame: true, zoom: 18, toggles: off, requested: new Set(), available: all })).toEqual([]);
  });
  it("reads only well-formed hashed names from the manifest and builds own-origin URLs", () => {
    const m = { avenues: "avenues.fab35323.json", streets: "../x.json", districts: 3, glyphs: { mono: "plex" } };
    expect([...availableSets(m)]).toEqual(["avenues"]);
    expect(mapDataUrl("avenues", m, "http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000/map-data/avenues.fab35323.json");
    expect(() => mapDataUrl("streets", m, "http://x")).toThrow();
  });
});
