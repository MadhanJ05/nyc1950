// The `then` map's MapLibre options and the island's motion and worker constants (nyc-map Req 7.5, 7.6, 7.8, 14.2,
// 14.3, 37.1, 37.6; design sections 1, 10 and 11).
//
// Pure: no DOM and no MapLibre runtime code (types only), so the unit tests check the options without WebGL. The
// MapIsland adds what needs MapLibre at run time: the `transformConstrain` callback (it returns a MapLibre `LngLat`
// built from `clampCentre`) and `touchZoomRotate.disableRotation()` / `keyboard.disableRotation()`.

import type { MapOptions } from "maplibre-gl";
import { CITY_TILE_BOUNDS, MANHATTAN_TILE_BOUNDS, type LonLatBox } from "../tiles/bounds";
import { HOME_CAMERA, mapPadding, toWorld, worldPx, type Camera, type Padding, type Viewport } from "./camera";
import { heroAlignedCamera } from "./hero";
import type { StyleSpecification } from "./layers";
import type { MapWorld } from "./world";

/**
 * The camera's zoom range (Req 7.6). Tiles stop at the Proxied_Zoom_Range's 18 and are overzoomed above it. `min` is the
 * floor under the zoom-out limit of `surveyMinZoom` (8.5 since 1 Dec 2026, was 11: the whole city fits a phone at 8.9).
 */
export const MAP_ZOOM = Object.freeze({ min: 8.5, max: 19.5 });

/** The survey the camera stays over (nyc-map task 25, Req 63): the whole city for 1951, Manhattan for 1924. */
export function surveyBounds(year: "1951" | "1924"): LonLatBox {
  return year === "1924" ? MANHATTAN_TILE_BOUNDS : CITY_TILE_BOUNDS;
}

const floor2 = (v: number): number => Math.floor(v * 100) / 100;

/**
 * The zoom at which `bounds` just fits the visible map area (the viewport less `padding` and FIT_MARGIN_PX), to 2 decimals, within
 * MAP_ZOOM. Zooming out stops there: the whole survey is in view and no further (the owner, 1 Dec 2026: "it doesn't
 * load the full map. even if I zoom out").
 */
/** Room left around the survey at the zoom-out limit, px on each side, so its edge never touches the screen's. */
export const FIT_MARGIN_PX = 16;

export function fitZoom(bounds: LonLatBox, v: Viewport, padding: Padding): number {
  const [x0, y0] = toWorld([bounds[0], bounds[3]]);
  const [x1, y1] = toWorld([bounds[2], bounds[1]]);
  const w = Math.max(1, v.width - padding.left - padding.right - 2 * FIT_MARGIN_PX);
  const h = Math.max(1, v.height - padding.top - padding.bottom - 2 * FIT_MARGIN_PX);
  const z = Math.min(Math.log2(w / ((x1 - x0) * worldPx(0))), Math.log2(h / ((y1 - y0) * worldPx(0))));
  return Math.min(MAP_ZOOM.max, Math.max(MAP_ZOOM.min, floor2(z)));
}

/** The zoom-out limit for a year at a viewport: its survey fitted above the `peek` sheet (phones) or beside the Panel. */
export const surveyMinZoom = (year: "1951" | "1924", v: Viewport): number => fitZoom(surveyBounds(year), v, mapPadding(v, "peek"));
/** A pointer down and up within this many px is a tap on the `then` map (Req 37.3; design section 17.3). */
export const THEN_CLICK_TOLERANCE_PX = 6;
/** The Hero_Image (or `--ink` ground) to live map cross-fade (Req 14.2). Mirrored by `--dur-1` in MapIsland.module.css. */
export const CROSSFADE_MS = 300;
/** The tile "develop": `raster-fade-duration` within 300 to 600 ms (Req 14.3). */
export const DEVELOP_MS = 450;

/** Where the Map_Engine's worker is served from our own origin (copied there by scripts/copy-data.mjs). */
export const MAP_WORKER_DIR = "/map-engine";

/**
 * The own-origin URL of the MapLibre worker for an installed MapLibre version (`getVersion()`). The file name carries
 * the exact version, so a new MapLibre version is a new URL and the file can be cached as immutable. `.js`, so every
 * static host serves it with a JavaScript MIME type (a module worker needs one).
 */
export function mapWorkerPath(version: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`mapWorkerPath: not a release version: ${JSON.stringify(version)}`);
  return `${MAP_WORKER_DIR}/maplibre-gl-worker-${version}.js`;
}

/** The tile develop for a screen: none under reduced motion and on the Map_Exhibition (Req 14.3). */
export const developMs = (world: MapWorld, reducedMotion: boolean): number =>
  reducedMotion || world === "exhibition" ? 0 : DEVELOP_MS;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * The camera constraint of Explore_Mode (Req 7.6, 37.6, as amended 1 Dec 2026): the camera centre stays inside the
 * survey's bounds (`surveyBounds`: the City_Tile_Bounds for 1951, the Manhattan_Tile_Bounds for 1924) and the zoom
 * within [minZoom, MAP_ZOOM.max]; the view itself may reach past the bounds, where the `--ink` ground with grain shows.
 *
 * MapLibre's default `maxBounds` constraint instead keeps the whole visible area inside the bounds, which zooms the
 * desktop Home_Camera (12.06) in to about 13.4 and would break the Hero_Image alignment (Req 29.4) and zoom 11.
 */
export function clampCentre(
  lon: number,
  lat: number,
  zoom: number,
  bounds: LonLatBox = CITY_TILE_BOUNDS,
  minZoom: number = MAP_ZOOM.min,
): Camera {
  const [w, s, e, n] = bounds;
  return { lon: clamp(lon, w, e), lat: clamp(lat, s, n), zoom: clamp(zoom, Math.max(MAP_ZOOM.min, minZoom), MAP_ZOOM.max) };
}

const sameCamera = (a: Camera, b: Camera): boolean => a.lon === b.lon && a.lat === b.lat && a.zoom === b.zoom;

/**
 * The `then` map's first camera. On Map_Home, while the shared camera is still a committed Home_Camera, the camera that
 * matches the Hero_Image at this viewport (Req 29.4, 37.1); otherwise the shared camera (a record, the exhibition, or a
 * camera the visitor already moved to before a client navigation).
 */
export function initialThenCamera(world: MapWorld, shared: Camera, v: Viewport): Camera {
  const atHome = sameCamera(shared, HOME_CAMERA.desktop) || sameCamera(shared, HOME_CAMERA.mobile);
  if (world === "home" && atHome) return heroAlignedCamera(v);
  return clampCentre(shared.lon, shared.lat, shared.zoom);
}

export interface ThenMapInput {
  container: HTMLElement;
  style: StyleSpecification;
  camera: Camera;
}

/**
 * The `then` map's options (design section 1): north-up with no rotation or pitch by any input, no world copies, the
 * City_Tile_Bounds, zoom 8.5 to 19.5 (the island narrows the lower end to `surveyMinZoom`), no MapLibre attribution or logo (the Attribution_Line is ours), no label
 * fade (no flicker, Req 28.4) and the 6 px tap tolerance. Mouse drag, wheel, pinch, double-tap/double-click and the
 * keyboard stay on, so Explore_Mode works from the first frame (Req 7.8, 37.1). Inertia follows the device's
 * reduced-motion setting (`reduceMotion` left unset).
 */
export function thenMapOptions({ container, style, camera }: ThenMapInput): MapOptions {
  const [w, s, e, n] = CITY_TILE_BOUNDS;
  return {
    container,
    style,
    center: [camera.lon, camera.lat],
    zoom: camera.zoom,
    bearing: 0,
    pitch: 0,
    interactive: true,
    dragPan: true,
    scrollZoom: true,
    doubleClickZoom: true,
    touchZoomRotate: true,
    keyboard: true,
    dragRotate: false,
    touchPitch: false,
    pitchWithRotate: false,
    rollEnabled: false,
    boxZoom: false,
    minPitch: 0,
    maxPitch: 0,
    minZoom: MAP_ZOOM.min,
    maxZoom: MAP_ZOOM.max,
    maxBounds: [w, s, e, n],
    renderWorldCopies: false,
    attributionControl: false,
    maplibreLogo: false,
    fadeDuration: 0,
    clickTolerance: THEN_CLICK_TOLERANCE_PX,
    hash: false,
  };
}
