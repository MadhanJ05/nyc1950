// The Camera_URL on the live map (nyc-map task 9.13; Req 52.2, 52.4 to 52.8, 23.7). Part of the lazy live chunk.
//
// Write: at each camera stop and when a card opens or closes, a trailing 500 ms debounce writes the path with the
// canonical Camera_URL through `history.replaceState` (Next.js keeps `useSearchParams` in step with native history
// calls; its own state object is passed through), adding no history entry; a Base switch is written at once. `at`
// appears once the camera has stopped somewhere (a Map_Home that was never moved keeps its bare `/`). Every other
// query parameter is dropped. Nothing is written to storage.
//
// Read on load: `place=` asks the Here_Route by BBL and opens that Place_Card with its Place_Pin, at the `at` camera
// or centred on the Lot_Point at zoom 17; `landmark=` opens that Landmark_Card at the `at` camera or at its `min_zoom`
// plus 1. An unknown BBL or Landmark is ignored with no error; the next write drops it.

import type { Map as MapLibreMap } from "maplibre-gl";
import type { HereResponse } from "../here/here";
import { mapAppUrl, type CameraUrlState, type UrlCard } from "./cameraUrl";
import type { MapController } from "./controller";
import manifest from "./dataManifest.json";

export const URL_WRITE_MS = 500;
/** Same value as components/map/ShareButton.tsx URL_FLUSH_EVENT. */
export const URL_FLUSH_EVENT = "po:url-flush";

/** The card part of the Camera_URL: a Place_Card with a lot, or a Landmark_Card. */
export function urlCardOf(card: ReturnType<MapController["getState"]>["card"]): UrlCard | null {
  if (card.kind === "place" && card.answer?.lot) return { kind: "place", bbl: card.answer.lot.bbl };
  if (card.kind === "landmark") return { kind: "landmark", id: card.id };
  return null;
}

export function attachUrlSync(map: MapLibreMap, controller: MapController, initial: CameraUrlState, opts: { fetch?: typeof fetch } = {}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = initial.camera !== null;
  let disposed = false;
  const write = (): void => {
    timer = null;
    if (disposed) return;
    const s = controller.getState();
    const c = map.getCenter();
    const state: CameraUrlState = { camera: stopped ? { lon: c.lng, lat: c.lat, zoom: map.getZoom() } : null, base: s.base, card: urlCardOf(s.card) };
    const { pathname, search, hash } = window.location;
    const next = mapAppUrl(pathname, state, hash);
    if (next !== `${pathname}${search}${hash}`) window.history.replaceState(window.history.state, "", next);
  };
  const later = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(write, URL_WRITE_MS);
  };
  const onStop = (): void => {
    stopped = true;
    later();
  };
  // The Share button (task 9.15) asks for the pending write first, so the copied link is the current view.
  const flush = (): void => {
    if (timer) clearTimeout(timer);
    write();
  };
  map.on("moveend", onStop);
  window.addEventListener(URL_FLUSH_EVENT, flush);
  const offs = [controller.subscribeTo((s) => s.card, later), controller.subscribeTo((s) => s.base, write), () => window.removeEventListener(URL_FLUSH_EVENT, flush)];
  void openFromUrl(map, controller, initial, opts.fetch ?? fetch).catch(() => undefined);
  return () => {
    disposed = true;
    if (timer) clearTimeout(timer);
    map.off("moveend", onStop);
    offs.forEach((off) => off());
  };
}

type LandmarkFeature = { properties?: { id?: string; min_zoom?: number }; geometry?: { type: string; coordinates: unknown } };

/** The point a Landmark is centred on: its Point, or the middle vertex of its line. */
function landmarkPoint(f: LandmarkFeature): [number, number] | null {
  const g = f.geometry;
  if (!g) return null;
  if (g.type === "Point") return g.coordinates as [number, number];
  if (g.type === "LineString") {
    const c = g.coordinates as [number, number][];
    return c.length ? c[Math.floor(c.length / 2)] : null;
  }
  return null;
}

async function openFromUrl(map: MapLibreMap, controller: MapController, initial: CameraUrlState, f: typeof fetch): Promise<void> {
  const card = initial.card;
  if (!card) return;
  if (card.kind === "place") {
    const res = await f(`/api/here?bbl=${card.bbl}`);
    if (!res.ok) return; // an unknown BBL: no card, no error (Req 52.4)
    const answer = (await res.json()) as HereResponse;
    const lot = answer.lot;
    if (!lot) return;
    controller.openCard({ kind: "place", state: "lot", at: { lat: lot.lat, lon: lot.lon }, answer, openedBy: "url" });
    if (!initial.camera) map.jumpTo({ center: [lot.lon, lot.lat], zoom: 17 });
    return;
  }
  const file = (manifest as Record<string, unknown>).landmarks;
  if (typeof file !== "string") return;
  const res = await f(`/map-data/${file}`);
  if (!res.ok) return;
  const fc = (await res.json()) as { features?: LandmarkFeature[] };
  const feature = (fc.features ?? []).find((x) => x.properties?.id === card.id);
  const at = feature ? landmarkPoint(feature) : null;
  if (!feature || !at) return; // an unknown Landmark: ignored
  controller.openCard({ kind: "landmark", id: card.id, openedBy: "url" });
  if (!initial.camera) map.jumpTo({ center: at, zoom: Math.min(19.5, (feature.properties?.min_zoom ?? 15) + 1) });
}
