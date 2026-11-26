// @vitest-environment jsdom
// "Show original" (nyc-map task 6A.10; Requirements 57.1, 57.3, 57.4, 57.5).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaseSwitch } from "@/components/map/BaseSwitch";
import { createMapController } from "@/lib/map/controller";
import { attachOriginal, ORIGINAL_LAYER_ID, ORIGINAL_SOURCE_ID } from "@/lib/map/original";
import { HOLD_MS, pressAndHold } from "@/lib/map/press";

const CAM = { lon: -73.98, lat: 40.75, zoom: 14 };
afterEach(cleanup);

describe("the controller's base and original state", () => {
  it("starts on Photo with the original off; Map turns the original off and ignores turning it on", () => {
    const c = createMapController({ camera: CAM });
    expect([c.getState().base, c.getState().original]).toEqual(["photo", false]);
    c.setOriginal(true);
    expect(c.getState().original).toBe(true);
    c.setBase("map");
    expect([c.getState().base, c.getState().original]).toEqual(["map", false]);
    c.setOriginal(true);
    expect(c.getState().original).toBe(false);
    c.setBase("bogus" as never);
    expect(c.getState().base).toBe("map");
  });
});

describe("press and hold", () => {
  it("a short press does not peek; a hold peeks until release, and the release reports it", () => {
    vi.useFakeTimers();
    const peek = vi.fn();
    const p = pressAndHold(peek);
    p.down();
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(p.up()).toBe(false);
    expect(peek).not.toHaveBeenCalled();
    p.down();
    vi.advanceTimersByTime(HOLD_MS);
    expect(peek).toHaveBeenLastCalledWith(true);
    expect(p.up()).toBe(true);
    expect(peek).toHaveBeenLastCalledWith(false);
    p.down();
    vi.advanceTimersByTime(HOLD_MS);
    p.cancel();
    expect(peek).toHaveBeenLastCalledWith(false);
    vi.useRealTimers();
  });
});

function fakeMap() {
  const sources = new Map<string, unknown>();
  const layers = new Map<string, { layout?: Record<string, unknown> }>();
  const vis = new Map<string, string>();
  return {
    sources,
    vis,
    addSource: vi.fn((id: string, s: unknown) => sources.set(id, s)),
    addLayer: vi.fn((l: { id: string; layout?: Record<string, unknown> }, _before?: string) => {
      layers.set(l.id, l);
      vis.set(l.id, String(l.layout?.visibility ?? "visible"));
    }),
    getSource: (id: string) => sources.get(id),
    getLayer: (id: string) => layers.get(id),
    setLayoutProperty: (id: string, _k: string, v: string) => vis.set(id, v),
    getStyle: () => ({ layers: [{ id: "background" }, { id: "aerial" }, { id: "districts-explore" }] }),
    isStyleLoaded: () => true,
    on: vi.fn(),
    off: vi.fn(),
  };
}

describe("attachOriginal", () => {
  it("requests no Original_View tile before the first use, then shows and hides one layer above the colour", () => {
    const map = fakeMap();
    const c = createMapController({ camera: CAM });
    const off = attachOriginal(map as never, c, { toneVersion: "0a1b2c3d", year: "1951" });
    expect(map.addSource).not.toHaveBeenCalled();
    c.setOriginal(true);
    expect(map.addSource).toHaveBeenCalledTimes(1);
    const src = map.sources.get(ORIGINAL_SOURCE_ID) as { tiles: string[] };
    expect(src.tiles[0]).toContain("tone=original");
    expect(map.addLayer.mock.calls[0][1]).toBe("districts-explore");
    expect(map.vis.get(ORIGINAL_LAYER_ID)).toBe("visible");
    c.setOriginal(false);
    expect(map.vis.get(ORIGINAL_LAYER_ID)).toBe("none");
    c.setOriginal(true);
    expect(map.addSource).toHaveBeenCalledTimes(1);
    off();
  });
});

describe("BaseSwitch: Show original", () => {
  it("is a pressed-state toggle button in a labelled group, toggled by a click", () => {
    const c = createMapController({ camera: CAM });
    render(<BaseSwitch controller={c} />);
    expect(screen.getByRole("group", { name: "Base map" })).toBeTruthy();
    const b = screen.getByRole("button", { name: "Show original" });
    expect(b.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(b);
    expect(c.getState().original).toBe(true);
    expect(b.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(b);
    expect(c.getState().original).toBe(false);
  });

  it("switches the Base with two pressed-state buttons, and Show original is Photo only", () => {
    const c = createMapController({ camera: CAM });
    render(<BaseSwitch controller={c} />);
    const photo = screen.getByRole("button", { name: "Base map: Photo" });
    const mapBtn = screen.getByRole("button", { name: "Base map: Map" });
    expect([photo.getAttribute("aria-pressed"), mapBtn.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
    fireEvent.click(mapBtn);
    expect(c.getState().base).toBe("map");
    expect(mapBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Show original" })).toBeNull();
    fireEvent.click(photo);
    expect(c.getState().base).toBe("photo");
    expect(screen.getByRole("button", { name: "Show original" })).toBeTruthy();
  });

  it("is hidden while the Base is Map", () => {
    const c = createMapController({ camera: CAM });
    render(<BaseSwitch controller={c} />);
    act(() => c.setBase("map"));
    expect(screen.queryByRole("button", { name: "Show original" })).toBeNull();
  });
});
