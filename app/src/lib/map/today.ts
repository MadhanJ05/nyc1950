// Then and now on the live map (nyc-map task 13.3; Req 12.2, 21, 22; design section 10). Only types come from
// maplibre-gl; the island hands in its constructor.
//
// The `today` map sits on top of the `then` map in its own container: no input of its own (the `then` map leads and
// owns input, lib/map/sync.ts copies the camera in the same frame), clipped by `clip-path` so it shows right of the
// Divider. Its style carries the same vector and label layers, so labels coincide on both sides. The Year_Switch:
// `1951` or `1924` puts that year's aerial on the `then` map; `TODAY` removes the clip and hides the `then` raster, so
// today's aerial fills the view.

import type { Map as MapLibreMap, MapOptions, RasterTileSource } from "maplibre-gl";
import type { MapController } from "./controller";
import { clipInset } from "./divider";
import { attachExplore } from "./explore";
import { thenMapOptions } from "./mapOptions";
import { buildStyle, RASTER_LAYER_ID, RASTER_SOURCE_ID } from "./style";
import { syncMaps } from "./sync";
import { tileTemplate } from "./tileUrl";

export interface TodayOptions {
  container: HTMLElement;
  createMap: (o: MapOptions) => MapLibreMap;
  toneVersion: string;
  reducedMotion: boolean;
  origin: string;
}

export function attachToday(then: MapLibreMap, controller: MapController, o: TodayOptions): () => void {
  const style = buildStyle({ instance: "today", toneVersion: o.toneVersion, rasterFadeMs: 0 });
  const c = then.getCenter();
  let today: MapLibreMap;
  try {
    today = o.createMap({ ...thenMapOptions({ container: o.container, style, camera: { lon: c.lng, lat: c.lat, zoom: then.getZoom() } }), interactive: false });
  } catch {
    // No second WebGL context: the `then` map alone, with no Divider (Req 14.5 keeps the backdrop for a first failure).
    o.container.hidden = true;
    return () => {};
  }
  today.setPadding(then.getPadding());
  const sync = syncMaps(then, today, { container: o.container.parentElement });
  const offExplore = attachExplore(today, controller, { reducedMotion: o.reducedMotion, origin: o.origin, tagRoot: null });
  today.on("style.load", () => clip());

  const clip = (): void => {
    const s = controller.getState();
    // The Drawn_Map is a map only (Req 58.1, as amended for 60.6): no today aerial and no tile request in Map.
    const drawn = s.base === "map";
    o.container.hidden = drawn;
    if (today.getLayer(RASTER_LAYER_ID)) today.setLayoutProperty(RASTER_LAYER_ID, "visibility", drawn ? "none" : "visible");
    if (drawn) return;
    if (s.yearView === "today") {
      o.container.style.clipPath = "none";
      return;
    }
    const p = then.getPadding();
    const w = o.container.clientWidth || window.innerWidth;
    const left = p.left ?? 0;
    o.container.style.clipPath = clipInset(s.divider, left, Math.max(0, w - left - (p.right ?? 0)));
  };
  const shell = o.container.closest<HTMLElement>("[data-map-shell]");
  const year = (): void => {
    const y = controller.getState().yearView;
    if (shell) shell.dataset.year = y;
    if (then.getLayer(RASTER_LAYER_ID)) then.setLayoutProperty(RASTER_LAYER_ID, "visibility", y === "today" || controller.getState().base === "map" ? "none" : "visible");
    if (y !== "today" && y !== controller.getState().then) controller.setThen(y);
    const src = then.getSource(RASTER_SOURCE_ID) as RasterTileSource | undefined;
    const want = tileTemplate(y === "today" ? controller.getState().then : y, o.toneVersion);
    if (src && (src as unknown as { tiles?: string[] }).tiles?.[0] !== want) src.setTiles([want]);
    clip();
  };
  const offs = [
    controller.subscribeTo((s) => s.divider, clip),
    controller.subscribeTo((s) => s.yearView, year),
    controller.subscribeTo((s) => s.base, year),
  ];
  const onResize = (): void => clip();
  then.on("resize", onResize);
  then.on("move", onResize);
  clip();
  if (then.isStyleLoaded()) year();
  return () => {
    for (const off of offs) off();
    then.off("resize", onResize);
    then.off("move", onResize);
    offExplore();
    sync.dispose();
    today.remove();
  };
}
