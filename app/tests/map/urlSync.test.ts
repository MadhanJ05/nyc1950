// @vitest-environment jsdom
// The Camera_URL on the live map (nyc-map task 9.13; Requirements 52.2, 52.4 to 52.6, 52.8).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapController } from "@/lib/map/controller";
import { attachUrlSync, URL_WRITE_MS } from "@/lib/map/urlSync";

function fakeMap(center = { lng: -73.9862, lat: 40.7268 }, zoom = 17) {
  const handlers: Record<string, (() => void)[]> = {};
  return {
    center,
    zoom,
    jumps: [] as object[],
    getCenter() {
      return this.center;
    },
    getZoom() {
      return this.zoom;
    },
    jumpTo(o: object) {
      this.jumps.push(o);
    },
    on: (e: string, f: () => void) => void (handlers[e] ??= []).push(f),
    off: () => undefined,
    fire: (e: string) => handlers[e]?.forEach((f) => f()),
  };
}

const LOT = { bbl: "1004480021", address: "74 E 7th St", search_address: "74 E 7th St, Manhattan", year: 1897, approximate: false, conflict: false, lat: 40.72716, lon: -73.98672, name_1950: null, range_lowest: null };
const HERE = { lot: LOT, districts: [{ ed: "31-533", sides: [] }], neighbourhood: null, landmark: null, vanished: null };

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/?utm=x");
});
afterEach(() => vi.useRealTimers());

describe("attachUrlSync", () => {
  it("writes the canonical Camera_URL 500 ms after a camera stop, dropping other parameters, with no history entry", () => {
    const map = fakeMap();
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
    const before = window.history.length;
    const off = attachUrlSync(map as never, controller, { camera: null, base: "photo", card: null }, { fetch: vi.fn() as never });
    map.fire("moveend");
    vi.advanceTimersByTime(URL_WRITE_MS - 1);
    expect(window.location.search).toBe("?utm=x");
    vi.advanceTimersByTime(1);
    expect(`${window.location.pathname}${window.location.search}`).toBe("/?at=40.72680,-73.98620,17z");
    expect(window.history.length).toBe(before);
    controller.setBase("map");
    expect(window.location.search).toBe("?at=40.72680,-73.98620,17z&base=map");
    controller.openCard({ kind: "landmark", id: "penn-station", openedBy: "tap" });
    vi.advanceTimersByTime(URL_WRITE_MS);
    expect(window.location.search).toBe("?at=40.72680,-73.98620,17z&base=map&landmark=penn-station");
    controller.closeCard();
    vi.advanceTimersByTime(URL_WRITE_MS);
    expect(window.location.search).toBe("?at=40.72680,-73.98620,17z&base=map");
    off();
  });

  it("opens a Place_Card from place= by BBL, centred on the lot at zoom 17 without an at camera", async () => {
    vi.useRealTimers();
    const map = fakeMap();
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
    const f = vi.fn(async () => new Response(JSON.stringify(HERE), { status: 200 }));
    attachUrlSync(map as never, controller, { camera: null, base: "photo", card: { kind: "place", bbl: "1004480021" } }, { fetch: f as never });
    await vi.waitFor(() => expect(controller.getState().card.kind).toBe("place"));
    expect(f).toHaveBeenCalledWith("/api/here?bbl=1004480021");
    expect(controller.getState().card).toMatchObject({ kind: "place", state: "lot", openedBy: "url", at: { lat: LOT.lat, lon: LOT.lon } });
    expect(map.jumps).toEqual([{ center: [LOT.lon, LOT.lat], zoom: 17 }]);
  });

  it("ignores an unknown BBL or Landmark with no card and no error", async () => {
    vi.useRealTimers();
    const map = fakeMap();
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
    const notFound = vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 }));
    attachUrlSync(map as never, controller, { camera: null, base: "photo", card: { kind: "place", bbl: "1999999999" } }, { fetch: notFound as never });
    const noFeature = vi.fn(async () => new Response(JSON.stringify({ features: [] }), { status: 200 }));
    attachUrlSync(map as never, controller, { camera: null, base: "photo", card: { kind: "landmark", id: "nowhere" } }, { fetch: noFeature as never });
    await new Promise((r) => setTimeout(r, 20));
    expect(controller.getState().card.kind).toBe("none");
    expect(map.jumps).toEqual([]);
  });
});
