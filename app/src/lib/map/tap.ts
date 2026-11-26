// Tap detection on the map (nyc-map task 7.9; Req 37.3, 37.4; design N8). Only types come from maplibre-gl.
//
// MapLibre's `click` already means a pointer down and up within the map's click tolerance (6 px) with no drag; a tap is
// acted on 300 ms later unless a double-click or double-tap (which zooms) arrives, so a zoom never opens a card. Clicks
// that start on a Map_Control never reach the canvas.

import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";

export const TAP_DELAY_MS = 300;

export function attachTap(map: MapLibreMap, onTap: (at: { lat: number; lon: number }) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const onClick = (e: MapMouseEvent): void => {
    cancel();
    const at = { lat: e.lngLat.lat, lon: e.lngLat.lng };
    timer = setTimeout(() => {
      timer = null;
      onTap(at);
    }, TAP_DELAY_MS);
  };
  map.on("click", onClick);
  map.on("dblclick", cancel);
  map.on("movestart", cancel);
  return () => {
    cancel();
    map.off("click", onClick);
    map.off("dblclick", cancel);
    map.off("movestart", cancel);
  };
}
