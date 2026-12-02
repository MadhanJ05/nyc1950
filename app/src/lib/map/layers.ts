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
import manifest from "./dataManifest.json";
import { MAP_DATA_SOURCE } from "./dataGate";
import { MAP_TOKENS, MAP_VIEW_PALETTE } from "./tokens";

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
/** Point (zoom 14 to 16) and one-segment line (16+) features carrying each Search District_Label (design 5.1). */
export const SEARCH_LABELS_SOURCE = "search-district-labels";
/** The Place_Pin of an open Place_Card (task 9.5): one Point with `lot` true (a Lot_Point) or false (the tap position). */
export const PLACE_SOURCE = "place";
export const OVERLAY_SOURCES = [SEARCH_DISTRICTS_SOURCE, SEARCH_VANISHED_SOURCE, PIN_SOURCE, SEARCH_LABELS_SOURCE, PLACE_SOURCE] as const;

/** The Map_Data sources (task 6.13): empty until the data gate sets each to its committed file's URL. */
export const MAP_DATA_SOURCES = [
  MAP_DATA_SOURCE.basemap,
  MAP_DATA_SOURCE.landmarks,
  MAP_DATA_SOURCE.districts,
  MAP_DATA_SOURCE.avenues,
  MAP_DATA_SOURCE.streets,
  MAP_DATA_SOURCE.vanished,
  MAP_DATA_SOURCE.names,
  MAP_DATA_SOURCE.places,
  MAP_DATA_SOURCE.numbers,
] as const;
/** GeoJSON options of every Map_Data source (task 6.13). */
export const MAP_DATA_SOURCE_OPTIONS = Object.freeze({ maxzoom: 16, buffer: 64, tolerance: 0.375 });

/** The City_Coverage source (nyc-map task 25): the committed `coverage` Map_Data file, loaded with the style. */
export const COVERAGE_SOURCE = "coverage";
export const COVERAGE_LAYERS = ["coverage-outside", "coverage-edge"] as const;
/**
 * The soft edge of the City_Coverage: the `--ink` fades out over this many px inside the survey's edge, `fadePx` from
 * zoom 14 and `fadeMinPx` at zoom 9 and below, linear between.
 */
export const COVERAGE_EDGE = Object.freeze({ fadePx: 10, fadeMinPx: 3 });
/** The features of one City_Coverage layer for a year (`k` "outside" or "edge", `y` "1951" or "1924"). */
export function coverageFilter(k: "outside" | "edge", year: "1951" | "1924"): ["all", ["==", ["get", "k"], string], ["==", ["get", "y"], string]] {
  return ["all", ["==", ["get", "k"], k], ["==", ["get", "y"], year]];
}

/** The invisible icon the size of the Pin and its measured Pin_Tag (design 5.1, layer 15), set by `updateImage`. */
export const PIN_BLOCKER_ICON = "po-pin-blocker";

/** The glyph stacks of the committed manifest (design 5.3): `mono` for street and district labels, `text` for places. */
export interface GlyphStacks {
  mono?: string;
  text?: string;
}
export const MANIFEST_STACKS: Readonly<GlyphStacks> = Object.freeze({
  ...((manifest as { glyphs?: GlyphStacks }).glyphs ?? {}),
});

/** The 12-segment dashed ring image of the Estimated_Pin, registered by the island (`estimatedRingImage()`). */
export const ESTIMATED_RING_ICON = "po-estimated-ring";

/**
 * Design section 5.1, bottom to top. The District_Overlay line is two layers split at zoom 14: `line-dasharray` is a
 * cross-faded property in maplibre-gl 6.18.0 (zoom expressions are evaluated at integer zooms and blended between
 * them), so one stepped layer would already show a half-dashed line between 13 and 14 (Req 13.1).
 */
export const LAYER_ORDER = Object.freeze([
  "map-land",
  "map-pier",
  "map-water",
  "map-park",
  "map-park-edge",
  "map-avenue-casing",
  "map-street-casing",
  "map-street",
  "map-avenue",
  "map-rail",
  "map-el",
  "coverage-outside",
  "coverage-edge",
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
  "house-numbers",
  "streets",
  "avenues",
  "streets-sides",
  "vanished-label",
  "place-dots",
  "place-labels",
  "names-nb",
  "neighbourhoods",
  "landmark-dots",
  "landmarks",
  "names-places",
  "names-water",
  "names-borough",
  "search-district-label",
  "search-district-label-edge",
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

/** Zooms of the explore layers (design 5.1). */
export const LABEL_ZOOM = Object.freeze({
  districts: 14,
  districtLabels: 17,
  avenues: 13,
  streets: 15,
  vanished: 14,
  searchLabels: 14,
  searchLabelEdge: 16,
});
/** The District_Layer while exploring (Req 13.14): 1 px `--lamp` at 35%, no fill. */
export const EXPLORE_DISTRICT_LINE = { width: 1, opacity: 0.35 } as const;
/** A newly loaded label set fades in over this many ms (none under reduced motion). */
export const LABEL_FADE_MS = 300;

/** The Drawn_Map layers (design 24.4): visible only while the Base is Map. `map-el` comes with group 7. */
export const DRAWN_MAP_LAYERS: readonly LayerId[] = Object.freeze(LAYER_ORDER.filter((id) => id.startsWith("map-")));

/** Line widths of the Drawn_Map by zoom (design 24.4), px; casings add 1.5 px. */
export const DRAWN_WIDTH = Object.freeze({
  street: [12, 0, 14, 1, 17, 8] as const,
  avenue: [12, 1, 14, 3, 17, 14] as const,
  casingPx: 1.5,
  railPx: 1.5,
});

const widthExpr = (stops: readonly number[], add = 0) =>
  ["interpolate", ["exponential", 1.6], ["zoom"], stops[0], stops[1] + add, stops[2], stops[3] + add, stops[4], stops[5] + add] as never;

/** The layers each Layers_Control toggle shows and hides (Req 37.7). Search overlays are never switched. */
export const TOGGLE_LAYERS = Object.freeze({
  districts: ["districts-explore", "districts-explore-label"],
  streets: ["avenues", "streets", "streets-sides", "vanished-casing", "vanished-line", "vanished-label", "house-numbers"],
  landmarks: ["landmark-line-casing", "landmark-line", "landmark-dots", "landmarks", "place-dots", "place-labels"],
  neighbourhoods: ["neighbourhoods", "names-nb", "names-places", "names-water", "names-borough"],
} as const satisfies Record<string, readonly LayerId[]>);

/** The symbol layers that fade in when their data first arrives. */
export const FADE_IN_LAYERS: readonly LayerId[] = Object.freeze([
  "neighbourhoods",
  "names-borough",
  "names-water",
  "names-places",
  "names-nb",
  "place-labels",
  "house-numbers",
  "landmarks",
  "districts-explore-label",
  "streets",
  "avenues",
  "streets-sides",
  "vanished-label",
]);

/** `line-dasharray` is in line widths; this turns a pixel pattern into one. */
export const dashInWidths = (px: readonly number[], width: number): number[] => px.map((v) => v / width);

type Filter = NonNullable<Extract<LayerSpecification, { type: "circle" }>["filter"]>;
/** The only feature property any layer reads: the Pin's `estimated` flag. */
const estimatedIs = (v: boolean): Filter => ["==", ["get", "estimated"], v];
const ROUND = { "line-join": "round", "line-cap": "butt" } as const;

const emptyGeoJson = (): SourceSpecification => ({ type: "geojson", data: { type: "FeatureCollection", features: [] } });
const emptyMapData = (): SourceSpecification => ({
  type: "geojson",
  data: { type: "FeatureCollection", features: [] },
  ...MAP_DATA_SOURCE_OPTIONS,
});

type SymbolLayer = Extract<LayerSpecification, { type: "symbol" }>;
type SymbolLayout = NonNullable<SymbolLayer["layout"]>;
type SymbolPaint = NonNullable<SymbolLayer["paint"]>;
type LineFilter = NonNullable<SymbolLayer["filter"]>;

/** `["downcase", ["get", "n"]]` is one of `names` (the Sides of the shown districts, lib/map/labels.ts). */
export const sideFilter = (names: readonly string[]): LineFilter => ["in", ["downcase", ["get", "n"]], ["literal", [...names]]];
export const notSideFilter = (names: readonly string[]): LineFilter =>
  ["!", ["in", ["downcase", ["get", "n"]], ["literal", [...names]]]] as LineFilter;

/** The shared Street_Label layout of design 5.2. */
export function streetLabelLayout(mono: string): SymbolLayout {
  return {
    "symbol-placement": "line",
    "text-field": [
      "format",
      ["get", "n"],
      {},
      ["case", ["has", "t"], ["concat", "  · today ", ["get", "t"]], ""],
      { "font-scale": 0.8 },
    ],
    "text-font": [mono],
    "text-transform": "uppercase",
    "text-letter-spacing": 0.12,
    "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 12],
    "text-keep-upright": true,
    "text-max-angle": 30,
    "symbol-spacing": 300,
    "text-padding": 4,
    "text-rotation-alignment": "map",
  };
}

/** Street_Label paint: `--paper` on an `--ink` halo; `text-opacity` starts at 0 and is raised when the data arrives. */
export function streetLabelPaint(): SymbolPaint {
  return {
    "text-color": MAP_TOKENS.paper,
    "text-halo-color": MAP_TOKENS.ink,
    "text-halo-width": 1.5,
    "text-halo-blur": 0.5,
    "text-opacity": 0,
  };
}

function layerSpecs(stacks: GlyphStacks): Partial<Record<LayerId, LayerSpecification>> {
  const T = MAP_TOKENS;
  const D = DISTRICT_LINE;
  const V = VANISHED_LINE;
  const P = PIN_STYLE;
  const Z = LABEL_ZOOM;
  const S = MAP_DATA_SOURCE;
  const mono = stacks.mono;
  const text: Partial<Record<LayerId, LayerSpecification>> = mono
    ? {
        "districts-explore-label": {
          id: "districts-explore-label",
          type: "symbol",
          source: S.districts,
          minzoom: Z.districtLabels,
          // Quiet on purpose: 1950 districts are a block or two, so a label each is dense. The ED id only, small, from
          // zoom 17, below every other label in the collision order.
          layout: {
            "text-field": ["get", "ed"],
            "text-font": [mono],
            "text-letter-spacing": 0.08,
            "text-size": 9,
            "text-padding": 6,
          },
          paint: { "text-color": T.lamp, "text-halo-color": T.ink, "text-halo-width": 1.25, "text-opacity": 0 },
        },
        streets: {
          id: "streets",
          type: "symbol",
          source: S.streets,
          minzoom: Z.streets,
          filter: notSideFilter([]),
          layout: streetLabelLayout(mono),
          paint: streetLabelPaint(),
        },
        avenues: {
          id: "avenues",
          type: "symbol",
          source: S.avenues,
          minzoom: Z.avenues,
          maxzoom: Z.streets,
          layout: streetLabelLayout(mono),
          paint: streetLabelPaint(),
        },
        "streets-sides": {
          id: "streets-sides",
          type: "symbol",
          source: S.streets,
          minzoom: Z.streets,
          filter: sideFilter([]),
          layout: streetLabelLayout(mono),
          paint: streetLabelPaint(),
        },
        "vanished-label": {
          id: "vanished-label",
          type: "symbol",
          source: S.vanished,
          minzoom: Z.vanished,
          layout: { ...streetLabelLayout(mono), "text-field": ["get", "n"] },
          paint: { "text-color": T.oxblood, "text-halo-color": T.paper, "text-halo-width": 1.5, "text-opacity": 0 },
        },
        "search-district-label": {
          id: "search-district-label",
          type: "symbol",
          source: SEARCH_LABELS_SOURCE,
          minzoom: Z.searchLabels,
          filter: ["==", ["geometry-type"], "Point"],
          layout: {
            "text-field": ["get", "label"],
            "text-font": [mono],
            "text-transform": "uppercase",
            "text-letter-spacing": 0.12,
            "text-size": 11,
            "text-allow-overlap": true,
            // One line: the default 10 em width broke "DISTRICT 31-323 · 1950" after "31-", splitting the ED.
            "text-max-width": 40,
            "text-variable-anchor": ["top", "bottom", "left", "right"],
            "text-radial-offset": 0.8,
          },
          paint: { "text-color": T.lamp, "text-halo-color": T.ink, "text-halo-width": 1.5 },
        },
        "search-district-label-edge": {
          id: "search-district-label-edge",
          type: "symbol",
          source: SEARCH_LABELS_SOURCE,
          minzoom: Z.searchLabelEdge,
          filter: ["==", ["geometry-type"], "LineString"],
          layout: {
            "symbol-placement": "line-center",
            "text-field": ["get", "label"],
            "text-font": [mono],
            "text-transform": "uppercase",
            "text-letter-spacing": 0.12,
            "text-size": 11,
            "text-keep-upright": true,
            "text-allow-overlap": true,
            "text-offset": [0, -0.9],
          },
          paint: { "text-color": T.lamp, "text-halo-color": T.ink, "text-halo-width": 1.5 },
        },
      }
    : {};
  const M = MAP_VIEW_PALETTE;
  const B = MAP_DATA_SOURCE.basemap;
  const hidden = { visibility: "none" } as const;
  const kind = (k: string): Filter => ["==", ["get", "k"], k];
  const cls = (c: string): Filter => ["==", ["get", "c"], c];
  const drawn: Partial<Record<LayerId, LayerSpecification>> = {
    "map-land": { id: "map-land", type: "fill", source: B, filter: kind("land"), layout: hidden, paint: { "fill-color": M.manhattanLand } },
    "map-pier": { id: "map-pier", type: "fill", source: B, filter: kind("pier"), layout: hidden, paint: { "fill-color": M.manhattanLand } },
    "map-water": { id: "map-water", type: "fill", source: B, filter: kind("water"), layout: hidden, paint: { "fill-color": M.water } },
    "map-park": { id: "map-park", type: "fill", source: B, filter: kind("park"), layout: hidden, paint: { "fill-color": M.park } },
    "map-park-edge": {
      id: "map-park-edge",
      type: "line",
      source: B,
      filter: kind("park"),
      layout: hidden,
      paint: { "line-color": M.parkEdge, "line-width": 1 },
    },
    "map-avenue-casing": {
      id: "map-avenue-casing",
      type: "line",
      source: S.streets,
      filter: cls("avenue"),
      layout: { ...hidden, ...ROUND },
      paint: { "line-color": M.avenueCasing, "line-width": widthExpr(DRAWN_WIDTH.avenue, DRAWN_WIDTH.casingPx) },
    },
    "map-street-casing": {
      id: "map-street-casing",
      type: "line",
      source: S.streets,
      minzoom: 13,
      filter: cls("street"),
      layout: { ...hidden, ...ROUND },
      paint: { "line-color": M.streetCasing, "line-width": widthExpr(DRAWN_WIDTH.street, DRAWN_WIDTH.casingPx) },
    },
    "map-street": {
      id: "map-street",
      type: "line",
      source: S.streets,
      minzoom: 13,
      filter: cls("street"),
      layout: { ...hidden, ...ROUND },
      paint: { "line-color": M.street, "line-width": widthExpr(DRAWN_WIDTH.street) },
    },
    "map-avenue": {
      id: "map-avenue",
      type: "line",
      source: S.streets,
      filter: cls("avenue"),
      layout: { ...hidden, ...ROUND },
      paint: { "line-color": M.avenue, "line-width": widthExpr(DRAWN_WIDTH.avenue) },
    },
    "map-rail": {
      id: "map-rail",
      type: "line",
      source: B,
      filter: kind("rail"),
      layout: hidden,
      paint: { "line-color": M.rail, "line-width": DRAWN_WIDTH.railPx },
    },
  };
  const L = MAP_DATA_SOURCE.landmarks;
  const lineOnly: Filter = ["==", ["geometry-type"], "MultiLineString"];
  const pointOnly: Filter = ["all", ["==", ["geometry-type"], "Point"], ["!", ["has", "nb"]]];
  const places: Partial<Record<LayerId, LayerSpecification>> = {
    // The Third Avenue El and the West Side Elevated Highway (Req 49.4): a --sepia line on a --paper casing.
    "landmark-line-casing": {
      id: "landmark-line-casing",
      type: "line",
      source: L,
      minzoom: 12,
      filter: lineOnly,
      layout: { ...ROUND },
      paint: { "line-color": T.paper, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 16, 7] as never, "line-opacity": 0.85 },
    },
    "landmark-line": {
      id: "landmark-line",
      type: "line",
      source: L,
      minzoom: 12,
      filter: lineOnly,
      layout: { ...ROUND },
      paint: { "line-color": T.sepia, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.5, 16, 4] as never },
    },
    // The Landmark_Markers (task 7.8, Req 49.2): `lm-<kind>-<fate>` Map_Icons, or `lm-<kind>-uc` under construction,
    // drawn on demand by lib/map/icons.ts (styleimagemissing, in the live chunk); same expression as ICON_IMAGE_EXPRESSION.
    "landmark-dots": {
      id: "landmark-dots",
      type: "symbol",
      source: L,
      minzoom: 12,
      filter: pointOnly,
      layout: {
        "icon-image": [
          "case",
          ["==", ["get", "status_1950"], "under_construction"],
          ["concat", "lm-", ["get", "kind"], "-uc"],
          ["concat", "lm-", ["get", "kind"], "-", ["get", "fate_kind"]],
        ] as never,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 16, 1] as never,
        "icon-allow-overlap": true,
      },
    },
  };
  if (stacks.text) {
    places.landmarks = {
      id: "landmarks",
      type: "symbol",
      source: L,
      minzoom: 13,
      filter: pointOnly,
      layout: {
        "text-field": ["get", "title"],
        "text-font": [stacks.text],
        "text-size": 11,
        "text-anchor": "top",
        "text-offset": [0, 0.9],
        "text-max-width": 9,
        "text-optional": true,
        "symbol-sort-key": ["+", ["*", ["get", "min_zoom"], 1000], ["get", "rank"]] as never,
      },
      paint: { "text-color": T.paper, "text-halo-color": T.ink, "text-halo-width": 1.5, "text-opacity": 0 },
    };
    places.neighbourhoods = {
      id: "neighbourhoods",
      type: "symbol",
      source: L,
      minzoom: 11,
      maxzoom: 15,
      filter: ["has", "nb"],
      layout: {
        // The 1950 name only (Req 61.7, 29 Nov 2026): the "today:" line cluttered the map, and the Place_Card already says
        // what the area is called today.
        "text-field": ["get", "name_1950"],
        "text-font": [stacks.text],
        "text-transform": "uppercase",
        // 0.18 em (was 0.3): long 1950 names ("Garment Center (Garment District)") wrapped wide across the blocks.
        "text-letter-spacing": 0.18,
        "text-size": 12,
        "text-max-width": 12,
        "text-padding": 8,
      },
      paint: { "text-color": T.paper, "text-halo-color": T.ink, "text-halo-width": 1.5, "text-opacity": 0 },
    };
  }
  // The Label_Hierarchy (nyc-map task 26, Req 64): 1950 names from the whole city down to the house numbers. A `names`
  // feature carries its first zoom `z` (the filter) and its rank `r` (lower wins a collision); layers higher in
  // LAYER_ORDER win over lower ones, so a borough beats a park, a park a neighbourhood, a street a station.
  places["place-dots"] = {
    id: "place-dots",
    type: "circle",
    source: MAP_DATA_SOURCE.places,
    minzoom: 15,
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 2, 18, 3.5] as never, "circle-color": T.paper, "circle-stroke-color": T.ink, "circle-stroke-width": 1 },
  };
  if (stacks.text && mono) {
    const tf = [stacks.text];
    const cls = (c: string): Filter => ["all", ["==", ["get", "c"], c], [">=", ["zoom"], ["get", "z"]]] as never;
    const sym = (id: LayerId, source: string, filter: Filter | undefined, minzoom: number, maxzoom: number, layout: object, color: string = T.paper): LayerSpecification =>
      ({ id, type: "symbol", source, minzoom, maxzoom, ...(filter ? { filter } : {}), layout: { "symbol-sort-key": ["get", "r"], ...layout }, paint: { "text-color": color, "text-halo-color": T.ink, "text-halo-width": 1.5, "text-opacity": 0 } }) as never;
    const NM = MAP_DATA_SOURCE.names;
    places["names-borough"] = sym("names-borough", NM, cls("b"), 0, 12.5, {
      "text-field": ["format", ["get", "n"], {}, ["case", ["has", "s"], ["concat", "\n", ["get", "s"]], ""], { "font-scale": 0.62 }],
      "text-font": tf,
      "text-transform": "uppercase",
      "text-letter-spacing": 0.32,
      "text-size": ["interpolate", ["linear"], ["zoom"], 8.5, 12, 11, 18],
    });
    places["names-water"] = sym("names-water", NM, cls("w"), 0, 18, {
      "text-field": ["get", "n"],
      "text-font": [mono],
      "text-letter-spacing": 0.22,
      "text-max-width": 8,
      "text-size": ["interpolate", ["linear"], ["zoom"], 9, ["match", ["get", "r"], 1, 11, 10], 14, ["match", ["get", "r"], 1, 14, 2, 12.5, 11]],
    }, MAP_VIEW_PALETTE.water);
    places["names-places"] = sym("names-places", NM, cls("p"), 0, 17, {
      "text-field": ["get", "n"],
      "text-font": tf,
      "text-max-width": 8,
      "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 14, 13],
    });
    places["names-nb"] = sym("names-nb", NM, cls("n"), 0, 15, {
      "text-field": ["get", "n"],
      "text-font": tf,
      "text-transform": "uppercase",
      "text-letter-spacing": 0.18,
      "text-size": 12,
      "text-max-width": 12,
      "text-padding": 8,
    });
    places["place-labels"] = sym("place-labels", MAP_DATA_SOURCE.places, undefined, 15, 24, {
      "text-field": ["get", "n"],
      "text-font": tf,
      "text-size": 10.5,
      "text-anchor": "left",
      "text-offset": [0.7, 0],
      "text-max-width": 10,
      "text-optional": true,
    });
    places["house-numbers"] = sym("house-numbers", MAP_DATA_SOURCE.numbers, undefined, 17.5, 24, {
      "text-field": ["get", "n"],
      "text-font": [mono],
      "text-size": 10,
      "text-padding": 1,
    });
  }
  drawn["map-el"] = {
    id: "map-el",
    type: "line",
    source: L,
    filter: lineOnly,
    layout: { visibility: "none", ...ROUND },
    paint: { "line-color": MAP_VIEW_PALETTE.el, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.5, 16, 3.5] as never },
  };
  return {
    ...text,
    ...drawn,
    ...places,
    // The City_Coverage (nyc-map task 25, Req 63): the `--ink` ground outside the survey in view (the whole city for
    // 1951, Manhattan for 1924), over both Bases, with a soft edge: an `--ink` line on the coverage's rings whose blur
    // equals its half width, so it fades from the line to nothing COVERAGE_EDGE.fadePx inside. `buildStyle` sets the year.
    "coverage-outside": {
      id: "coverage-outside",
      type: "fill",
      source: COVERAGE_SOURCE,
      filter: coverageFilter("outside", "1951"),
      paint: { "fill-color": T.ink, "fill-antialias": false },
    },
    "coverage-edge": {
      id: "coverage-edge",
      type: "line",
      source: COVERAGE_SOURCE,
      filter: coverageFilter("edge", "1951"),
      layout: { ...ROUND },
      paint: {
        "line-color": T.ink,
        // Narrower zoomed out, where a wide fade on a marshy shore draws dark spikes into the land.
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2 * COVERAGE_EDGE.fadeMinPx, 14, 2 * COVERAGE_EDGE.fadePx] as never,
        "line-blur": ["interpolate", ["linear"], ["zoom"], 9, COVERAGE_EDGE.fadeMinPx, 14, COVERAGE_EDGE.fadePx] as never,
      },
    },
    "districts-explore": {
      id: "districts-explore",
      type: "line",
      source: S.districts,
      minzoom: Z.districts,
      layout: { ...ROUND },
      paint: { "line-color": T.lamp, "line-width": EXPLORE_DISTRICT_LINE.width, "line-opacity": EXPLORE_DISTRICT_LINE.opacity },
    },
    "vanished-casing": {
      id: "vanished-casing",
      type: "line",
      source: S.vanished,
      minzoom: Z.vanished,
      layout: { ...ROUND },
      paint: { "line-color": T.paper, "line-width": V.width + 2 * V.casingPx },
    },
    "vanished-line": {
      id: "vanished-line",
      type: "line",
      source: S.vanished,
      minzoom: Z.vanished,
      layout: { ...ROUND },
      paint: { "line-color": T.oxblood, "line-width": V.width, "line-dasharray": dashInWidths(V.dashPx, V.width) },
    },
    // The Place_Pin (Req 43.9): a --paper dot on a --lamp ring at the Lot_Point, or the hollow ring alone at the tap
    // position when no lot is found.
    "place-pin": {
      id: "place-pin",
      type: "circle",
      source: PLACE_SOURCE,
      paint: {
        "circle-radius": 6,
        "circle-color": T.paper,
        "circle-opacity": ["case", ["get", "lot"], 1, 0],
        "circle-stroke-width": 2,
        "circle-stroke-color": T.lamp,
      },
    },
    "pin-blocker": {
      id: "pin-blocker",
      type: "symbol",
      source: PIN_SOURCE,
      layout: {
        "icon-image": PIN_BLOCKER_ICON,
        "icon-anchor": "left",
        "icon-offset": [-PIN_STYLE.haloRadius, 0],
        "icon-allow-overlap": true,
        "icon-ignore-placement": false,
      },
      paint: { "icon-opacity": 0 },
    },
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

/**
 * A fresh copy of the shared sources and layers, bottom to top (design section 5.1). Text layers exist only when a
 * `mono` glyph stack is named, so a style without `glyphs` never holds a `text-field`.
 */
export function sharedOverlay(stacks: GlyphStacks = MANIFEST_STACKS): SharedOverlay {
  const specs = layerSpecs(stacks);
  const sources: Record<string, SourceSpecification> = {};
  for (const id of OVERLAY_SOURCES) sources[id] = emptyGeoJson();
  for (const id of MAP_DATA_SOURCES) sources[id] = emptyMapData();
  return { sources, layers: LAYER_ORDER.flatMap((id) => (specs[id] ? [specs[id]] : [])) };
}
