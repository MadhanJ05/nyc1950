// @vitest-environment jsdom
// The Map_View region name and hidden description (nyc-map tasks 16.1, 16.4; Requirement 27.2).
import { describe, expect, it } from "vitest";
import { attachRegion } from "@/lib/map/live";
import { createMapController, DEFAULT_TOGGLES } from "@/lib/map/controller";
import { regionDescription, regionName, regionPlace } from "@/lib/map/region";

describe("regionName", () => {
  it("names the districts drawn, or Manhattan, and the surveys in view", () => {
    expect(regionName({ eds: [], year: "1951", base: "photo" })).toBe("Aerial map of Manhattan, 1951");
    expect(regionName({ eds: ["31-533"], year: "1951", base: "photo" })).toBe("Aerial map of district 31-533, 1951");
    expect(regionName({ eds: ["31-549", "31-551"], year: "1924", base: "photo" })).toBe("Aerial map of districts 31-549 and 31-551, 1924");
    expect(regionName({ eds: [], year: "1951", base: "map", place: "San Juan Hill" })).toBe("Drawn map of San Juan Hill, 1950");
    expect(regionPlace(["a", "b", "c", "d"])).toBe("4 districts");
  });
});

describe("regionDescription", () => {
  it("names the layers that are on and the Landmarks in view, and no street", () => {
    expect(regionDescription(DEFAULT_TOGGLES, 3)).toBe("Layers on: 1950 districts, landmarks, street names, neighbourhoods. 3 landmarks in view.");
    expect(regionDescription({ ...DEFAULT_TOGGLES, landmarks: false }, 3)).toBe("Layers on: 1950 districts, street names, neighbourhoods.");
    expect(regionDescription({ districts: false, landmarks: true, streets: false, neighbourhoods: false }, 1)).toBe("Layers on: landmarks. 1 landmark in view.");
    expect(regionDescription({ districts: false, landmarks: false, streets: false, neighbourhoods: false }, 0)).toBe("No layers on.");
  });
});

describe("attachRegion", () => {
  it("writes the name and description on the region and follows the controller and the camera", () => {
    document.body.innerHTML = `<div role="region" aria-label="Aerial map of Manhattan, 1951" data-map-backdrop="record"><p data-map-desc=""></p><div id="c"></div></div>`;
    const handlers: Record<string, (() => void)[]> = {};
    const features = [{ properties: { id: "penn" } }, { properties: { id: "penn" } }, { properties: { id: "roxy" } }];
    const map = {
      getContainer: () => document.getElementById("c")!,
      getLayer: (id: string) => (id === "landmark-dots" ? {} : undefined),
      queryRenderedFeatures: () => features,
      on: (e: string, f: () => void) => void (handlers[e] ??= []).push(f),
      once: (e: string, f: () => void) => void (handlers[e] ??= []).push(f),
      off: () => undefined,
    };
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
    const off = attachRegion(map as never, controller);
    const region = document.querySelector("[role=region]")!;
    handlers.idle?.forEach((f) => f());
    expect(region.getAttribute("aria-label")).toBe("Aerial map of Manhattan, 1951");
    expect(region.hasAttribute("data-region-live"), "the live chunk marks the region once attached").toBe(true);
    expect(document.querySelector("[data-map-desc]")!.textContent).toBe("Layers on: 1950 districts, landmarks, street names, neighbourhoods. 2 landmarks in view.");
    controller.setOverlay({ districts: [{ ed: "31-533", sides: [], geometry: null }], pin: null, vanished: null });
    controller.setThen("1924");
    expect(region.getAttribute("aria-label")).toBe("Aerial map of district 31-533, 1924");
    off();
    expect(region.hasAttribute("data-region-live")).toBe(false);
  });
});

describe("aboveSheetPanPx (Req 26.10)", () => {
  it("pans a tap under the half sheet to the middle of the map above it, below 900 px only", async () => {
    const { aboveSheetPanPx } = await import("@/lib/map/live");
    const v = { width: 390, height: 844 };
    // Visible map above the half sheet: 72 .. 422, middle 247.
    expect(aboveSheetPanPx({ x: 195, y: 200 }, v)).toBe(0);
    expect(aboveSheetPanPx({ x: 195, y: 600 }, v)).toBe(353);
    expect(aboveSheetPanPx({ x: 195, y: 410 }, v)).toBe(163);
    expect(aboveSheetPanPx({ x: 195, y: 80 }, v)).toBe(-167);
    expect(aboveSheetPanPx({ x: 700, y: 800 }, { width: 1440, height: 900 })).toBe(0);
  });
});
