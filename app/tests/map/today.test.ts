// @vitest-environment jsdom
// Then and now on two maps with stub engines (nyc-map task 13.4; Req 21.2, 22): a move of the `then` map copies its
// centre and zoom to the `today` follower once, inside the same handler, with no feedback loop; `TODAY` removes the
// clip and hides the `then` raster, and a year brings both back.
import { describe, expect, it, vi } from "vitest";
import { createMapController } from "@/lib/map/controller";
import { RASTER_LAYER_ID } from "@/lib/map/style";
import { attachToday } from "@/lib/map/today";

function stubMap(name: string, log: string[]) {
  const handlers = new Map<string, (() => void)[]>();
  let center = { lng: -73.98, lat: 40.73 };
  let zoom = 15;
  const layout = new Map<string, string>();
  const m = {
    name,
    layout,
    fire: (t: string) => (handlers.get(t) ?? []).forEach((f) => f()),
    on: (t: string, f: () => void) => void handlers.set(t, [...(handlers.get(t) ?? []), f]),
    off: (t: string, f: () => void) => void handlers.set(t, (handlers.get(t) ?? []).filter((g) => g !== f)),
    once: () => {},
    getCenter: () => center,
    getZoom: () => zoom,
    getPadding: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
    setPadding: () => {},
    jumpTo: vi.fn((o: { center: { lng: number; lat: number }; zoom: number }) => {
      log.push(`${name}.jumpTo`);
      center = o.center;
      zoom = o.zoom;
      // A follower whose jump re-entered the leader would loop without the guard.
      if (name === "today") then.fire("move");
    }),
    move: (c: { lng: number; lat: number }, z: number) => {
      center = c;
      zoom = z;
      m.fire("move");
    },
    redraw: () => void log.push(`${name}.redraw`),
    resize: () => {},
    remove: () => {},
    getLayer: (id: string) => (id === RASTER_LAYER_ID ? {} : undefined),
    setLayoutProperty: (id: string, _p: string, v: string) => void layout.set(id, v),
    setPaintProperty: () => {},
    setFilter: () => {},
    getSource: () => ({ setData: () => {}, setTiles: () => {}, tiles: [""] }),
    hasImage: () => false,
    addImage: () => {},
    getZoomRounded: () => zoom,
    getBounds: () => ({ getWest: () => -74, getSouth: () => 40.7, getEast: () => -73.9, getNorth: () => 40.8 }),
    isStyleLoaded: () => true,
  };
  return m;
}
let then: ReturnType<typeof stubMap>;

describe("attachToday", () => {
  it("syncs once per move in the same handler, and TODAY removes the clip and hides the then raster", () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const log: string[] = [];
    then = stubMap("then", log);
    const today = stubMap("today", log);
    const parent = document.createElement("div");
    const container = document.createElement("div");
    parent.appendChild(container);
    document.body.appendChild(parent);
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.73, zoom: 15 } });
    const off = attachToday(then as never, controller, { container, createMap: () => today as never, toneVersion: "0123abcd", reducedMotion: true, origin: "http://127.0.0.1" });

    log.length = 0;
    then.move({ lng: -73.99, lat: 40.74 }, 16.5);
    // One jump of the follower, at the leader's centre and zoom, during the move itself; its re-entry is ignored.
    expect(log.filter((l) => l === "today.jumpTo")).toHaveLength(1);
    expect(today.getCenter()).toEqual({ lng: -73.99, lat: 40.74 });
    expect(today.getZoom()).toBe(16.5);

    controller.setYearView("1951");
    expect(container.style.clipPath).toMatch(/^inset\(/);
    expect(then.layout.get(RASTER_LAYER_ID)).toBe("visible");
    controller.setYearView("today");
    expect(container.style.clipPath).toBe("none");
    expect(then.layout.get(RASTER_LAYER_ID)).toBe("none");
    controller.setYearView("1924");
    expect(container.style.clipPath).toMatch(/^inset\(/);
    expect(then.layout.get(RASTER_LAYER_ID)).toBe("visible");
    off();
    vi.unstubAllGlobals();
  });
});
