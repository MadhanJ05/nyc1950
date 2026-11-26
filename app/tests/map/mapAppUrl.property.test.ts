// @vitest-environment jsdom
// Property 22: The URL holds only the path, the camera and one card (nyc-map task 9.14; Validates: Requirements 30.5,
// 30.8, 52.8, 22.5, 53.2). Generated Map_App states and incoming queries go through the live writer (urlSync).
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapController } from "@/lib/map/controller";
import { attachUrlSync, URL_FLUSH_EVENT } from "@/lib/map/urlSync";

const RUNS = process.env.PROPERTY_QUICK ? 50 : 200;
const ALLOWED = /^(at=-?\d+\.\d{5},-?\d+\.\d{5},\d+(\.\d{1,2})?z)?(&?base=map)?(&?(place=1\d{9}|landmark=[a-z0-9-]+))?$/;

let setItem: ReturnType<typeof vi.spyOn>;
let cookie: ReturnType<typeof vi.fn<(v: string) => void>>;
beforeEach(() => {
  setItem = vi.spyOn(Storage.prototype, "setItem");
  cookie = vi.fn<(v: string) => void>();
  Object.defineProperty(document, "cookie", { configurable: true, set: cookie, get: () => "" });
});
afterEach(() => setItem.mockRestore());

describe("Property 22", () => {
  it("writes only the path, at most `at`, the Base and one card, whatever the state and the incoming query", () => {
    const query = fc.dictionary(fc.constantFrom("q", "address", "name", "divider", "year", "layers", "utm_source", "at", "place", "landmark", "base"), fc.string({ maxLength: 12 }), { maxKeys: 5 });
    const state = fc.record({
      lon: fc.double({ min: -74.02, max: -73.9, noNaN: true }),
      lat: fc.double({ min: 40.7, max: 40.88, noNaN: true }),
      zoom: fc.double({ min: 11, max: 19.5, noNaN: true }),
      base: fc.constantFrom("photo" as const, "map" as const),
      divider: fc.integer({ min: 0, max: 100 }),
      year: fc.constantFrom("1951" as const, "1924" as const, "today" as const),
      card: fc.oneof(fc.constant("none"), fc.constant("landmark"), fc.constant("place")),
      layers: fc.boolean(),
    });
    const path = fc.constantFrom("/", "/record/manhattan/74-E-7th-St", "/erased/san-juan-hill");
    fc.assert(
      fc.property(query, state, path, (q, s, p) => {
        const search = new URLSearchParams(q).toString();
        window.history.replaceState(null, "", `${p}${search ? `?${search}` : ""}`);
        const map = { getCenter: () => ({ lng: s.lon, lat: s.lat }), getZoom: () => s.zoom, on: () => undefined, off: () => undefined, jumpTo: () => undefined };
        const c = createMapController({ camera: { lon: s.lon, lat: s.lat, zoom: s.zoom } });
        c.setBase(s.base);
        c.setDivider(s.divider);
        c.setYearView(s.year);
        c.setToggle("landmarks", s.layers);
        if (s.card === "landmark") c.openCard({ kind: "landmark", id: "penn-station", openedBy: "tap" });
        if (s.card === "place")
          c.openCard({
            kind: "place",
            state: "lot",
            at: { lat: s.lat, lon: s.lon },
            answer: { lot: { bbl: "1004480021", address: "74 E 7th St", search_address: "74 E 7th St, Manhattan", year: 1897, approximate: false, conflict: false, lat: s.lat, lon: s.lon, name_1950: null, range_lowest: null }, districts: [], neighbourhood: null, landmark: null, vanished: null },
            openedBy: "tap",
          });
        const off = attachUrlSync(map as never, c, { camera: { lon: s.lon, lat: s.lat, zoom: s.zoom }, base: s.base, card: null }, { fetch: (async () => new Response("{}", { status: 404 })) as never });
        window.dispatchEvent(new Event(URL_FLUSH_EVENT));
        off();
        expect(window.location.pathname).toBe(p);
        const written = window.location.search.replace(/^\?/, "");
        expect(written, written).toMatch(ALLOWED);
        expect(written).not.toMatch(/divider|year|layers|utm|address|name=|q=|E 7th|E%207th|7th|Manhattan/);
      }),
      { numRuns: RUNS },
    );
    expect(setItem).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
  });
});
