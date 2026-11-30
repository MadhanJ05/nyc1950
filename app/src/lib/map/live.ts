// The live-map behaviours attached after the map is created (nyc-map tasks 6.13, 6.15, 6A.10, 6B.5): the explore layers
// and the Map_Data gate, "Show original", and the Base. A separate chunk, imported by the MapIsland once the map exists,
// so the Map_Chunk itself stays within its 300 KB (Req 29.7). The style the map is created with already holds every
// layer in the right Base, so nothing is drawn wrong while this loads. Only types come from maplibre-gl.

import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { attachBase } from "./base";
import { DESKTOP_MIN_WIDTH, SEARCH_BAND_PX, sheetHeight } from "./camera";
import type { Card, MapController } from "./controller";
import { attachExplore } from "./explore";
import { PLACE_SOURCE } from "./layers";
import { attachOriginal } from "./original";
import { regionDescription, regionName } from "./region";
import type { CameraUrlState } from "./cameraUrl";
import { attachRecordHistory } from "./recordHistory";
import { attachUrlSync } from "./urlSync";
import { IN_VIEW_EVENT, landmarksInView, nearestScreenPoint, OPEN_LANDMARK_EVENT, type InViewFeature } from "./landmarksInView";
import { visibleCentre } from "./visible";
import { CARD_EVENT, openPlaceAt } from "./place";
import { attachTap } from "./tap";
import { attachYear } from "./year";

/** The Place_Pin feature of a card: at the Lot_Point when a lot was found, else at the tap position. */
export function placePinData(card: Card): { type: "FeatureCollection"; features: object[] } {
  if (card.kind !== "place") return { type: "FeatureCollection", features: [] };
  const lot = card.answer?.lot ?? null;
  const [lon, lat] = lot ? [lot.lon, lot.lat] : [card.at.lon, card.at.lat];
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: { lot: lot !== null }, geometry: { type: "Point", coordinates: [lon, lat] } }],
  };
}

/** The id of the landmark under a tap, or null. */
export function landmarkAt(map: MapLibreMap, p: { x: number; y: number }, touch: boolean): string | null {
  const box = (h: number): [[number, number], [number, number]] => [
    [p.x - h, p.y - h],
    [p.x + h, p.y + h],
  ];
  const has = (id: string): boolean => Boolean(map.getLayer(id));
  const points = ["landmark-dots", "landmarks"].filter(has);
  const hit = points.length ? map.queryRenderedFeatures(box(touch ? 22 : 12), { layers: points }) : [];
  const line = !hit.length && has("landmark-line") ? map.queryRenderedFeatures(box(12), { layers: ["landmark-line"] }) : [];
  const f = hit[0] ?? line[0];
  const id = f?.properties?.id;
  return typeof id === "string" ? id : null;
}

/**
 * The Map_View region's name and hidden description follow the map (task 16.1; Req 27.2): the districts drawn, the
 * years in view, the Base, the layers on and the Landmarks rendered in view, counted at each camera stop.
 */
export function attachRegion(map: MapLibreMap, controller: MapController): () => void {
  const region = map.getContainer().closest<HTMLElement>("[data-map-backdrop]");
  if (!region) return () => {};
  const desc = region.querySelector<HTMLElement>("[data-map-desc]");
  let inView = 0;
  const paint = (): void => {
    const s = controller.getState();
    const place = region.dataset.mapBackdrop === "exhibition" ? "San Juan Hill" : undefined;
    const name = regionName({ eds: s.overlay.districts.map((d) => d.ed), year: s.then, base: s.base, place });
    if (region.getAttribute("aria-label") !== name) region.setAttribute("aria-label", name);
    // The live chunk is attached (the tap handler with it). The name alone cannot say so since 30 Nov 2026: on Map_Home
    // it is the server's "Aerial map of Manhattan, 1951" again, with no "and 2024" (nyc-map task 22).
    region.dataset.regionLive = "";
    const text = regionDescription(s.toggles, inView);
    if (desc && desc.textContent !== text) desc.textContent = text;
  };
  const count = (): void => {
    const layers = ["landmark-dots", "landmarks"].filter((id) => Boolean(map.getLayer(id)));
    const ids = new Set(layers.length ? map.queryRenderedFeatures({ layers }).map((f) => f.properties?.id) : []);
    ids.delete(undefined);
    inView = ids.size;
    paint();
  };
  map.on("moveend", count);
  map.once("idle", count);
  const offs = [
    controller.subscribeTo((s) => s.overlay, paint),
    controller.subscribeTo((s) => s.then, paint),
    controller.subscribeTo((s) => s.base, paint),
    controller.subscribeTo((s) => s.toggles, () => map.once("idle", count)),
  ];
  paint();
  return () => {
    map.off("moveend", count);
    offs.forEach((off) => off());
    delete region.dataset.regionLive;
  };
}

/**
 * Req 26.10: below 900 px a card brings the Bottom_Sheet to `half`, so a tap in the lower half of the map would sit
 * under it. The pan (in px, y down) that puts the tapped point at the middle of the map left above the `half` sheet, or
 * 0 when it is already there or wider screens have no sheet. Pure.
 */
export function aboveSheetPanPx(point: { x: number; y: number }, v: { width: number; height: number }): number {
  if (v.width >= DESKTOP_MIN_WIDTH) return 0;
  const bottom = v.height - sheetHeight(v, "half");
  const margin = 24;
  if (point.y >= SEARCH_BAND_PX + margin && point.y <= bottom - margin) return 0;
  return Math.round(point.y - (SEARCH_BAND_PX + bottom) / 2);
}

export const IN_VIEW_MS = 300;
const LANDMARK_LAYERS = ["landmark-dots", "landmarks", "landmark-line"];

/**
 * The Landmarks_In_View (task 7.14; Req 51): 300 ms after the map settles (a camera stop, or new Map_Data), and when
 * the layers change, the Landmarks
 * rendered in view go to the Panel (the `po:landmarks-in-view` event), nearest the visible-area centre first; a link
 * there opens the Landmark_Card (`po:open-landmark`).
 */
export function attachInView(map: MapLibreMap, controller: MapController): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = "";
  const send = (): void => {
    timer = null;
    const on = controller.getState().toggles.landmarks;
    const r = map.getCanvas().getBoundingClientRect();
    const c = visibleCentre({ width: window.innerWidth, height: window.innerHeight }, window.scrollY);
    const centre = { x: c.x - r.left, y: c.y - r.top };
    const layers = LANDMARK_LAYERS.filter((id) => Boolean(map.getLayer(id)));
    const features: InViewFeature[] = [];
    if (on && layers.length) {
      for (const f of map.queryRenderedFeatures({ layers })) {
        const p = f.properties ?? {};
        const at = f.geometry ? nearestScreenPoint(f.geometry as { type: string; coordinates: unknown }, (ll) => map.project(ll), centre) : null;
        if (at && typeof p.id === "string" && typeof p.name === "string") features.push({ id: p.id, name: p.name, fate: typeof p.fate === "string" ? p.fate : null, ...at });
      }
    }
    const detail = landmarksInView(features, centre, on);
    const key = JSON.stringify(detail);
    if (key === last) return;
    last = key;
    window.dispatchEvent(new CustomEvent(IN_VIEW_EVENT, { detail }));
  };
  const later = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(send, IN_VIEW_MS);
  };
  const open = (e: Event): void => {
    const id = (e as CustomEvent<{ id?: string }>).detail?.id;
    if (typeof id === "string") controller.openCard({ kind: "landmark", id, openedBy: "list" });
  };
  // Every settled render, debounced: a camera stop, and also the landmark Map_Data arriving after the first frame.
  map.on("idle", later);
  window.addEventListener(OPEN_LANDMARK_EVENT, open);
  const off = controller.subscribeTo((s) => s.toggles, later);
  return () => {
    if (timer) clearTimeout(timer);
    map.off("idle", later);
    window.removeEventListener(OPEN_LANDMARK_EVENT, open);
    off();
  };
}

export interface LiveOptions {
  reducedMotion: boolean;
  origin: string;
  tagRoot: HTMLElement | null;
  toneVersion: string;
  year: "1951" | "1924";
  /** The Camera_URL the page loaded with (task 9.13). */
  url?: CameraUrlState;
}

export function attachLive(map: MapLibreMap, controller: MapController, o: LiveOptions): () => void {
  const paintPlace = (): void => {
    const src = map.getSource(PLACE_SOURCE) as GeoJSONSource | undefined;
    void src?.setData(placePinData(controller.getState().card) as Parameters<GeoJSONSource["setData"]>[0]);
  };
  map.on("style.load", paintPlace);
  paintPlace();
  // Keep a point above the half Bottom_Sheet on a phone; instant under reduced motion and on the Map_Exhibition.
  const keepAboveSheet = (point: { x: number; y: number }): void => {
    const c = map.getContainer();
    const dy = aboveSheetPanPx(point, { width: c.clientWidth || window.innerWidth, height: c.clientHeight || window.innerHeight });
    if (dy === 0) return;
    const still = o.reducedMotion || c.closest<HTMLElement>("[data-map-backdrop]")?.dataset.mapBackdrop === "exhibition";
    map.panBy([0, dy], { duration: still ? 0 : 300 });
  };
  const offs = [
    // Tap anything (tasks 7.9, 9.5): a tap opens the Place_Card for that spot.
    attachTap(map, (tap) => {
      // A Landmark_Marker or Landmark_Line under the tap opens its Landmark_Card (Req 49.5: 44 px box on touch, 24 px
      // with a mouse, the line within 12 px); any other spot opens the Place_Card.
      const id = landmarkAt(map, tap.point, tap.touch);
      if (id) controller.openCard({ kind: "landmark", id, openedBy: "tap" });
      else void openPlaceAt(controller, tap.at, { openedBy: "tap" });
      // Keep the tapped spot (the Landmark, or the Place_Pin until its lot is known) above the sheet.
      keepAboveSheet(tap.point);
    }),
    controller.subscribeTo((s) => s.card, paintPlace),
    // The Place_Pin of a tapped lot sits at the lot's centroid, up to 50 m from the tap: once the answer has come, keep
    // that point above the sheet too (a tap 30 px clear of the sheet can put the centroid on its edge).
    controller.subscribeTo((s) => s.card, (card) => {
      if (card.kind !== "place" || card.state !== "lot" || !card.answer?.lot || card.openedBy === "url") return;
      keepAboveSheet(map.project([card.answer.lot.lon, card.answer.lot.lat]));
    }),
    // The Panel learns of cards by an event, so its router needs no controller code in the first-load JS (task 9.5).
    controller.subscribeTo((s) => s.card, (card) => window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: card }))),
    () => map.off("style.load", paintPlace),
    attachExplore(map, controller, { reducedMotion: o.reducedMotion, origin: o.origin, tagRoot: o.tagRoot }),
    attachOriginal(map, controller, { toneVersion: o.toneVersion, year: o.year }),
    attachBase(map, controller, { reducedMotion: o.reducedMotion }),
    attachRegion(map, controller),
    attachInView(map, controller),
    attachUrlSync(map, controller, o.url ?? { camera: null, base: controller.getState().base, card: null }),
    attachRecordHistory(controller),
    // The Year_Switch (Req 22, amended 30 Nov 2026): 1951 or 1924 on the one map; no today map.
    attachYear(map, controller, { toneVersion: o.toneVersion }),
  ];
  return () => offs.forEach((off) => off());
}
