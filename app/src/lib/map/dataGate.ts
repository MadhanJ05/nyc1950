// The Map_Data gate (nyc-map task 6.13; Req 39.4, 54.2, 37.7; design section 15).
//
// Pure: which committed Map_Data files the island asks for now. Nothing is requested before the first live frame or for
// a layer that is off; each file is requested once, when the camera first reaches its zoom. The island calls
// `filesToRequest` on `moveend` and on a Layers_Control change, then sets each returned set's GeoJSON source to its URL
// (`setData(url)`), so the file is fetched and parsed in the Map_Engine worker, never on the main thread.

import type { LayerToggles } from "./controller";

/** The Map_Data sets the island can load (dataManifest.json keys), in request order. */
export const MAP_DATA_SETS = ["landmarks", "avenues", "districts", "vanished", "streets"] as const;
export type MapDataSet = (typeof MAP_DATA_SETS)[number];

/** The zoom at which each set is first requested (design section 15: Landmark_Set 11, Avenue_Label_Set 13, ...). */
export const FIRST_ZOOM: Readonly<Record<MapDataSet, number>> = Object.freeze({
  landmarks: 11,
  avenues: 13,
  districts: 13.5,
  vanished: 14,
  streets: 14.5,
});

/** The GeoJSON source each set feeds (lib/map/layers.ts). */
export const MAP_DATA_SOURCE: Readonly<Record<MapDataSet, string>> = Object.freeze({
  landmarks: "map-landmarks",
  avenues: "map-avenues",
  districts: "map-districts",
  vanished: "map-vanished",
  streets: "map-streets",
});

/** Whether the Layers_Control has a set's layer on. The Landmark_Set feeds both "Landmarks" and "Neighbourhoods". */
export function setIsOn(set: MapDataSet, t: LayerToggles): boolean {
  switch (set) {
    case "landmarks":
      return t.landmarks || t.neighbourhoods;
    case "districts":
      return t.districts;
    default:
      return t.streets;
  }
}

/** The Layers_Control toggle whose health a set's failure marks `unavailable`. */
export const HEALTH_KEY: Readonly<Record<MapDataSet, keyof LayerToggles>> = Object.freeze({
  landmarks: "landmarks",
  avenues: "streets",
  districts: "districts",
  vanished: "streets",
  streets: "streets",
});

export interface GateInput {
  firstFrame: boolean;
  zoom: number;
  toggles: LayerToggles;
  /** Sets already requested this page load. */
  requested: ReadonlySet<MapDataSet>;
  /** Sets that have a committed file (dataManifest.json); the others are never requested. */
  available: ReadonlySet<MapDataSet>;
}

/** The sets to request now, in MAP_DATA_SETS order. */
export function filesToRequest({ firstFrame, zoom, toggles, requested, available }: GateInput): MapDataSet[] {
  if (!firstFrame || !Number.isFinite(zoom)) return [];
  return MAP_DATA_SETS.filter(
    (s) => available.has(s) && !requested.has(s) && setIsOn(s, toggles) && zoom >= FIRST_ZOOM[s],
  );
}

const FILE = /^[a-z_-]+\.[0-9a-f]{8}\.json$/;

/** The sets the manifest names with a well-formed hashed file name. */
export function availableSets(manifest: unknown): Set<MapDataSet> {
  const m = (manifest && typeof manifest === "object" ? manifest : {}) as Record<string, unknown>;
  return new Set(MAP_DATA_SETS.filter((s) => typeof m[s] === "string" && FILE.test(m[s] as string)));
}

/** The own-origin URL of a set's committed file. Absolute, because the Map_Engine worker resolves it outside the page. */
export function mapDataUrl(set: MapDataSet, manifest: Record<string, unknown>, origin: string): string {
  const file = manifest[set];
  if (typeof file !== "string" || !FILE.test(file)) throw new Error(`mapDataUrl: no file for ${set}`);
  return `${origin}/map-data/${file}`;
}
