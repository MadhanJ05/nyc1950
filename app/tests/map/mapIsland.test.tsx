// The MapIsland's pure parts (nyc-map task 5.4): the `then` map options and camera constraint, the Hero_Image-aligned
// first camera, the tile develop, the worker URL, the Map_Notice selection and texts, and the ZoomButtons and MapNotice
// markup. No WebGL and no MapLibre runtime: the island and its loader are checked by source only, so this file never
// imports maplibre-gl.
// Validates: Requirements 7.4, 7.5, 7.6, 7.8, 12.6, 14.2, 14.3, 14.4, 14.5, 29.4, 37.1, 37.6.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MapNotice } from "@/components/map/MapNotice";
import { ZoomButtons } from "@/components/map/ZoomButtons";
import { HOME_CAMERA, homePadding, project, VIEWPORTS, type Viewport } from "@/lib/map/camera";
import { HERO_IMAGES, heroAlignedCamera, heroCentreFraction, heroScale } from "@/lib/map/hero";
import {
  clampCentre,
  CROSSFADE_MS,
  DEVELOP_MS,
  developMs,
  initialThenCamera,
  MAP_ZOOM,
  mapWorkerPath,
  thenMapOptions,
} from "@/lib/map/mapOptions";
import { mapNoticeText, selectMapNotice, viewFallbackShare } from "@/lib/map/notice";
import { buildStyle, RASTER_LAYER_ID } from "@/lib/map/style";
import { MANHATTAN_TILE_BOUNDS } from "@/lib/tiles/bounds";
// @ts-expect-error plain .mjs script without type declarations
import { mapWorkerFileName } from "../../scripts/copy-data.mjs";

const SRC = join(__dirname, "..", "..", "src");
const read = (...p: string[]) => readFileSync(join(SRC, ...p), "utf8");
const TV = "0123abcd";

describe("then map options (Req 7.5, 7.6, 7.8, 37.1)", () => {
  const style = buildStyle({ instance: "then", toneVersion: TV });
  const o = thenMapOptions({ container: {} as HTMLElement, style, camera: HOME_CAMERA.desktop });

  it("is north-up with no rotation or pitch, no world copies, no MapLibre attribution and no label fade", () => {
    expect(o).toMatchObject({
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      rollEnabled: false,
      maxPitch: 0,
      pitch: 0,
      bearing: 0,
      renderWorldCopies: false,
      attributionControl: false,
      maplibreLogo: false,
      fadeDuration: 0,
      clickTolerance: 6,
    });
  });

  it("keeps every Explore_Mode input on and the bounds and zoom range of Req 7.6", () => {
    expect(o).toMatchObject({ interactive: true, dragPan: true, scrollZoom: true, doubleClickZoom: true, touchZoomRotate: true, keyboard: true });
    expect(o.maxBounds).toEqual([...MANHATTAN_TILE_BOUNDS]);
    expect([o.minZoom, o.maxZoom]).toEqual([11, 19.5]);
    expect(o.style).toBe(style);
    expect(o.center).toEqual([HOME_CAMERA.desktop.lon, HOME_CAMERA.desktop.lat]);
  });

  it("stops the camera centre at the bounds edge and the zoom at 11 and 19.5 (Req 37.6)", () => {
    const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;
    expect(clampCentre(-75, 41, 25)).toEqual({ lon: w, lat: n, zoom: MAP_ZOOM.max });
    expect(clampCentre(-73, 40, 2)).toEqual({ lon: e, lat: s, zoom: MAP_ZOOM.min });
    expect(clampCentre(-73.98, 40.75, 14)).toEqual({ lon: -73.98, lat: 40.75, zoom: 14 });
  });
});

describe("first camera and motion (Req 14.2, 14.3, 29.4)", () => {
  it("is the Home_Camera itself at both reference Viewports", () => {
    for (const c of ["desktop", "mobile"] as const) {
      const cam = heroAlignedCamera(VIEWPORTS[c]);
      expect(cam.zoom).toBeCloseTo(HOME_CAMERA[c].zoom, 9);
      expect(cam.lon).toBeCloseTo(HOME_CAMERA[c].lon, 9);
      expect(cam.lat).toBeCloseTo(HOME_CAMERA[c].lat, 9);
    }
  });

  it("draws the Home_Camera centre where the covering Hero_Image draws it at other sizes, within 2 px", () => {
    const sizes: Viewport[] = [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }, { width: 360, height: 740 }, { width: 430, height: 932 }];
    for (const v of sizes) {
      const c = v.width >= 900 ? "desktop" : "mobile";
      const home = HOME_CAMERA[c];
      const cam = heroAlignedCamera(v);
      const [fx, fy] = heroCentreFraction(c);
      const [x, y] = project(cam, v, homePadding(v), [home.lon, home.lat]);
      expect(Math.abs(x - fx * v.width)).toBeLessThan(2);
      expect(Math.abs(y - fy * v.height)).toBeLessThan(2);
      const cover = Math.max(v.width / HERO_IMAGES[c].width, v.height / HERO_IMAGES[c].height);
      expect(cam.zoom).toBeCloseTo(home.zoom + Math.log2(heroScale(c) * cover), 9);
    }
  });

  it("uses the hero camera only on Map_Home at a Home_Camera, else the shared camera", () => {
    const v = VIEWPORTS.desktop;
    expect(initialThenCamera("home", HOME_CAMERA.desktop, v)).toEqual(heroAlignedCamera(v));
    const moved = { lon: -73.99, lat: 40.72, zoom: 16 };
    expect(initialThenCamera("home", moved, v)).toEqual(moved);
    expect(initialThenCamera("record", HOME_CAMERA.desktop, v)).toEqual(HOME_CAMERA.desktop);
  });

  it("develops tiles over 300 to 600 ms, at once under reduced motion and on the Map_Exhibition", () => {
    expect(DEVELOP_MS).toBeGreaterThanOrEqual(300);
    expect(DEVELOP_MS).toBeLessThanOrEqual(600);
    expect(developMs("home", false)).toBe(DEVELOP_MS);
    expect(developMs("home", true)).toBe(0);
    expect(developMs("exhibition", false)).toBe(0);
    const raster = buildStyle({ instance: "then", toneVersion: TV, rasterFadeMs: 0 }).layers.find((l) => l.id === RASTER_LAYER_ID);
    expect(raster).toMatchObject({ paint: { "raster-fade-duration": 0 } });
  });

  it("cross-fades over 300 ms with --ease, and the live layer starts transparent", () => {
    expect(CROSSFADE_MS).toBe(300);
    const css = read("components", "map", "MapIsland.module.css");
    expect(css).toMatch(/\.live \{[^}]*opacity: 0;[^}]*transition: opacity var\(--dur-1\) var\(--ease\)/);
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
  });
});

describe("worker and chunk (Req 7.2, 7.4)", () => {
  it("serves the worker from our own origin under a versioned name that copy-data writes", () => {
    expect(mapWorkerPath("6.18.0")).toBe(`/map-engine/${mapWorkerFileName("6.18.0")}`);
    expect(() => mapWorkerPath("../x")).toThrow();
  });

  it("keeps MapLibre in the island only, behind next/dynamic with ssr: false", () => {
    const loader = read("components", "map", "MapIslandLoader.tsx");
    expect(loader).toMatch(/dynamic<IslandProps>\(\s*\(\) => import\("\.\/MapIsland"\)/);
    expect(loader).toContain("ssr: false");
    expect(loader).not.toMatch(/from "maplibre-gl"|from "\.\/MapIsland"|lib\/map\/(protocol|mapOptions|camera|hero|style)"/);
    const island = read("components", "map", "MapIsland.tsx");
    expect(island).toContain('"use client"');
    expect(island).toContain('"po-map-island"');
    expect(island).toMatch(/setWorkerSource\(workerPath\)/);
  });
});

describe("Map_Notice (Req 14.4, 14.5)", () => {
  it("says the year of the Then_Layer, and where the record is for a failure", () => {
    expect(mapNoticeText("tiles", "1951").wide).toBe("The 1951 aerial isn't loading right now. The census record is not affected.");
    expect(mapNoticeText("tiles", "1924").narrow).toContain("The 1924 aerial");
    expect(mapNoticeText("failed", "1951")).toEqual({
      narrow: "The map couldn't start in this browser. The census record is below.",
      wide: "The map couldn't start in this browser. The census record is in the panel.",
    });
  });

  it("shows a failure over the tile notice, and nothing otherwise", () => {
    expect(selectMapNotice({ failure: null, fallbackShown: false })).toBeNull();
    expect(selectMapNotice({ failure: null, fallbackShown: true })).toBe("tiles");
    expect(selectMapNotice({ failure: "context", fallbackShown: true })).toBe("failed");
  });

  it("counts only the view's tiles with a known result, at exactly half or more", () => {
    const t = (x: number) => ({ layer: "1951" as const, z: 13, x, y: 1 });
    const results = new Map([["1951/13/1/1", true], ["1951/13/2/1", false], ["1951/13/9/1", true]]);
    expect(viewFallbackShare(results, [t(1), t(2), t(3)])).toBe(0.5);
    expect(viewFallbackShare(results, [t(2), t(3)])).toBe(0);
    expect(viewFallbackShare(new Map(), [t(1)])).toBe(0);
  });

  it("is a polite status slot, empty when there is no notice, with both widths' texts for a failure", () => {
    expect(renderToStaticMarkup(<MapNotice text={null} />)).toMatch(/^<div[^>]*role="status"[^>]*aria-live="polite"[^>]*><\/div>$/);
    const html = renderToStaticMarkup(<MapNotice text={mapNoticeText("failed", "1951")} />);
    expect(html).toContain("is below.</span>");
    expect(html).toContain("is in the panel.</span>");
    expect(html).not.toMatch(/\b(error|\d{3}|stack|race)\b/i);
  });

  // nyc-map task 5.6. Validates: Requirements 14.4, 14.5.
  it("uses the exact requirement texts for the tile notice at both widths and both years", () => {
    for (const year of ["1951", "1924"] as const) {
      const t = `The ${year} aerial isn't loading right now. The census record is not affected.`;
      expect(mapNoticeText("tiles", year)).toEqual({ narrow: t, wide: t });
    }
    expect(mapNoticeText("failed", "1924")).toEqual(mapNoticeText("failed", "1951"));
    const html = renderToStaticMarkup(<MapNotice text={mapNoticeText("tiles", "1924")} />);
    expect(html).toContain(">The 1924 aerial isn&#x27;t loading right now. The census record is not affected.</p>");
    expect(html).not.toContain("<span");
  });
});

describe("ZoomButtons (Req 12.6, 12.9)", () => {
  const html = renderToStaticMarkup(<ZoomButtons onZoomIn={() => {}} onZoomOut={() => {}} />);
  const css = read("components", "map", "ZoomButtons.module.css");

  it("are two native buttons named Zoom in and Zoom out", () => {
    expect(html.match(/<button type="button"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Zoom in"');
    expect(html).toContain('aria-label="Zoom out"');
    expect(html).toMatch(/<svg aria-hidden="true"/);
  });

  it("are at least 44 × 44 px at the right edge, in tokens only", () => {
    expect(css).toMatch(/\.button \{[^}]*width: 44px;[^}]*height: 44px;/);
    expect(css).toMatch(/\.zoom \{[^}]*position: absolute;[^}]*right:/);
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
  });
});
