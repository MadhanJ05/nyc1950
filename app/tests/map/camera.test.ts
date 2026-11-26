// Camera math unit tests (nyc-map task 4.2; Req 17.6, 11.4).
// Pure: no network, no DOM.
import { describe, expect, it } from "vitest";
import {
  DEMO_AREAS,
  fitCamera,
  fromWorld,
  HOME_CAMERA,
  HOME_FRAME,
  homePadding,
  landingCamera,
  type LonLat,
  type LonLatBox,
  mapPadding,
  PANEL_WIDTH,
  project,
  SEARCH_BAND_PX,
  sheetHeight,
  tileLevelsFor,
  tilesForCamera,
  toWorld,
  VIEWPORTS,
  viewportClass,
  type ViewportClass,
} from "../../src/lib/map/camera";

const CLASSES: ViewportClass[] = ["mobile", "desktop"];
// 74 E 7th St (Census geocoder, app/data/geocode_cache.json).
const PIN: LonLat = [-73.986638, 40.727296];
// A small box around the pin (about 60 m), so the zoom is not pinned to a clamp edge by the box alone.
const SMALL_BOX: LonLatBox = [-73.9871, 40.727, -73.9862, 40.7276];

describe("viewport classes and padding", () => {
  it("classifies at the 900 px threshold", () => {
    expect(viewportClass({ width: 899, height: 800 })).toBe("mobile");
    expect(viewportClass({ width: 900, height: 800 })).toBe("desktop");
    expect(viewportClass(VIEWPORTS.mobile)).toBe("mobile");
    expect(viewportClass(VIEWPORTS.desktop)).toBe("desktop");
  });

  it("sizes the sheet and the insets", () => {
    const m = VIEWPORTS.mobile;
    expect(sheetHeight(m, "peek")).toBe(132);
    expect(sheetHeight(m, "half")).toBe(422);
    expect(sheetHeight(m, "full")).toBe(844 - 72);
    expect(mapPadding(VIEWPORTS.desktop)).toEqual({ top: 0, right: 0, bottom: 0, left: PANEL_WIDTH });
    expect(mapPadding(m)).toEqual({ top: SEARCH_BAND_PX, right: 0, bottom: 422, left: 0 });
  });

  it("round-trips Web Mercator", () => {
    const [lon, lat] = fromWorld(toWorld(PIN));
    expect(lon).toBeCloseTo(PIN[0], 9);
    expect(lat).toBeCloseTo(PIN[1], 9);
  });
});

describe("landingCamera (Req 17.6)", () => {
  it("draws the Pin at the centre of the visible area right of the Panel (desktop)", () => {
    const v = VIEWPORTS.desktop;
    const p = mapPadding(v, "half");
    const cam = landingCamera(SMALL_BOX, PIN, v, p);
    const [x, y] = project(cam, v, p, PIN);
    expect(x).toBeCloseTo(932, 6);
    expect(y).toBeCloseTo(450, 6);
    expect(x).toBeGreaterThan(PANEL_WIDTH);
  });

  it("draws the Pin at the centre of the visible area below the search band and above the half sheet (mobile)", () => {
    const v = VIEWPORTS.mobile;
    const p = mapPadding(v, "half");
    const cam = landingCamera(SMALL_BOX, PIN, v, p);
    const [x, y] = project(cam, v, p, PIN);
    expect(x).toBeCloseTo(195, 6);
    expect(y).toBeCloseTo(247, 6);
    expect(y).toBeGreaterThan(SEARCH_BAND_PX);
    expect(y).toBeLessThan(v.height - sheetHeight(v, "half"));
  });

  it("keeps every box corner inside the visible area when not clamped", () => {
    for (const c of CLASSES) {
      const v = VIEWPORTS[c];
      const p = mapPadding(v, "half");
      // About ±125 m by ±110 m around the Pin: lands strictly inside 16..18 at both Viewports.
      const box: LonLatBox = [PIN[0] - 0.0015, PIN[1] - 0.001, PIN[0] + 0.0015, PIN[1] + 0.001];
      const cam = landingCamera(box, PIN, v, p);
      expect(cam.zoom).toBeGreaterThan(16);
      expect(cam.zoom).toBeLessThan(18);
      for (const pt of [[box[0], box[1]], [box[2], box[3]], [box[0], box[3]], [box[2], box[1]]] as LonLat[]) {
        const [x, y] = project(cam, v, p, pt);
        expect(x).toBeGreaterThanOrEqual(p.left);
        expect(x).toBeLessThanOrEqual(v.width - p.right);
        expect(y).toBeGreaterThanOrEqual(p.top);
        expect(y).toBeLessThanOrEqual(v.height - p.bottom);
      }
      expect(Math.round(cam.zoom * 100)).toBeCloseTo(cam.zoom * 100, 6);
    }
  });

  it("clamps the zoom to 16..18", () => {
    for (const c of CLASSES) {
      const v = VIEWPORTS[c];
      expect(landingCamera(HOME_FRAME, PIN, v).zoom).toBe(16);
      expect(landingCamera([PIN[0], PIN[1], PIN[0], PIN[1]], PIN, v).zoom).toBe(18);
      expect(landingCamera(HOME_FRAME, PIN, v, undefined, { minZoom: 14 }).zoom).toBe(14);
    }
  });

  it("is north-up with the Pin as centre, and rejects bad input", () => {
    const cam = landingCamera(SMALL_BOX, PIN, VIEWPORTS.desktop);
    expect([cam.lon, cam.lat]).toEqual([PIN[0], PIN[1]]);
    expect(Object.keys(cam).sort()).toEqual(["lat", "lon", "zoom"]);
    expect(() => landingCamera([], null, VIEWPORTS.desktop)).toThrow(RangeError);
    expect(() => landingCamera(SMALL_BOX, PIN, VIEWPORTS.desktop, undefined, { minZoom: 12 })).toThrow(RangeError);
  });
});

describe("HOME_CAMERA (Req 11.4)", () => {
  it.each(CLASSES)("equals a fresh fitCamera(HOME_FRAME) at %s", (c) => {
    const v = VIEWPORTS[c];
    const fresh = fitCamera(HOME_FRAME, v, homePadding(v));
    expect(HOME_CAMERA[c].zoom).toBe(fresh.zoom);
    expect(HOME_CAMERA[c].lon).toBeCloseTo(fresh.lon, 5);
    expect(HOME_CAMERA[c].lat).toBeCloseTo(fresh.lat, 5);
  });

  it.each(CLASSES)("frames both Demo_Areas in the visible area at %s", (c) => {
    const v = VIEWPORTS[c];
    const p = homePadding(v);
    for (const box of Object.values(DEMO_AREAS)) {
      for (const pt of [[box[0], box[3]], [box[2], box[1]]] as LonLat[]) {
        const [x, y] = project(HOME_CAMERA[c], v, p, pt);
        expect(x).toBeGreaterThanOrEqual(p.left);
        expect(x).toBeLessThanOrEqual(v.width - p.right);
        expect(y).toBeGreaterThanOrEqual(p.top);
        expect(y).toBeLessThanOrEqual(v.height - p.bottom);
      }
    }
  });

  it("needs 65 desktop and 21 mobile tiles", () => {
    const count = (c: ViewportClass): number =>
      tilesForCamera(HOME_CAMERA[c], VIEWPORTS[c], tileLevelsFor(HOME_CAMERA[c].zoom), homePadding(VIEWPORTS[c]))
        .length;
    expect(count("desktop")).toBe(65);
    expect(count("mobile")).toBe(21);
  });
});

describe("tilesForCamera", () => {
  const v = VIEWPORTS.desktop;
  const cam = landingCamera(SMALL_BOX, PIN, v);
  const p = mapPadding(v, "half");

  it("is sorted, de-duplicated and independent of zoom order or repeats", () => {
    const a = tilesForCamera(cam, v, [17, 18], p);
    const b = tilesForCamera(cam, v, [18, 17, 18, 17], p);
    expect(b).toEqual(a);
    expect(a.length).toBeGreaterThan(0);
    const keys = a.map((t) => `${t.z}/${t.x}/${t.y}`);
    expect(new Set(keys).size).toBe(keys.length);
    const sorted = [...a].sort((s, t) => s.z - t.z || s.x - t.x || s.y - t.y);
    expect(a).toEqual(sorted);
  });

  it("returns no tiles for a camera outside Manhattan", () => {
    expect(tilesForCamera({ lon: -71.06, lat: 42.36, zoom: 16 }, v, [17])).toEqual([]);
  });

  it("throws for non-integer or out-of-range levels", () => {
    expect(() => tilesForCamera(cam, v, [17.5])).toThrow(RangeError);
    expect(() => tilesForCamera(cam, v, [10])).toThrow(RangeError);
    expect(() => tilesForCamera(cam, v, [19])).toThrow(RangeError);
  });

  it("maps a fractional zoom to the levels either side of zoom + 1, clamped to 11..18", () => {
    expect(tileLevelsFor(16.4)).toEqual([17, 18]);
    expect(tileLevelsFor(16)).toEqual([17]);
    expect(tileLevelsFor(18)).toEqual([18]);
    expect(tileLevelsFor(9.5)).toEqual([11]);
  });
});
