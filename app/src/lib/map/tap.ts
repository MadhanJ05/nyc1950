// Tap detection on the map (nyc-map task 7.9; Req 37.3, 37.4; design N8). Only types come from maplibre-gl.
//
// MapLibre's `click` already means a pointer down and up within the map's click tolerance (6 px) with no drag; a tap is
// also a press of at most 500 ms (Req 37.3), checked here from the `mousedown` or `touchstart` before it, with the 6 px
// checked again from its point. A tap is acted on 300 ms later unless a double-click or double-tap (which zooms)
// arrives, so a zoom never opens a card. Clicks that start on a Map_Control never reach the canvas.

import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";

export const TAP_DELAY_MS = 300;
/** Req 37.3: a tap is a pointer down and up within 6 px and 500 ms. */
export const TAP_MAX_MOVE_PX = 6;
export const TAP_MAX_PRESS_MS = 500;

export interface Tap {
  at: { lat: number; lon: number };
  point: { x: number; y: number };
  touch: boolean;
}

export function attachTap(map: MapLibreMap, onTap: (tap: Tap) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let down: { t: number; x: number; y: number } | null = null;
  const cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const onDown = (e: { point: { x: number; y: number } }): void => {
    down = { t: Date.now(), x: e.point.x, y: e.point.y };
  };
  const onClick = (e: MapMouseEvent): void => {
    cancel();
    const d = down;
    down = null;
    if (d && (Date.now() - d.t > TAP_MAX_PRESS_MS || Math.hypot(e.point.x - d.x, e.point.y - d.y) > TAP_MAX_MOVE_PX)) return;
    const tap: Tap = {
      at: { lat: e.lngLat.lat, lon: e.lngLat.lng },
      point: { x: e.point.x, y: e.point.y },
      touch: (e.originalEvent as PointerEvent | undefined)?.pointerType === "touch" || "TouchEvent" in window && e.originalEvent instanceof TouchEvent,
    };
    timer = setTimeout(() => {
      timer = null;
      onTap(tap);
    }, TAP_DELAY_MS);
  };
  map.on("mousedown", onDown);
  map.on("touchstart", onDown);
  map.on("click", onClick);
  map.on("dblclick", cancel);
  map.on("movestart", cancel);
  return () => {
    cancel();
    map.off("mousedown", onDown);
    map.off("touchstart", onDown);
    map.off("click", onClick);
    map.off("dblclick", cancel);
    map.off("movestart", cancel);
  };
}
