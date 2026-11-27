// @vitest-environment jsdom
// Tap detection on the map (nyc-map task 7.10; Requirements 37.3, 37.4, 49.5): the 6 px and 500 ms boundaries, a
// double-click and a drag open nothing, and the landmark hit boxes per pointer type. A fake map stands in for MapLibre.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { landmarkAt } from "@/lib/map/live";
import { THEN_CLICK_TOLERANCE_PX } from "@/lib/map/mapOptions";
import { attachTap, TAP_DELAY_MS, TAP_MAX_MOVE_PX, TAP_MAX_PRESS_MS, type Tap } from "@/lib/map/tap";

function fakeMap() {
  const handlers = new Map<string, ((e: unknown) => void)[]>();
  return {
    on: (t: string, f: (e: unknown) => void) => void handlers.set(t, [...(handlers.get(t) ?? []), f]),
    off: (t: string, f: (e: unknown) => void) => void handlers.set(t, (handlers.get(t) ?? []).filter((g) => g !== f)),
    fire: (t: string, e: unknown = {}) => (handlers.get(t) ?? []).forEach((f) => f(e)),
    count: (t: string) => (handlers.get(t) ?? []).length,
  };
}
const at = (x: number, y: number) => ({ point: { x, y }, lngLat: { lat: 40.73, lng: -73.98 }, originalEvent: { pointerType: "mouse" } });

let map: ReturnType<typeof fakeMap>;
let taps: Tap[];
let off: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  map = fakeMap();
  taps = [];
  off = attachTap(map as never, (t) => taps.push(t));
});
afterEach(() => {
  off();
  vi.useRealTimers();
});

/** A press at (100, 100), held `ms`, released `dx` px to the right. */
function press(ms: number, dx: number): void {
  map.fire("mousedown", at(100, 100));
  vi.advanceTimersByTime(ms);
  map.fire("click", at(100 + dx, 100));
  vi.advanceTimersByTime(TAP_DELAY_MS);
}

describe("attachTap", () => {
  it("uses the map's 6 px click tolerance", () => {
    expect(THEN_CLICK_TOLERANCE_PX).toBe(6);
    expect(TAP_MAX_MOVE_PX).toBe(6);
    expect(TAP_MAX_PRESS_MS).toBe(500);
  });

  it.each([
    [5, 1],
    [6, 1],
    [7, 0],
  ])("a release %i px from the press opens %i card", (dx, n) => {
    press(100, dx);
    expect(taps).toHaveLength(n);
  });

  it.each([
    [499, 1],
    [500, 1],
    [501, 0],
  ])("a press held %i ms opens %i card", (ms, n) => {
    press(ms, 0);
    expect(taps).toHaveLength(n);
  });

  it("acts 300 ms after the click, with the point and the pointer type", () => {
    map.fire("mousedown", at(10, 20));
    map.fire("click", at(10, 20));
    vi.advanceTimersByTime(TAP_DELAY_MS - 1);
    expect(taps).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(taps).toEqual([{ at: { lat: 40.73, lon: -73.98 }, point: { x: 10, y: 20 }, touch: false }]);
  });

  it("a double-click (which zooms) opens nothing", () => {
    map.fire("mousedown", at(100, 100));
    map.fire("click", at(100, 100));
    vi.advanceTimersByTime(120);
    map.fire("mousedown", at(100, 100));
    map.fire("click", at(100, 100));
    map.fire("dblclick", at(100, 100));
    vi.advanceTimersByTime(TAP_DELAY_MS * 2);
    expect(taps).toHaveLength(0);
  });

  it("a drag (a move starting before the delay ends) opens nothing", () => {
    map.fire("mousedown", at(100, 100));
    map.fire("click", at(100, 100));
    map.fire("movestart");
    vi.advanceTimersByTime(TAP_DELAY_MS * 2);
    expect(taps).toHaveLength(0);
  });

  it("detaches every listener", () => {
    off();
    for (const t of ["mousedown", "touchstart", "click", "dblclick", "movestart"]) expect(map.count(t)).toBe(0);
    off = () => {};
  });
});

describe("landmarkAt hit boxes (Req 49.5)", () => {
  function hitMap(layers: string[]) {
    const boxes: { layers: string[]; half: number }[] = [];
    return {
      boxes,
      getLayer: (id: string) => (layers.includes(id) ? {} : undefined),
      queryRenderedFeatures: (b: [[number, number], [number, number]], o: { layers: string[] }) => {
        boxes.push({ layers: o.layers, half: (b[1][0] - b[0][0]) / 2 });
        return [];
      },
    };
  }

  it("is 22 px either side for touch and 12 px for a mouse on markers, and 12 px on Landmark_Lines", () => {
    const m = hitMap(["landmark-dots", "landmarks", "landmark-line"]);
    expect(landmarkAt(m as never, { x: 50, y: 50 }, true)).toBeNull();
    expect(landmarkAt(m as never, { x: 50, y: 50 }, false)).toBeNull();
    expect(m.boxes).toEqual([
      { layers: ["landmark-dots", "landmarks"], half: 22 },
      { layers: ["landmark-line"], half: 12 },
      { layers: ["landmark-dots", "landmarks"], half: 12 },
      { layers: ["landmark-line"], half: 12 },
    ]);
  });

  it("returns the marker's id before any line", () => {
    const m = { getLayer: () => ({}), queryRenderedFeatures: (_b: unknown, o: { layers: string[] }) => (o.layers.includes("landmarks") ? [{ properties: { id: "roxy" } }] : [{ properties: { id: "el" } }]) };
    expect(landmarkAt(m as never, { x: 0, y: 0 }, false)).toBe("roxy");
  });
});
