// Camera math unit tests (nyc-map task 4.2; Req 17.6, 11.4).
// Pure: no network, no DOM.
import { describe, expect, it } from "vitest";
import {
  ATTRIBUTION_CLEAR_PX,
  DEMO_AREAS,
  fitCamera,
  FRAME_MARGIN_PX,
  fromWorld,
  HOME_CAMERA,
  homeCamera,
  HOME_FRAME,
  homePadding,
  landingCamera,
  type LonLat,
  type LonLatBox,
  mapPadding,
  PANEL_WIDTH,
  project,
  SEARCH_BAND_PX,
  servedEdgesPx,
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

  it("clamps the zoom to 16..17 (the aerial is sharp to camera zoom 17)", () => {
    for (const c of CLASSES) {
      const v = VIEWPORTS[c];
      expect(landingCamera(HOME_FRAME, PIN, v).zoom).toBe(16);
      expect(landingCamera([PIN[0], PIN[1], PIN[0], PIN[1]], PIN, v).zoom).toBe(17);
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
  it.each(CLASSES)("equals a fresh homeCamera() at %s", (c) => {
    expect(HOME_CAMERA[c]).toEqual(homeCamera(c));
  });

  it.each(CLASSES)("is fitCamera(HOME_FRAME) when nothing moves it, and keeps HOME_FRAME in view at %s", (c) => {
    const v = VIEWPORTS[c];
    const p = homePadding(v);
    // The zoom is the fit of HOME_FRAME (in the area above the Attribution_Line below 900 px).
    const fitPad = c === "mobile" ? { ...p, bottom: p.bottom + ATTRIBUTION_CLEAR_PX } : p;
    expect(HOME_CAMERA[c].zoom).toBe(fitCamera(HOME_FRAME, v, fitPad).zoom);
    for (const pt of [[HOME_FRAME[0], HOME_FRAME[3]], [HOME_FRAME[2], HOME_FRAME[1]]] as LonLat[]) {
      const [x, y] = project(HOME_CAMERA[c], v, p, pt);
      expect(x).toBeGreaterThanOrEqual(p.left + FRAME_MARGIN_PX - 0.5);
      expect(x).toBeLessThanOrEqual(v.width - p.right - FRAME_MARGIN_PX + 0.5);
      expect(y).toBeGreaterThanOrEqual(fitPad.top + FRAME_MARGIN_PX - 0.5);
      expect(y).toBeLessThanOrEqual(v.height - fitPad.bottom - FRAME_MARGIN_PX + 0.5);
    }
  });

  it.each(CLASSES)("shows no --ink column between the Panel (or the left edge) and the aerial, nor at the right edge, at %s", (c) => {
    const v = VIEWPORTS[c];
    const p = homePadding(v);
    const [west, east] = servedEdgesPx(HOME_CAMERA[c], v, p);
    expect(west).toBeLessThanOrEqual(p.left);
    expect(east).toBeGreaterThanOrEqual(v.width);
  });

  it("moves the desktop camera east of the plain fit, which would leave a 76 px --ink column right of the Panel", () => {
    const v = VIEWPORTS.desktop;
    const p = homePadding(v);
    const plain = fitCamera(HOME_FRAME, v, p);
    expect(Math.round(servedEdgesPx(plain, v, p)[0] - p.left)).toBe(76);
    expect(HOME_CAMERA.desktop.lon).toBeGreaterThan(plain.lon);
    expect(HOME_CAMERA.desktop.lat).toBeCloseTo(plain.lat, 5);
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
    expect(() => tilesForCamera(cam, v, [9])).toThrow(RangeError);
    expect(() => tilesForCamera(cam, v, [19])).toThrow(RangeError);
  });

  it("maps a fractional zoom to the levels either side of zoom + 1, clamped to 10..18", () => {
    expect(tileLevelsFor(16.4)).toEqual([17, 18]);
    expect(tileLevelsFor(16)).toEqual([17]);
    expect(tileLevelsFor(18)).toEqual([18]);
    expect(tileLevelsFor(9.5)).toEqual([10, 11]);
    expect(tileLevelsFor(8.5)).toEqual([10]);
  });
});
