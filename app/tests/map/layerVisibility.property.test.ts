// Property 28: the layer toggles never change the searched district outlines or the answer (nyc-map task 7.17;
// Validates: Requirements 13.14, 53.3, 53.6, 22.7). Generated searched overlays and toggle sequences, driven through
// the MapController and `attachExplore` on a fake map: a toggle switches only its own layers, never a search layer,
// never a search source, and leaves the overlay, card, notice and sheet as they were (the same objects).
import fc from "fast-check";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createMapController, type LayerToggles, type SearchOverlay } from "@/lib/map/controller";
import { attachExplore } from "@/lib/map/explore";
import { LAYER_ORDER, TOGGLE_LAYERS } from "@/lib/map/layers";

const QUICK = process.env.PROPERTY_QUICK === "1";
const KEYS = Object.keys(TOGGLE_LAYERS) as (keyof LayerToggles)[];
const SEARCH_LAYERS = LAYER_ORDER.filter((id) => id.startsWith("search-") || id.startsWith("pin") || id === "place-pin");

function fakeMap() {
  const handlers = new Map<string, ((e: unknown) => void)[]>();
  const setData = vi.fn();
  const sources: string[] = [];
  return {
    setData,
    sources,
    on: (t: string, f: (e: unknown) => void) => handlers.set(t, [...(handlers.get(t) ?? []), f]),
    off: (t: string, f: (e: unknown) => void) => handlers.set(t, (handlers.get(t) ?? []).filter((g) => g !== f)),
    getSource: (id: string) => {
      sources.push(id);
      return { setData };
    },
    getLayer: () => ({}),
    setLayoutProperty: vi.fn(),
    setFilter: vi.fn(),
    setPaintProperty: vi.fn(),
    hasImage: () => false,
    getImage: () => null,
    addImage: vi.fn(),
    removeImage: vi.fn(),
    getZoom: () => 16,
    getBounds: () => ({ getWest: () => -74, getSouth: () => 40.7, getEast: () => -73.9, getNorth: () => 40.8 }),
    isStyleLoaded: () => true,
  };
}

const ring = fc.tuple(fc.double({ min: -74, max: -73.9, noNaN: true }), fc.double({ min: 40.7, max: 40.8, noNaN: true }));
const overlay: fc.Arbitrary<SearchOverlay> = fc.record({
  districts: fc.array(
    fc.record({
      ed: fc.stringMatching(/^31-\d{1,4}$/),
      sides: fc.array(fc.constantFrom("E. 7th", "Ave. A", "W. 63rd", "Broadway"), { maxLength: 4 }),
      geometry: fc.option(ring.map(([lon, lat]) => ({ type: "Polygon", coordinates: [[[lon, lat], [lon + 0.001, lat], [lon, lat + 0.001], [lon, lat]]] }) as never), { nil: null }),
    }),
    { maxLength: 4 },
  ),
  pin: fc.option(fc.record({ lon: fc.constant(-73.98), lat: fc.constant(40.75), estimated: fc.boolean(), tag: fc.constant("74 E 7TH ST") }), { nil: null }),
  vanished: fc.constant(null),
});

describe("Property 28: the layer toggles never change the searched outlines or the answer", () => {
  beforeAll(() => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
  });

  it("holds for generated overlays and toggle sequences", () => {
    fc.assert(
      fc.property(overlay, fc.array(fc.tuple(fc.constantFrom(...KEYS), fc.boolean()), { minLength: 1, maxLength: 12 }), (o, ops) => {
        const map = fakeMap();
        const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 16 } });
        const off = attachExplore(map as never, controller, { reducedMotion: true, origin: "http://127.0.0.1:3000" });
        controller.setFirstFrame();
        controller.setOverlay(o);
        controller.setNotice("a notice");
        controller.openCard({ kind: "landmark", id: "penn", openedBy: "tap" });
        const before = controller.getState();
        map.setLayoutProperty.mockClear();
        map.setFilter.mockClear();
        map.sources.length = 0;
        for (const [k, on] of ops) {
          const was = controller.getState().toggles;
          map.setLayoutProperty.mockClear();
          controller.setToggle(k, on);
          const s = controller.getState();
          expect(s.overlay).toBe(before.overlay);
          expect(s.card).toBe(before.card);
          expect(s.notice).toBe(before.notice);
          expect(s.sheet).toBe(before.sheet);
          expect(s.toggles[k]).toBe(on);
          // Each call shows or hides a toggle layer as its toggle now stands; never a search layer.
          for (const [id, prop, value] of map.setLayoutProperty.mock.calls as [string, string, string][]) {
            expect(SEARCH_LAYERS).not.toContain(id);
            expect(prop).toBe("visibility");
            const key = KEYS.find((x) => (TOGGLE_LAYERS[x] as readonly string[]).includes(id));
            expect(key, id).toBeDefined();
            expect(value).toBe(s.toggles[key!] ? "visible" : "none");
          }
          // A toggle that did not change makes no call; one that did sets at least its own layers.
          if (was[k] === on) expect(map.setLayoutProperty).not.toHaveBeenCalled();
          else expect(map.setLayoutProperty.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([...TOGGLE_LAYERS[k]]));
        }
        // No toggle refilters a layer or re-sends the search sources.
        expect(map.setFilter).not.toHaveBeenCalled();
        expect(map.sources.filter((id) => id.startsWith("search"))).toEqual([]);
        off();
      }),
      { numRuns: QUICK ? 60 : 300, seed: QUICK ? 20261126 : undefined },
    );
  });

  it("no toggle owns a search layer", () => {
    for (const ids of Object.values(TOGGLE_LAYERS)) for (const id of ids) expect(SEARCH_LAYERS).not.toContain(id);
    expect(SEARCH_LAYERS).toEqual(expect.arrayContaining(["search-district-fill", "search-district-line", "pin"]));
  });
});
