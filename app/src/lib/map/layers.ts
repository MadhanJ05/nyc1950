// The vector, circle and symbol sources and layers shared by the `then` and `today` styles (nyc-map Req 13.10, 40.5;
// design sections 1, 5.1 and 10).
//
// Pure: no I/O, no DOM. Only types come from maplibre-gl (`import type`, erased at build), so importing this module
// loads no MapLibre code. lib/map/style.ts puts the result of `sharedOverlay()` above the raster layer of both styles,
// so the two maps always carry identical vector and label layers and place every label at the same pixel.
//
// LAYER_ORDER is the whole bottom-to-top order of design section 5.1, including the layers later groups add; a layer
// is drawn once its spec exists here, so a later layer slots in by adding its spec. Task 5.5 adds the non-symbol layers
// of a Search or record and the Estimated_Pin icon layer (an icon only, so it needs no glyphs).
//
// Every paint value is a MAP_TOKENS value. No layer reads a Person_Record value or race: the only feature property any
// expression reads is the Pin's `estimated` flag (Req 13.12).

import type { MapOptions } from "maplibre-gl";
import { MAP_TOKENS } from "./tokens";

/** MapLibre's style object, as the installed maplibre-gl types it (MapOptions.style minus the style-URL form). */
export type StyleSpecification = Exclude<NonNullable<MapOptions["style"]>, string>;
export type LayerSpecification = StyleSpecification["layers"][number];
export type SourceSpecification = StyleSpecification["sources"][string];

export interface SharedOverlay {
  sources: Record<string, SourceSpecification>;
  layers: LayerSpecification[];
}

/** The overlay sources the island feeds from `MapController.overlay` (lib/map/overlay.ts). */
export const SEARCH_DISTRICTS_SOURCE = "search-districts";
export const SEARCH_VANISHED_SOURCE = "search-vanished";
export const PIN_SOURCE = "pin";
export const OVERLAY_SOURCES = [SEARCH_DISTRICTS_SOURCE, SEARCH_VANISHED_SOURCE, PIN_SOURCE] as const;

/** The 12-segment dashed ring image of the Estimated_Pin, registered by the island (`estimatedRingImage()`). */
export const ESTIMATED_RING_ICON = "po-estimated-ring";

/**
 * Design section 5.1, bottom to top. The District_Overlay line is two layers split at zoom 14: `line-dasharray` is a
 * cross-faded property in maplibre-gl 6.18.0 (zoom expressions are evaluated at integer zooms and blended between
 * them), so one stepped layer would already show a half-dashed line between 13 and 14 (Req 13.1).
 */
export const LAYER_ORDER = Object.freeze([
  "districts-explore",
  "search-district-fill",
  "search-district-line",
  "search-district-dash",
  "vanished-casing",
  "vanished-line",
  "search-vanished-casing",
  "search-vanished-line",
  "landmark-line-casing",
  "landmark-line",
  "pin-halo",
  "pin",
  "pin-estimated",
  "place-pin",
  "districts-explore-label",
  "streets",
  "avenues",
  "streets-sides",
  "vanished-label",
  "neighbourhoods",
  "landmarks",
  "search-district-label",
  "pin-blocker",
] as const);
export type LayerId = (typeof LAYER_ORDER)[number];

/** The District_Overlay below and from zoom 14 (Req 13.1 to 13.3). */
export const DISTRICT_DASH_ZOOM = 14;
export const DISTRICT_FILL_ZOOM = 16;
export const DISTRICT_LINE = { solidWidth: 1, solidOpacity: 0.7, dashWidth: 1.5, dashPx: [6, 4] } as const;
/** The Vanished_Segment: a 2 px dashed `--oxblood` line on a `--paper` casing 1 px wider on each side (Req 13.9). */
export const VANISHED_LINE = { width: 2, casingPx: 1, dashPx: [6, 4] } as const;
/** The Pin (Req 13.5): 12 px dot, 2 px ring, 28 px halo radius. */
export const PIN_STYLE = { dotRadius: 6, ringWidth: 2, haloRadius: 28 } as const;

/** `line-dasharray` is in line widths; this turns a pixel pattern into one. */
export const dashInWidths = (px: readonly number[], width: number): number[] => px.map((v) => v / width);

type Filter = NonNullable<Extract<LayerSpecification, { type: "circle" }>["filter"]>;
/** The only feature property any layer reads: the Pin's `estimated` flag. */
const estimatedIs = (v: boolean): Filter => ["==", ["get", "estimated"], v];
const ROUND = { "line-join": "round", "line-cap": "butt" } as const;

const emptyGeoJson = (): SourceSpecification => ({ type: "geojson", data: { type: "FeatureCollection", features: [] } });

function layerSpecs(): Partial<Record<LayerId, LayerSpecification>> {
  const T = MAP_TOKENS;
  const D = DISTRICT_LINE;
  const V = VANISHED_LINE;
  const P = PIN_STYLE;
  return {
    "search-district-fill": {
      id: "search-district-fill",
      type: "fill",
      source: SEARCH_DISTRICTS_SOURCE,
      minzoom: DISTRICT_FILL_ZOOM,
      paint: { "fill-color": T.lampSoft, "fill-antialias": false },
    },
    "search-district-line": {
      id: "search-district-line",
      type: "line",
      source: SEARCH_DISTRICTS_SOURCE,
      maxzoom: DISTRICT_DASH_ZOOM,
      layout: { ...ROUND },
      paint: { "line-color": T.lamp, "line-width": D.solidWidth, "line-opacity": D.solidOpacity },
    },
    "search-district-dash": {
      id: "search-district-dash",
      type: "line",
      source: SEARCH_DISTRICTS_SOURCE,
      minzoom: DISTRICT_DASH_ZOOM,
      layout: { ...ROUND },
      paint: { "line-color": T.lamp, "line-width": D.dashWidth, "line-dasharray": dashInWidths(D.dashPx, D.dashWidth) },
    },
    "search-vanished-casing": {
      id: "search-vanished-casing",
      type: "line",
      source: SEARCH_VANISHED_SOURCE,
      layout: { ...ROUND },
      paint: { "line-color": T.paper, "line-width": V.width + 2 * V.casingPx },
    },
    "search-vanished-line": {
      id: "search-vanished-line",
      type: "line",
      source: SEARCH_VANISHED_SOURCE,
      layout: { ...ROUND },
      paint: { "line-color": T.oxblood, "line-width": V.width, "line-dasharray": dashInWidths(V.dashPx, V.width) },
    },
    "pin-halo": {
      id: "pin-halo",
      type: "circle",
      source: PIN_SOURCE,
      filter: estimatedIs(false),
      paint: { "circle-radius": P.haloRadius, "circle-color": T.lampSoft, "circle-blur": 1 },
    },
    pin: {
      id: "pin",
      type: "circle",
      source: PIN_SOURCE,
      filter: estimatedIs(false),
      paint: {
        "circle-radius": P.dotRadius,
        "circle-color": T.paper,
        "circle-stroke-width": P.ringWidth,
        "circle-stroke-color": T.lamp,
      },
    },
    "pin-estimated": {
      id: "pin-estimated",
      type: "symbol",
      source: PIN_SOURCE,
      filter: estimatedIs(true),
      layout: { "icon-image": ESTIMATED_RING_ICON, "icon-allow-overlap": true, "icon-ignore-placement": true },
    },
  };
}

/** A fresh copy of the shared sources and layers, bottom to top (design section 5.1). */
export function sharedOverlay(): SharedOverlay {
  const specs = layerSpecs();
  const sources: Record<string, SourceSpecification> = {};
  for (const id of OVERLAY_SOURCES) sources[id] = emptyGeoJson();
  return { sources, layers: LAYER_ORDER.flatMap((id) => (specs[id] ? [specs[id]] : [])) };
}
