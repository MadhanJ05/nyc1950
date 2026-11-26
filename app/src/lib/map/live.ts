// The live-map behaviours attached after the map is created (nyc-map tasks 6.13, 6.15, 6A.10, 6B.5): the explore layers
// and the Map_Data gate, "Show original", and the Base. A separate chunk, imported by the MapIsland once the map exists,
// so the Map_Chunk itself stays within its 300 KB (Req 29.7). The style the map is created with already holds every
// layer in the right Base, so nothing is drawn wrong while this loads. Only types come from maplibre-gl.

import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { attachBase } from "./base";
import type { Card, MapController } from "./controller";
import { attachExplore } from "./explore";
import { PLACE_SOURCE } from "./layers";
import { attachOriginal } from "./original";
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

export interface LiveOptions {
  reducedMotion: boolean;
  origin: string;
  tagRoot: HTMLElement | null;
  toneVersion: string;
  year: "1951" | "1924";
  /** Then and now (task 13.3): the today map's container and the MapLibre constructor. */
  today?: Pick<TodayOptions, "container" | "createMap">;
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
    }),
    controller.subscribeTo((s) => s.card, paintPlace),
    // The Panel learns of cards by an event, so its router needs no controller code in the first-load JS (task 9.5).
    controller.subscribeTo((s) => s.card, (card) => window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: card }))),
    () => map.off("style.load", paintPlace),
    attachExplore(map, controller, { reducedMotion: o.reducedMotion, origin: o.origin, tagRoot: o.tagRoot }),
    attachOriginal(map, controller, { toneVersion: o.toneVersion, year: o.year }),
    attachBase(map, controller, { reducedMotion: o.reducedMotion }),
    o.today
      ? attachToday(map, controller, { ...o.today, toneVersion: o.toneVersion, reducedMotion: o.reducedMotion, origin: o.origin })
      : () => {},
  ];
  return () => offs.forEach((off) => off());
}
