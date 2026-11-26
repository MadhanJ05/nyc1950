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

export interface LiveOptions {
  reducedMotion: boolean;
  origin: string;
  tagRoot: HTMLElement | null;
  toneVersion: string;
  year: "1951" | "1924";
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
    attachTap(map, (at) => void openPlaceAt(controller, at, { openedBy: "tap" })),
    controller.subscribeTo((s) => s.card, paintPlace),
    // The Panel learns of cards by an event, so its router needs no controller code in the first-load JS (task 9.5).
    controller.subscribeTo((s) => s.card, (card) => window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: card }))),
    () => map.off("style.load", paintPlace),
    attachExplore(map, controller, { reducedMotion: o.reducedMotion, origin: o.origin, tagRoot: o.tagRoot }),
    attachOriginal(map, controller, { toneVersion: o.toneVersion, year: o.year }),
    attachBase(map, controller, { reducedMotion: o.reducedMotion }),
  ];
  return () => offs.forEach((off) => off());
}
