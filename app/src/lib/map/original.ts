// The Original_View on a live map (nyc-map task 6A.10; Req 57.1, 57.3 to 57.5; design 23.6).
//
// On the first use of "Show original" the island adds a second raster source and layer, `aerial-original`, right above
// the colour `aerial` layer: the same Then_Layer tiles with `tone=original` (the photograph as taken). The layer is then
// shown while `MapState.original` is true and hidden otherwise, so tiles already loaded stay loaded and no Original_View
// tile is requested before the first use. A style reload re-adds it if it is on. Only types come from maplibre-gl.

import type { Map as MapLibreMap } from "maplibre-gl";
import { MANHATTAN_TILE_BOUNDS, PROXIED_ZOOM } from "../tiles/bounds";
import type { MapController } from "./controller";
import { RASTER_LAYER_ID, TILE_SIZE_PX } from "./style";
import { tileTemplate } from "./tileUrl";

export const ORIGINAL_SOURCE_ID = "aerial-original";
export const ORIGINAL_LAYER_ID = "aerial-original";

/** The layer above the colour raster: the next layer in the style, so the original sits directly over the colour. */
function layerAbove(map: Pick<MapLibreMap, "getStyle">): string | undefined {
  const ids = (map.getStyle()?.layers ?? []).map((l) => l.id);
  const i = ids.indexOf(RASTER_LAYER_ID);
  return i >= 0 && i + 1 < ids.length ? ids[i + 1] : undefined;
}

export function attachOriginal(
  map: MapLibreMap,
  controller: MapController,
  opts: { toneVersion: string; year: "1951" | "1924" },
): () => void {
  let added = false;
  const ensure = (): void => {
    if (map.getSource(ORIGINAL_SOURCE_ID)) return;
    const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;
    map.addSource(ORIGINAL_SOURCE_ID, {
      type: "raster",
      tiles: [tileTemplate(controller.getState().then, opts.toneVersion, "original")],
      tileSize: TILE_SIZE_PX,
      minzoom: PROXIED_ZOOM.min,
      maxzoom: PROXIED_ZOOM.max,
      bounds: [w, s, e, n],
    });
    map.addLayer({ id: ORIGINAL_LAYER_ID, type: "raster", source: ORIGINAL_SOURCE_ID, layout: { visibility: "none" } }, layerAbove(map));
    added = true;
  };
  const apply = (on: boolean): void => {
    if (on) ensure();
    const show = on && controller.getState().base === "photo";
    if (map.getLayer(ORIGINAL_LAYER_ID)) map.setLayoutProperty(ORIGINAL_LAYER_ID, "visibility", show ? "visible" : "none");
  };
  const off = controller.subscribeTo((s) => s.original, (on) => apply(on));
  // The Year_Switch changes the Then_Layer: the Original_View follows it.
  const offYear = controller.subscribeTo((s) => s.then, (y) => {
    const src = map.getSource(ORIGINAL_SOURCE_ID) as { setTiles?: (t: string[]) => unknown } | undefined;
    src?.setTiles?.([tileTemplate(y, opts.toneVersion, "original")]);
  });
  const onStyleLoad = (): void => {
    if (added || controller.getState().original) apply(controller.getState().original);
  };
  map.on("style.load", onStyleLoad);
  if (controller.getState().original && map.isStyleLoaded()) apply(true);
  return () => {
    off();
    offYear();
    map.off("style.load", onStyleLoad);
  };
}
