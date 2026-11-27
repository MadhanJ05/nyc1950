// Camera math of the Map_App (nyc-map Req 17.6, 11.4, 13.16; design sections 3, 4 and 6).
//
// Pure: no I/O, no DOM and no MapLibre import, so the Map_Engine, the Tile_Recorder and the Hero_Builder share it.
//
// Conventions (MapLibre's):
// - A Camera's `zoom` is a MapLibre zoom: the world is 512 × 2^zoom px wide (Web Mercator). The map is north-up with
//   no pitch and no rotation (A10).
// - A camera is placed with a `padding` (the Panel or the Bottom_Sheet, design section 4). The camera centre is drawn
//   at the centre of the padded, visible map area, as MapLibre's `padding` option does.
// - A raster source with 256 px tiles is drawn from XYZ level round(zoom + 1) (MapLibre's raster `roundZoom` and its
//   512 px tile size), so `tileLevelsFor()` returns the two levels on either side of a fractional zoom.

import { intersectsBounds, MANHATTAN_TILE_BOUNDS, PROXIED_ZOOM, tileExtent, type LonLatBox } from "../tiles/bounds";

export type { LonLatBox } from "../tiles/bounds";

/** Same shape as `Camera` in `lib/map/controller.ts` (design, Data Models). */
export interface Camera {
  lon: number;
  lat: number;
  zoom: number;
}

export type LonLat = readonly [number, number];

/** A viewport size in CSS px. The two Viewports are 390 × 844 and 1440 × 900. */
export interface Viewport {
  width: number;
  height: number;
}

export type ViewportClass = "mobile" | "desktop";

/** Insets in CSS px of the viewport that the Panel, the Bottom_Sheet or the floating search cover. */
export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type SheetState = "peek" | "half" | "full";

export interface TileXYZ {
  z: number;
  x: number;
  y: number;
}

export const VIEWPORTS: Readonly<Record<ViewportClass, Viewport>> = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
};

/** The Panel becomes a fixed left column at this width and wider (design section 4). */
export const DESKTOP_MIN_WIDTH = 900;
/** Width of the desktop Panel column. */
export const PANEL_WIDTH = 424;
/** Below 900 px: height of the `peek` sheet, and the top band of the floating Map_Search_Field (`full` = 100svh − 72). */
export const SHEET_PEEK_PX = 132;
export const SEARCH_BAND_PX = 72;
/** Margin kept inside the visible map area between framed content and its edge. */
export const FRAME_MARGIN_PX = 32;

/** The Landing_Camera zoom clamp (Req 17.6 glossary), and the lowest zoom for several districts (Req 13.16). */
// max 17 (as built 26 Nov 2026): the aerial is served to zoom 18, which MapLibre draws 1:1 at camera zoom 17; above it
// the photograph is upscaled and soft, so the Flight ends where the 1951 roofs are sharp.
export const LANDING_ZOOM = { min: 16, max: 17, severalMin: 14, severalMax: 16 } as const;

const WORLD_TILE = 512;
const RAD = Math.PI / 180;
const MAX_LAT = 85.0511287798066;

export function viewportClass(v: Viewport): ViewportClass {
  return v.width >= DESKTOP_MIN_WIDTH ? "desktop" : "mobile";
}

/** Height in px of the Bottom_Sheet in `state` (`peek` 132 px, `half` 50svh, `full` 100svh − 72 px). */
export function sheetHeight(v: Viewport, state: SheetState): number {
  if (state === "peek") return SHEET_PEEK_PX;
  if (state === "half") return v.height / 2;
  return v.height - SEARCH_BAND_PX;
}

/**
 * The covered insets: the 424 px Panel on the left at 900 px and wider; below 900 px the search band on top and the
 * Bottom_Sheet in `sheet` at the bottom. The Landing_Camera uses `half` (Req 17.6), Map_Home starts at `peek`.
 */
export function mapPadding(v: Viewport, sheet: SheetState = "half"): Padding {
  if (viewportClass(v) === "desktop") return { top: 0, right: 0, bottom: 0, left: PANEL_WIDTH };
  return { top: SEARCH_BAND_PX, right: 0, bottom: sheetHeight(v, sheet), left: 0 };
}

/** Web Mercator in world units 0..1 (x east, y south). */
export function toWorld([lon, lat]: LonLat): [number, number] {
  const phi = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * RAD;
  return [(lon + 180) / 360, (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2];
}

export function fromWorld([x, y]: readonly [number, number]): [number, number] {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD;
  return [x * 360 - 180, lat];
}

/** World size in px at a MapLibre zoom. */
export const worldPx = (zoom: number): number => WORLD_TILE * 2 ** zoom;

/** The screen position in CSS px of the visible-area centre, where the camera centre is drawn. */
export function centrePx(v: Viewport, p: Padding): [number, number] {
  return [p.left + (v.width - p.left - p.right) / 2, p.top + (v.height - p.top - p.bottom) / 2];
}

/** Screen position in CSS px of a ground point at `camera`. */
export function project(camera: Camera, v: Viewport, p: Padding, point: LonLat): [number, number] {
  const [cx, cy] = centrePx(v, p);
  const [wx, wy] = toWorld(point);
  const [ox, oy] = toWorld([camera.lon, camera.lat]);
  const s = worldPx(camera.zoom);
  return [cx + (wx - ox) * s, cy + (wy - oy) * s];
}

/** The lon/lat box of the whole viewport (not only the visible area) at `camera`. */
export function viewBounds(camera: Camera, v: Viewport, p: Padding = NO_PADDING): [number, number, number, number] {
  const [cx, cy] = centrePx(v, p);
  const [ox, oy] = toWorld([camera.lon, camera.lat]);
  const s = worldPx(camera.zoom);
  const [w, n] = fromWorld([ox - cx / s, oy - cy / s]);
  const [e, south] = fromWorld([ox + (v.width - cx) / s, oy + (v.height - cy) / s]);
  return [w, south, e, n];
}

export const NO_PADDING: Padding = { top: 0, right: 0, bottom: 0, left: 0 };

const floor2 = (z: number): number => Math.floor(z * 100 + 1e-9) / 100;

/**
 * The largest zoom at which every point lies inside the visible area (less FRAME_MARGIN_PX) with `centre` drawn at the
 * visible-area centre, and an optional box of `tag` px above the centre point. Infinity when nothing constrains it.
 */
function fitZoom(centre: LonLat, points: readonly LonLat[], v: Viewport, p: Padding, tag?: TagBox): number {
  const halfW = (v.width - p.left - p.right) / 2 - FRAME_MARGIN_PX;
  const halfH = (v.height - p.top - p.bottom) / 2 - FRAME_MARGIN_PX;
  if (!(halfW > 0 && halfH > 0)) throw new RangeError("camera: the visible map area is empty");
  const [ox, oy] = toWorld(centre);
  let maxScale = Infinity;
  for (const pt of points) {
    const [wx, wy] = toWorld(pt);
    const dx = Math.abs(wx - ox);
    const dy = Math.abs(wy - oy);
    if (dx > 0) maxScale = Math.min(maxScale, halfW / dx);
    if (dy > 0) maxScale = Math.min(maxScale, halfH / dy);
  }
  if (tag && (tag.width / 2 > halfW || tag.height + tag.gap > halfH)) return -Infinity;
  return maxScale === Infinity ? Infinity : Math.log2(maxScale / WORLD_TILE);
}

const corners = (b: LonLatBox): LonLat[] => [
  [b[0], b[1]],
  [b[0], b[3]],
  [b[2], b[1]],
  [b[2], b[3]],
];

export function unionBox(boxes: readonly LonLatBox[]): LonLatBox {
  if (boxes.length === 0) throw new RangeError("camera: no box");
  return [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
}

/** The Pin_Tag box in px: centred over the Pin, its bottom `gap` px above it. */
export interface TagBox {
  width: number;
  height: number;
  gap: number;
}

/**
 * A camera centred on `box` that fits it inside the visible area, zoom rounded down to 2 decimals. Used for the
 * Home_Camera and for framing districts with no position (Req 17.5, before its clamp).
 */
export function fitCamera(box: LonLatBox, v: Viewport, p: Padding): Camera {
  const [w, n] = toWorld([box[0], box[3]]);
  const [e, s] = toWorld([box[2], box[1]]);
  const [lon, lat] = fromWorld([(w + e) / 2, (n + s) / 2]);
  const z = fitZoom([lon, lat], corners(box), v, p);
  return { lon, lat, zoom: floor2(Math.min(z, PROXIED_ZOOM.max)) };
}

export interface LandingOptions {
  /** The Pin_Tag box; it must also fit inside the visible area. */
  pinTag?: TagBox;
  /** The lowest zoom: 16, or down to 14 when several districts are shown (Req 13.16, design section 5.1). */
  minZoom?: number;
  /**
   * Several districts (design section 5.1, Req 55.3): their District_Labels, each at its interior point with its width
   * in px. The camera then takes the largest zoom from 16 down to 14, in quarter steps, at which every label box (the
   * `top` anchor of the label layer) lies inside the visible area and no two overlap; when none does, the outline fit.
   */
  labels?: readonly { at: LonLat; width: number }[];
}

/** The District_Label of the search overlay: 11 px Plex Mono, 0.12 em tracking, `top` anchor 0.8 em below its point. */
export const DISTRICT_LABEL_BOX = { size: 11, tracking: 0.12, offsetEm: 0.8, lineHeight: 1.2 } as const;
/** Plex Mono is monospaced: every glyph advances 600 of 1000 units, so a label's width is its length times one advance. */
const MONO_ADVANCE_EM = 0.6;

/** The width in px of a District_Label's text (uppercase, as drawn). */
export const districtLabelWidth = (text: string): number =>
  [...text].length * DISTRICT_LABEL_BOX.size * (MONO_ADVANCE_EM + DISTRICT_LABEL_BOX.tracking);

/** The largest zoom, `from` itself or a quarter step below it down to 14, at which the label boxes fit apart, or null. */
export function labelFitZoom(camera: Camera, labels: readonly { at: LonLat; width: number }[], v: Viewport, p: Padding, from: number): number | null {
  const L = DISTRICT_LABEL_BOX;
  const h = L.size * L.lineHeight;
  const zooms = [from];
  for (let z = Math.ceil(from * 4) / 4 - 0.25; z >= LANDING_ZOOM.severalMin - 1e-9; z -= 0.25) if (z < from - 1e-9) zooms.push(z);
  for (const z of zooms) {
    const c = { ...camera, zoom: z };
    const boxes = labels.map(({ at, width }) => {
      const [x, y] = project(c, v, p, at);
      const top = y + L.offsetEm * L.size;
      return [x - width / 2, top, x + width / 2, top + h] as const;
    });
    const inside = boxes.every(([x0, y0, x1, y1]) => x0 >= p.left && x1 <= v.width - p.right && y0 >= p.top && y1 <= v.height - p.bottom);
    const apart = boxes.every((a, i) => boxes.every((b, j) => j <= i || a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]));
    if (inside && apart) return z;
  }
  return null;
}

/**
 * The Landing_Camera (Req 17.6, glossary): centred on the Pin in the visible map area (right of the 424 px Panel at
 * 900 px and wider, above the `half` sheet and below the search band under 900 px) at the largest zoom, rounded down
 * to 2 decimals, at which every corner of `bboxes` and the Pin_Tag fit inside it, clamped to [minZoom, 18].
 * North-up with no pitch. With no Pin (Req 17.5) the camera centres on the union of the boxes.
 * Several-district label fitting (Req 13.16) is the caller's: it passes `minZoom` 14.
 */
export function landingCamera(
  bboxes: LonLatBox | readonly LonLatBox[],
  pin: LonLat | null,
  v: Viewport,
  padding: Padding = mapPadding(v, "half"),
  opts: LandingOptions = {},
): Camera {
  const list: readonly LonLatBox[] = isBox(bboxes) ? [bboxes] : bboxes;
  const minZoom = opts.minZoom ?? LANDING_ZOOM.min;
  if (!(minZoom >= LANDING_ZOOM.severalMin && minZoom <= LANDING_ZOOM.max)) throw new RangeError("camera: minZoom");
  let centre: LonLat;
  if (pin) centre = pin;
  else if (list.length > 0) {
    const c = fitCamera(unionBox(list), v, padding);
    centre = [c.lon, c.lat];
  } else throw new RangeError("camera: landingCamera needs a pin or a box");
  const pts = list.flatMap(corners);
  if (pin) pts.push(pin);
  const z = fitZoom(centre, pts, v, padding, opts.pinTag);
  const several = list.length > 1;
  const max = several ? LANDING_ZOOM.severalMax : LANDING_ZOOM.max;
  const fit = Math.max(minZoom, Math.min(max, floor2(z)));
  if (several && opts.labels && opts.labels.length > 1) {
    const camera = { lon: centre[0], lat: centre[1], zoom: fit };
    const labelled = labelFitZoom(camera, opts.labels, v, padding, Math.min(max, floor2(z)));
    if (labelled !== null) return { ...camera, zoom: Math.max(minZoom, labelled) };
  }
  return { lon: centre[0], lat: centre[1], zoom: fit };
}

function isBox(b: LonLatBox | readonly LonLatBox[]): b is LonLatBox {
  return typeof b[0] === "number";
}

/** The XYZ levels MapLibre draws a 256 px raster from at `zoom`: either side of zoom + 1, in the Proxied_Zoom_Range. */
export function tileLevelsFor(zoom: number): number[] {
  const t = zoom + 1;
  const clamp = (z: number): number => Math.max(PROXIED_ZOOM.min, Math.min(PROXIED_ZOOM.max, z));
  return [...new Set([clamp(Math.floor(t)), clamp(Math.ceil(t))])];
}

/**
 * Every XYZ tile of the given levels that covers the viewport at `camera` (half-open: a tile that only touches the
 * view's edge is out) and has a positive-area overlap with the Manhattan_Tile_Bounds (the Tile_Proxy serves no other).
 * Sorted by z, x, y; no duplicates. Throws on a level that is not an integer in the Proxied_Zoom_Range.
 */
export function tilesForCamera(
  camera: Camera,
  v: Viewport,
  zooms: readonly number[],
  padding: Padding = NO_PADDING,
  bounds: LonLatBox = MANHATTAN_TILE_BOUNDS,
): TileXYZ[] {
  const [cx, cy] = centrePx(v, padding);
  const [ox, oy] = toWorld([camera.lon, camera.lat]);
  const s = worldPx(camera.zoom);
  const x0 = ox - cx / s;
  const y0 = oy - cy / s;
  const x1 = ox + (v.width - cx) / s;
  const y1 = oy + (v.height - cy) / s;
  const out: TileXYZ[] = [];
  for (const z of [...new Set(zooms)].sort((a, b) => a - b)) {
    if (!Number.isInteger(z) || z < PROXIED_ZOOM.min || z > PROXIED_ZOOM.max) {
      throw new RangeError(`camera: tile level ${z} is outside the Proxied_Zoom_Range`);
    }
    const n = 2 ** z;
    const lo = (t: number): number => Math.max(0, Math.floor(t * n));
    const hi = (t: number): number => Math.min(n - 1, Math.ceil(t * n) - 1);
    for (let x = lo(x0); x <= hi(x1); x++) {
      for (let y = lo(y0); y <= hi(y1); y++) {
        if (intersectsBounds(tileExtent(z, x, y), bounds)) out.push({ z, x, y });
      }
    }
  }
  return out;
}

// --- Committed frames and cameras --------------------------------------------------------------------------------

/**
 * Manhattan south of 110th Street, [west, south, east, north]. West and south: the bbox of the committed Manhattan
 * outlines (Battery Park City, the Battery). East: the East River shore near E 110th St (-73.937; outline vertices
 * east of it south of 40.80 are the river edge north of 110th). North: W 110th St (Cathedral Pkwy) at Riverside Dr,
 * where 110th St reaches furthest north, about 40.806.
 */
export const HOME_FRAME: LonLatBox = [-74.0163, 40.7024, -73.937, 40.806];

/**
 * The two Demo_Areas (Req 11.4 glossary), each a lon/lat box that must be in view at the Home_Camera.
 * - `eastVillage`: 74 E 7th St (Census geocoder, `app/data/geocode_cache.json`: 40.727296, -73.986638) grown 250 m
 *   each way, which also holds 331 E 6th St (one block south, between First and Second Avenues).
 * - `sanJuanHill`: the bbox of the San Juan Hill Showcase_ED outlines with a geometry in the committed
 *   `manhattan.geojson` (10 of the 20; 31-323 to 31-345), [-73.990596, 40.768906, -73.982195, 40.774808], grown by the
 *   Frame_Box rule of `lib/ui/mapGeometry.ts` (`frameBox()` below).
 */
export const DEMO_AREAS: Readonly<Record<"eastVillage" | "sanJuanHill", LonLatBox>> = {
  eastVillage: [-73.989601, 40.72505, -73.983675, 40.729542],
  sanJuanHill: [-73.993116, 40.767135, -73.979675, 40.776579],
};

/** The Home_Camera padding: the Panel at 900 px and wider, the search band and the `peek` sheet below. */
export const homePadding = (v: Viewport): Padding => mapPadding(v, "peek");

/**
 * Below 900 px, the height the Attribution_Line takes above the `peek` sheet: its 10 px gap and its two-line chip
 * (`components/map/AttributionLine.module.css`). The Home_Camera frame clears it, so the chip never covers the Battery.
 */
export const ATTRIBUTION_CLEAR_PX = 52;

/** The same camera expressed for another padding: the ground point drawn at the centre of `to` becomes the centre. */
export function repadCamera(cam: Camera, v: Viewport, from: Padding, to: Padding): Camera {
  const [fx, fy] = centrePx(v, from);
  const [tx, ty] = centrePx(v, to);
  const [ox, oy] = toWorld([cam.lon, cam.lat]);
  const s = worldPx(cam.zoom);
  const [lon, lat] = fromWorld([ox + (tx - fx) / s, oy + (ty - fy) / s]);
  return { lon, lat, zoom: cam.zoom };
}

/**
 * Screen x in CSS px of the west edge of the westernmost served tile and of the east edge of the easternmost one
 * (tiles overlapping the Manhattan_Tile_Bounds) at the level drawn at `cam.zoom`, round(zoom + 1) (the level the
 * first frame and the Hero_Image show). Outside these edges the view shows the `--ink` ground.
 */
export function servedEdgesPx(cam: Camera, v: Viewport, p: Padding, bounds: LonLatBox = MANHATTAN_TILE_BOUNDS): [number, number] {
  const [cx] = centrePx(v, p);
  const [ox] = toWorld([cam.lon, cam.lat]);
  const s = worldPx(cam.zoom);
  const [bw] = toWorld([bounds[0], bounds[3]]);
  const [be] = toWorld([bounds[2], bounds[3]]);
  const n = 2 ** Math.max(PROXIED_ZOOM.min, Math.min(PROXIED_ZOOM.max, Math.round(cam.zoom + 1)));
  const west = Math.floor(bw * n) / n;
  const east = Math.ceil(be * n) / n;
  return [cx + (west - ox) * s, cx + (east - ox) * s];
}

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * The Home_Camera rule for a Viewport class (Req 17.6 glossary "Home_Camera", 11.4, 29.4):
 * 1. `fitCamera(HOME_FRAME)` in the visible area of `homePadding()`, below 900 px less ATTRIBUTION_CLEAR_PX at the
 *    bottom, then expressed for `homePadding()` (the padding the live map and the Hero_Image place it with);
 * 2. then moved east by whole px until the west edge of the served tiles lies under the Panel (at or left of its right
 *    edge), so no `--ink` column shows between the Panel and the aerial, as far as HOME_FRAME stays inside the visible
 *    area (less FRAME_MARGIN_PX) and no `--ink` column opens at the right edge. Below 900 px the served tiles already
 *    reach past both edges, so the move is 0.
 * Centre rounded to 6 decimals.
 */
export function homeCamera(c: ViewportClass): Camera {
  const v = VIEWPORTS[c];
  const p = homePadding(v);
  const fitPad = c === "mobile" ? { ...p, bottom: p.bottom + ATTRIBUTION_CLEAR_PX } : p;
  const cam = repadCamera(fitCamera(HOME_FRAME, v, fitPad), v, fitPad, p);
  const [westPx, eastPx] = servedEdgesPx(cam, v, p);
  const frameWestPx = project(cam, v, p, [HOME_FRAME[0], HOME_FRAME[3]])[0];
  const room = Math.floor(Math.min(eastPx - v.width, frameWestPx - (p.left + FRAME_MARGIN_PX)));
  const dx = Math.max(0, Math.min(Math.ceil(westPx - p.left), room));
  const [ox, oy] = toWorld([cam.lon, cam.lat]);
  const [lon, lat] = fromWorld([ox + dx / worldPx(cam.zoom), oy]);
  return { lon: round6(lon), lat: round6(lat), zoom: cam.zoom };
}

/**
 * The Home_Camera per Viewport class: `homeCamera(c)`, committed as constants so the Hero_Image, the live map and the
 * Fixture_Tile_Set plan agree (Req 29.4, 11.4). A change here needs every planned tile in the Fixture_Tile_Set
 * (tests/tiles/fixtureSet.test.ts) and a `hero:build`.
 */
export const HOME_CAMERA: Readonly<Record<ViewportClass, Camera>> = {
  mobile: { lon: -73.97665, lat: 40.74906, zoom: 11.39 },
  desktop: { lon: -73.964135, lat: 40.75422, zoom: 12.06 },
};

/**
 * The two ground points the hero alignment is checked at (nyc-map task 17.1; Req 29.4, Property 17): the Empire State
 * Building and the Chrysler Building, both in the Home_Camera's first frame at both Viewport classes.
 */
export const HERO_REFERENCE_POINTS: readonly LonLat[] = [
  [-73.98566, 40.74844],
  [-73.97545, 40.75163],
];

const M_PER_DEG = 111000;
const FRAME = { minM: 500, scale: 1.6, marginM: 150, minAspect: 0.6, maxAspect: 1.2 } as const;

/**
 * The Frame_Box (experience glossary) of a box as lon/lat: grown about its centre to at least 500 m across, or 1.6
 * times its size, never less than 150 m beyond it on a side, then widened on its short side to keep height/width in
 * 0.6..1.2. The same rule as `makeFrame()` in `lib/ui/mapGeometry.ts`.
 */
export function frameBox(b: LonLatBox): LonLatBox {
  const cLon = (b[0] + b[2]) / 2;
  const cLat = (b[1] + b[3]) / 2;
  const k = Math.cos(cLat * RAD);
  const minDeg = FRAME.minM / M_PER_DEG;
  const pad = (2 * FRAME.marginM) / M_PER_DEG;
  let wDeg = Math.max(FRAME.scale * (b[2] - b[0]) * k, (b[2] - b[0]) * k + pad, minDeg);
  let hDeg = Math.max(FRAME.scale * (b[3] - b[1]), b[3] - b[1] + pad, minDeg);
  if (hDeg / wDeg < FRAME.minAspect) hDeg = FRAME.minAspect * wDeg;
  else if (hDeg / wDeg > FRAME.maxAspect) wDeg = hDeg / FRAME.maxAspect;
  const halfLon = wDeg / k / 2;
  return [cLon - halfLon, cLat - hDeg / 2, cLon + halfLon, cLat + hDeg / 2];
}

// ---------------------------------------------------------------- District_Label placement (design 5.1, Req 13.2, 13.3)

/** Signed distance (world units) from a point to a ring: positive inside, negative outside. */
function ringDistance(x: number, y: number, ring: readonly (readonly [number, number])[]): number {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const dx = bx - ax;
    const dy = by - ay;
    const L = dx * dx + dy * dy;
    const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L));
    best = Math.min(best, Math.hypot(ax + t * dx - x, ay + t * dy - y));
  }
  return inside ? best : -best;
}

/**
 * The interior point of a polygon's outer ring farthest from its edges (pole of inaccessibility, to 1/200 of the ring's
 * size), found in world (Web Mercator) units by the cell-refinement method of `polylabel`. Pure and deterministic: ties
 * keep the first cell in row-major order. Falls back to the first vertex for a degenerate ring.
 */
export function labelPoint(ring: readonly LonLat[]): LonLat {
  const pts = ring.map((p) => toWorld(p));
  if (pts.length < 3) return ring[0];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const size = Math.max(x1 - x0, y1 - y0);
  if (!(size > 0)) return ring[0];
  const precision = size / 200;
  type Cell = { x: number; y: number; h: number; d: number; max: number };
  const cell = (x: number, y: number, h: number): Cell => {
    const d = ringDistance(x, y, pts);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };
  const h0 = Math.min(x1 - x0, y1 - y0) / 2 || size / 2;
  const queue: Cell[] = [];
  for (let x = x0; x < x1; x += 2 * h0) for (let y = y0; y < y1; y += 2 * h0) queue.push(cell(x + h0, y + h0, h0));
  let best = cell((x0 + x1) / 2, (y0 + y1) / 2, 0);
  for (let guard = 0; queue.length > 0 && guard < 20000; guard++) {
    let k = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].max > queue[k].max) k = i;
    const c = queue.splice(k, 1)[0];
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) continue;
    const h = c.h / 2;
    queue.push(cell(c.x - h, c.y - h, h), cell(c.x + h, c.y - h, h), cell(c.x - h, c.y + h, h), cell(c.x + h, c.y + h, h));
  }
  const [lon, lat] = fromWorld([best.x, best.y]);
  return [lon, lat];
}

/** Clip the segment a-b (world units) to a box by Liang-Barsky; null when it lies outside. */
function clipSegment(
  a: readonly [number, number],
  b: readonly [number, number],
  [bx0, by0, bx1, by1]: readonly [number, number, number, number],
): [[number, number], [number, number]] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const checks: [number, number][] = [
    [-dx, a[0] - bx0],
    [dx, bx1 - a[0]],
    [-dy, a[1] - by0],
    [dy, by1 - a[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return null;
    }
  }
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

/**
 * The longest edge of a ring inside the visible box (`[west, south, east, north]`), clipped to it, as two [lon, lat]
 * points, or null when no edge is in view. Length is measured in world units, so it is on-screen length at any zoom.
 * Ties keep the first edge.
 */
export function longestEdgeInView(ring: readonly LonLat[], view: LonLatBox): [LonLat, LonLat] | null {
  const [w, s, e, n] = view;
  const [vx0, vy1] = toWorld([w, s]);
  const [vx1, vy0] = toWorld([e, n]);
  let best: [[number, number], [number, number]] | null = null;
  let bestLen = 0;
  for (let i = 1; i < ring.length; i++) {
    const c = clipSegment(toWorld(ring[i - 1]), toWorld(ring[i]), [vx0, vy0, vx1, vy1]);
    if (!c) continue;
    const len = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]);
    if (len > bestLen) {
      bestLen = len;
      best = c;
    }
  }
  if (!best) return null;
  const a = fromWorld(best[0]);
  const b = fromWorld(best[1]);
  return [
    [a[0], a[1]],
    [b[0], b[1]],
  ];
}

/**
 * The Compare_Action of a Landmark_Card (nyc-map task 13.6; Req 21.11, 50.4): the Landmark centred in the visible map
 * area at `max(current zoom, min_zoom + 1)`, the Divider at its screen x as a percentage of the visible width (clamped
 * to 10 to 90; centred, that is 50), and `today` turned into `1951` so the two years stand side by side. Pure.
 */
export function compareView(
  target: LonLat,
  zoom: number,
  minZoom: number,
  yearView: "1924" | "1951" | "today",
  v: Viewport,
  p: Padding,
): { camera: Camera; divider: number; yearView: "1924" | "1951" } {
  const camera = { lon: target[0], lat: target[1], zoom: Math.min(19.5, Math.max(zoom, minZoom + 1)) };
  const [x] = project(camera, v, p, target);
  const width = Math.max(1, v.width - p.left - p.right);
  const divider = Math.min(90, Math.max(10, ((x - p.left) / width) * 100));
  return { camera, divider, yearView: yearView === "today" ? "1951" : yearView };
}
