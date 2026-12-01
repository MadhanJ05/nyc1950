// The Year_Switch on the live map (nyc-map Req 22, as amended 30 Nov 2026; task 22). Only types come from maplibre-gl.
//
// One map, one aerial: `MapState.then` (1951 or 1924) is the Then_Layer of the `aerial` raster source. A change swaps
// the source's tile template (the tiles already loaded for the other year stay in MapLibre's cache) and sets
// `data-year` on the shell, which the Attribution_Line reads to name the survey in view, and the City_Coverage filter
// (1951: the whole city; 1924: Manhattan, nyc-map task 25). There is no Today view and no
// Compare_Slider any more: the owner removed them on 30 Nov 2026 ("if they want today ppl can go to google maps").

import type { Map as MapLibreMap, RasterTileSource } from "maplibre-gl";
import type { MapController } from "./controller";
import { COVERAGE_LAYERS, coverageFilter } from "./layers";
import { RASTER_SOURCE_ID } from "./style";
import { tileTemplate } from "./tileUrl";

export function attachYear(map: MapLibreMap, controller: MapController, o: { toneVersion: string }): () => void {
  const shell = map.getContainer().closest<HTMLElement>("[data-map-shell]");
  const apply = (): void => {
    const y = controller.getState().then;
    if (shell) shell.dataset.year = y;
    const src = map.getSource(RASTER_SOURCE_ID) as RasterTileSource | undefined;
    const want = tileTemplate(y, o.toneVersion);
    if (src && (src as unknown as { tiles?: string[] }).tiles?.[0] !== want) src.setTiles([want]);
    // The City_Coverage of the year in view (nyc-map task 25): the whole city for 1951, Manhattan for 1924.
    for (const id of COVERAGE_LAYERS) {
      if (map.getLayer(id)) map.setFilter(id, coverageFilter(id === "coverage-outside" ? "outside" : "edge", y));
    }
  };
  const off = controller.subscribeTo((s) => s.then, apply);
  map.on("style.load", apply);
  if (map.isStyleLoaded()) apply();
  return () => {
    off();
    map.off("style.load", apply);
    if (shell) delete shell.dataset.year;
  };
}
