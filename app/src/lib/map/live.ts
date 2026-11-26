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
import { attachUrlSync } from "./urlSync";
import { CARD_EVENT, openPlaceAt } from "./place";
import { attachTap } from "./tap";
import { attachToday, type TodayOptions } from "./today";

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
    const name = regionName({ eds: s.overlay.districts.map((d) => d.ed), yearView: s.yearView, base: s.base, place });
    if (region.getAttribute("aria-label") !== name) region.setAttribute("aria-label", name);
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
    controller.subscribeTo((s) => s.yearView, paint),
    controller.subscribeTo((s) => s.base, paint),
    controller.subscribeTo((s) => s.toggles, () => map.once("idle", count)),
  ];
  paint();
  return () => {
    map.off("moveend", count);
    offs.forEach((off) => off());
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

export interface LiveOptions {
  reducedMotion: boolean;
  origin: string;
  tagRoot: HTMLElement | null;
  toneVersion: string;
  year: "1951" | "1924";
  /** Then and now (task 13.3): the today map's container and the MapLibre constructor. */
  today?: Pick<TodayOptions, "container" | "createMap">;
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
  const offs = [
    // Tap anything (tasks 7.9, 9.5): a tap opens the Place_Card for that spot.
    attachTap(map, (tap) => {
      // A Landmark_Marker or Landmark_Line under the tap opens its Landmark_Card (Req 49.5: 44 px box on touch, 24 px
      // with a mouse, the line within 12 px); any other spot opens the Place_Card.
      const id = landmarkAt(map, tap.point, tap.touch);
      if (id) controller.openCard({ kind: "landmark", id, openedBy: "tap" });
      else void openPlaceAt(controller, tap.at, { openedBy: "tap" });
      // Keep the Place_Pin or the Landmark above the sheet; instant under reduced motion and on the Map_Exhibition.
      const c = map.getContainer();
      const dy = aboveSheetPanPx(tap.point, { width: c.clientWidth || window.innerWidth, height: c.clientHeight || window.innerHeight });
      if (dy !== 0) {
        const still = o.reducedMotion || c.closest<HTMLElement>("[data-map-backdrop]")?.dataset.mapBackdrop === "exhibition";
        map.panBy([0, dy], { duration: still ? 0 : 300 });
      }
    }),
    controller.subscribeTo((s) => s.card, paintPlace),
    // The Panel learns of cards by an event, so its router needs no controller code in the first-load JS (task 9.5).
    controller.subscribeTo((s) => s.card, (card) => window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: card }))),
    () => map.off("style.load", paintPlace),
    attachExplore(map, controller, { reducedMotion: o.reducedMotion, origin: o.origin, tagRoot: o.tagRoot }),
    attachOriginal(map, controller, { toneVersion: o.toneVersion, year: o.year }),
    attachBase(map, controller, { reducedMotion: o.reducedMotion }),
    attachRegion(map, controller),
    attachUrlSync(map, controller, o.url ?? { camera: null, base: controller.getState().base, card: null }),
    o.today
      ? attachToday(map, controller, { ...o.today, toneVersion: o.toneVersion, reducedMotion: o.reducedMotion, origin: o.origin })
      : () => {},
  ];
  return () => offs.forEach((off) => off());
}
