// The live-map behaviours attached after the map is created (nyc-map tasks 6.13, 6.15, 6A.10, 6B.5): the explore layers
// and the Map_Data gate, "Show original", and the Base. A separate chunk, imported by the MapIsland once the map exists,
// so the Map_Chunk itself stays within its 300 KB (Req 29.7). The style the map is created with already holds every
// layer in the right Base, so nothing is drawn wrong while this loads. Only types come from maplibre-gl.

import type { Map as MapLibreMap } from "maplibre-gl";
import { attachBase } from "./base";
import type { MapController } from "./controller";
import { attachExplore } from "./explore";
import { attachOriginal } from "./original";

export interface LiveOptions {
  reducedMotion: boolean;
  origin: string;
  tagRoot: HTMLElement | null;
  toneVersion: string;
  year: "1951" | "1924";
}

export function attachLive(map: MapLibreMap, controller: MapController, o: LiveOptions): () => void {
  const offs = [
    attachExplore(map, controller, { reducedMotion: o.reducedMotion, origin: o.origin, tagRoot: o.tagRoot }),
    attachOriginal(map, controller, { toneVersion: o.toneVersion, year: o.year }),
    attachBase(map, controller, { reducedMotion: o.reducedMotion }),
  ];
  return () => offs.forEach((off) => off());
}
