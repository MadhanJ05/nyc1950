// The two Map_Engine styles, built in code with no style URL (nyc-map Req 7.2, 7.3, 7.6, 9.8, 42.2; design sections 1
// and 10).
//
// `then` (Then_Layer `1951` or `1924`) and `today` differ only in their raster source. Each is: version 8, no `sprite`,
// an `--ink` background, one raster source behind the `po-tile` protocol (own-origin Tile_Proxy path with `v`,
// tileSize 256, zoom 11 to 18, bounds = Manhattan_Tile_Bounds), one raster layer, and above it the shared sources and
// layers of lib/map/layers.ts. Both set `glyphs` (absolute, from `location.origin`, because MapLibre's worker resolves
// glyph URLs outside the page) only once lib/map/dataManifest.json names glyph stacks (task 6.3); before that neither has
// `glyphs`, so no glyph request can be made.
//
// Pure apart from reading `globalThis.location` when no origin is passed. No MapLibre code is loaded (types only).

import { MANHATTAN_TILE_BOUNDS, PROXIED_ZOOM } from "../tiles/bounds";
import type { AerialLayer } from "../tiles/validate";
import manifest from "./dataManifest.json";
import { MANIFEST_STACKS, sharedOverlay, type LayerSpecification, type SourceSpecification, type StyleSpecification } from "./layers";
import { tileTemplate } from "./tileUrl";
import { MAP_TOKENS, MAP_VIEW_PALETTE } from "./tokens";

export type { StyleSpecification } from "./layers";

/** The two map instances of design section 10. */
export type MapInstance = "then" | "today";
/** The Then_Layer years. */
export type ThenYear = Exclude<AerialLayer, "today">;

export const BACKGROUND_LAYER_ID = "background";
export const RASTER_SOURCE_ID = "aerial";
export const RASTER_LAYER_ID = "aerial";
export const TILE_SIZE_PX = 256;
export const GLYPHS_PATH = "/map-glyphs/{fontstack}/{range}.pbf";

/**
 * The glyph stack names in a dataManifest.json value (design, Data Models: `glyphs: { mono, text }`), sorted.
 * Tolerant: an empty manifest, a missing `glyphs` key or a non-string entry gives no stack.
 */
export function glyphStacksOf(m: unknown): string[] {
  if (!m || typeof m !== "object") return [];
  const g = (m as { glyphs?: unknown }).glyphs;
  if (!g || typeof g !== "object") return [];
  return Object.values(g as Record<string, unknown>)
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .sort();
}

/** The glyph stacks the committed manifest names (written by scripts/build-glyphs.ts, task 6.3). */
export const MANIFEST_GLYPH_STACKS: readonly string[] = Object.freeze(glyphStacksOf(manifest as unknown));

const ORIGIN = /^https?:\/\/[^/?#\s]+$/;

/** The absolute `glyphs` URL on our own origin. Throws for anything but a bare `http(s)://host[:port]` origin. */
export function glyphsUrl(origin: string): string {
  if (!ORIGIN.test(origin)) throw new Error(`glyphsUrl: not an origin: ${JSON.stringify(origin)}`);
  return `${origin}${GLYPHS_PATH}`;
}

export interface StyleOptions {
  instance: MapInstance;
  /** The Then_Layer of the `then` map; ignored for `today`. Default `1951`. */
  year?: ThenYear;
  /** The current Tone_Version (`toneVersion()` on the server, passed to the client). */
  toneVersion: string;
  /** Our own origin. Default `globalThis.location.origin`; only needed when there are glyph stacks. */
  origin?: string;
  /** Default: the stacks named in dataManifest.json. */
  glyphStacks?: readonly string[];
  /** The raster layer's `raster-fade-duration` in ms (the tile develop, Req 14.3). Default: MapLibre's own. */
  rasterFadeMs?: number;
  /** The Base (Req 60). Map hides the raster layer and shows the Drawn_Map from the first frame. Default Photo. */
  base?: "photo" | "map";
}

/** The Aerial_Layer an instance draws. */
export const rasterLayerOf = (instance: MapInstance, year: ThenYear = "1951"): AerialLayer =>
  instance === "today" ? "today" : year;

/** One complete style for one map instance. */
export function buildStyle(opts: StyleOptions): StyleSpecification {
  const layer = rasterLayerOf(opts.instance, opts.year);
  const stacks = opts.glyphStacks ?? MANIFEST_GLYPH_STACKS;
  // No glyph stacks, no text layers: a style without `glyphs` must hold no `text-field`.
  const overlay = sharedOverlay(stacks.length > 0 ? MANIFEST_STACKS : {});
  const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;

  const raster: SourceSpecification = {
    type: "raster",
    tiles: [tileTemplate(layer, opts.toneVersion)],
    tileSize: TILE_SIZE_PX,
    minzoom: PROXIED_ZOOM.min,
    maxzoom: PROXIED_ZOOM.max,
    bounds: [w, s, e, n],
  };
  const drawn = opts.base === "map";
  const rasterLayout = drawn ? { layout: { visibility: "none" as const } } : {};
  const base: LayerSpecification[] = [
    { id: BACKGROUND_LAYER_ID, type: "background", paint: { "background-color": drawn ? MAP_VIEW_PALETTE.otherLand : MAP_TOKENS.ink } },
    opts.rasterFadeMs === undefined
      ? { id: RASTER_LAYER_ID, type: "raster", source: RASTER_SOURCE_ID, ...rasterLayout }
      : { id: RASTER_LAYER_ID, type: "raster", source: RASTER_SOURCE_ID, ...rasterLayout, paint: { "raster-fade-duration": opts.rasterFadeMs } },
  ];
  if (drawn) {
    for (const l of overlay.layers) {
      if (l.id.startsWith("map-")) (l as { layout?: Record<string, unknown> }).layout = { ...(l as { layout?: object }).layout, visibility: "visible" };
    }
  }

  const style: StyleSpecification = {
    version: 8,
    sources: { [RASTER_SOURCE_ID]: raster, ...overlay.sources },
    layers: [...base, ...overlay.layers],
  };
  if (stacks.length > 0) {
    const origin = opts.origin ?? (globalThis as { location?: { origin?: string } }).location?.origin;
    if (!origin) throw new Error("buildStyle: glyph stacks exist but no origin is known");
    style.glyphs = glyphsUrl(origin);
  }
  return style;
}

/** The `then` and `today` styles for one camera: identical apart from the raster source's layer. */
export function buildStyles(opts: Omit<StyleOptions, "instance">): Record<MapInstance, StyleSpecification> {
  return { then: buildStyle({ ...opts, instance: "then" }), today: buildStyle({ ...opts, instance: "today" }) };
}
