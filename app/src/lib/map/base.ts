// The Base on a live map (nyc-map task 6B.5; Req 58.1, 58.3, 60.2; design 24.4).
//
// Photo: the raster layers (`aerial`, and `aerial-original` once added) show; the Drawn_Map layers are hidden; the
// background is `--ink`; labels are `--paper` on an `--ink` halo. Map: the Drawn_Map layers show; the raster layers are
// `visibility: none`, so MapLibre requests no tile for them (Property 38); the background is the other-land colour;
// labels are `--sepia` on a `--paper` halo. A switch cross-fades the Drawn_Map over 300 ms (none under reduced motion)
// and hides the base it leaves when the fade ends. Only types come from maplibre-gl.

import type { Map as MapLibreMap } from "maplibre-gl";
import type { MapBase, MapController } from "./controller";
import { DRAWN_MAP_LAYERS, EXPLORE_DISTRICT_LINE } from "./layers";
import { ORIGINAL_LAYER_ID } from "./original";
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID } from "./style";
import { MAP_TOKENS, MAP_VIEW_PALETTE } from "./tokens";

export const BASE_FADE_MS = 300;
const RASTER_LAYERS = [RASTER_LAYER_ID, ORIGINAL_LAYER_ID];
const LABELS = [
  "streets", "avenues", "streets-sides", "districts-explore-label", "landmarks", "neighbourhoods",
  // The Label_Hierarchy (Req 64)
  "names-borough", "names-water", "names-places", "names-nb", "place-labels", "house-numbers",
];

/** The label paint of a Base (Req 58.3). */
export function labelPaint(base: MapBase): { text: string; halo: string } {
  return base === "map" ? { text: MAP_TOKENS.sepia, halo: MAP_TOKENS.paper } : { text: MAP_TOKENS.paper, halo: MAP_TOKENS.ink };
}

/** The background colour of a Base. */
export const backgroundOf = (base: MapBase): string => (base === "map" ? MAP_VIEW_PALETTE.otherLand : MAP_TOKENS.ink);

type LayerLike = { type: string };

type OpacityKey = "fill-opacity" | "line-opacity";
function opacityKey(l: LayerLike | undefined): OpacityKey | null {
  if (!l) return null;
  return l.type === "fill" ? "fill-opacity" : l.type === "line" ? "line-opacity" : null;
}

export function attachBase(map: MapLibreMap, controller: MapController, opts: { reducedMotion: boolean }): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const has = (id: string): boolean => Boolean(map.getLayer(id));
  const setVis = (ids: readonly string[], on: boolean): void => {
    for (const id of ids) if (has(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  };
  const setDrawnOpacity = (v: number, ms: number): void => {
    for (const id of DRAWN_MAP_LAYERS) {
      const key = opacityKey(map.getLayer(id) as LayerLike | undefined);
      if (!key) continue;
      map.setPaintProperty(id, `${key}-transition` as `${OpacityKey}-transition`, { duration: ms, delay: 0 });
      map.setPaintProperty(id, key, v);
    }
  };
  const paintLabels = (base: MapBase): void => {
    const p = labelPaint(base);
    for (const id of LABELS) {
      if (!has(id)) continue;
      const photoColour = id === "districts-explore-label" ? MAP_TOKENS.lamp : id === "names-water" ? MAP_VIEW_PALETTE.water : p.text;
      map.setPaintProperty(id, "text-color", base === "photo" ? photoColour : p.text);
      map.setPaintProperty(id, "text-halo-color", p.halo);
    }
    if (has(BACKGROUND_LAYER_ID)) map.setPaintProperty(BACKGROUND_LAYER_ID, "background-color", backgroundOf(base));
    // The explore District_Layer is quieter on paper than over the photograph.
    if (has("districts-explore")) map.setPaintProperty("districts-explore", "line-opacity", base === "map" ? 0.22 : EXPLORE_DISTRICT_LINE.opacity);
  };

  /** Puts the map in a Base at once (style load, reduced motion). */
  const settle = (base: MapBase): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    setVis(DRAWN_MAP_LAYERS, base === "map");
    setDrawnOpacity(1, 0);
    const original = controller.getState().original;
    setVis([RASTER_LAYER_ID], base === "photo");
    if (has(ORIGINAL_LAYER_ID)) setVis([ORIGINAL_LAYER_ID], base === "photo" && original);
    paintLabels(base);
  };

  const switchTo = (base: MapBase): void => {
    if (opts.reducedMotion) return settle(base);
    if (timer) clearTimeout(timer);
    paintLabels(base);
    if (base === "map") {
      setDrawnOpacity(0, 0);
      setVis(DRAWN_MAP_LAYERS, true);
      requestAnimationFrame(() => setDrawnOpacity(1, BASE_FADE_MS));
      timer = setTimeout(() => settle("map"), BASE_FADE_MS);
    } else {
      setVis([RASTER_LAYER_ID], true);
      setDrawnOpacity(0, BASE_FADE_MS);
      timer = setTimeout(() => settle("photo"), BASE_FADE_MS);
    }
  };

  const off = controller.subscribeTo((s) => s.base, switchTo);
  const onStyleLoad = (): void => settle(controller.getState().base);
  map.on("style.load", onStyleLoad);
  if (map.isStyleLoaded()) settle(controller.getState().base);
  return () => {
    off();
    if (timer) clearTimeout(timer);
    map.off("style.load", onStyleLoad);
  };
}
