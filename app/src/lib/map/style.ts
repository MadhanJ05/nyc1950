// The Map_Engine style, built in code with no style URL (nyc-map Req 7.2, 7.3, 7.6, 9.8, 42.2; design sections 1
// and 10).
//
// One map, the `then` map (Then_Layer `1951` or `1924`; the `today` map went with the Compare_Slider on 30 Nov 2026,
// nyc-map task 22). The style is: version 8, no `sprite`,
// an `--ink` background, one raster source behind the `po-tile` protocol (own-origin Tile_Proxy path with `v`,
// tileSize 256, zoom 10 to 18, bounds = City_Tile_Bounds since 1 Dec 2026), one raster layer, and above it the shared
// sources and layers of lib/map/layers.ts, with the City_Coverage source (the committed `coverage` Map_Data file, loaded
// with the style so the soft city edge is in the first frame; nyc-map task 25). It sets `glyphs` (absolute, from `location.origin`, because MapLibre's worker resolves
// glyph URLs outside the page) only once lib/map/dataManifest.json names glyph stacks (task 6.3); before that it has no
// `glyphs`, so no glyph request can be made.
//
// Pure apart from reading `globalThis.location` when no origin is passed. No MapLibre code is loaded (types only).

import { CITY_TILE_BOUNDS, PROXIED_ZOOM } from "../tiles/bounds";
import type { AerialLayer } from "../tiles/validate";
import manifest from "./dataManifest.json";
import {
  COVERAGE_SOURCE,
  coverageFilter,
  MANIFEST_STACKS,
  sharedOverlay,
  type LayerSpecification,
  type SourceSpecification,
  type StyleSpecification,
} from "./layers";
import { tileTemplate } from "./tileUrl";
import { MAP_TOKENS, MAP_VIEW_PALETTE } from "./tokens";

export type { StyleSpecification } from "./layers";

/** The Then_Layer years: the only aerials the map draws (the Tile_Proxy also serves `today`, which no screen requests). */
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

/**
 * The committed City_Coverage file (dataManifest.json `coverage`), absolute on our origin when one is known (MapLibre's
 * worker resolves the URL outside the page); null when the manifest names none (then the source is an empty inline
 * FeatureCollection, so the coverage layers draw nothing).
 */
export function coverageUrl(origin: string | undefined, m: unknown = manifest): string | null {
  const file = (m as { coverage?: unknown }).coverage;
  if (typeof file !== "string" || !/^coverage\.[0-9a-f]{8}\.json$/.test(file)) return null;
  const path = `/map-data/${file}`;
  return origin && ORIGIN.test(origin) ? `${origin}${path}` : path;
}

export interface StyleOptions {
  /** The Then_Layer. Default `1951`. */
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

/** The complete style of the map. */
export function buildStyle(opts: StyleOptions): StyleSpecification {
  const layer: ThenYear = opts.year ?? "1951";
  const stacks = opts.glyphStacks ?? MANIFEST_GLYPH_STACKS;
  // No glyph stacks, no text layers: a style without `glyphs` must hold no `text-field`.
  const overlay = sharedOverlay(stacks.length > 0 ? MANIFEST_STACKS : {});
  // The 1951 survey covers the whole city (nyc-map task 25); the City_Coverage draws each year's own survey.
  const [w, s, e, n] = CITY_TILE_BOUNDS;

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

  for (const l of overlay.layers) {
    if (l.id === "coverage-outside") (l as { filter?: unknown }).filter = coverageFilter("outside", layer);
    if (l.id === "coverage-edge") (l as { filter?: unknown }).filter = coverageFilter("edge", layer);
  }
  const knownOrigin = opts.origin ?? (globalThis as { location?: { origin?: string } }).location?.origin;
  const coverage: SourceSpecification = {
    type: "geojson",
    data: coverageUrl(knownOrigin) ?? { type: "FeatureCollection", features: [] },
    maxzoom: 14,
    buffer: 64,
    tolerance: 0.375,
  };

  const style: StyleSpecification = {
    version: 8,
    sources: { [RASTER_SOURCE_ID]: raster, [COVERAGE_SOURCE]: coverage, ...overlay.sources },
    layers: [...base, ...overlay.layers],
  };
  if (stacks.length > 0) {
    const origin = knownOrigin;
    if (!origin) throw new Error("buildStyle: glyph stacks exist but no origin is known");
    style.glyphs = glyphsUrl(origin);
  }
  return style;
}
