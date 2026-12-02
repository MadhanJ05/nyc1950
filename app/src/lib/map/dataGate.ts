// The Map_Data gate (nyc-map task 6.13; Req 39.4, 54.2, 37.7; design section 15).
//
// Pure: which committed Map_Data files the island asks for now. Nothing is requested before the first live frame or for
// a layer that is off; each file is requested once, when the camera first reaches its zoom. The island calls
// `filesToRequest` on `moveend` and on a Layers_Control change, then sets each returned set's GeoJSON source to its URL
// (`setData(url)`), so the file is fetched and parsed in the Map_Engine worker, never on the main thread.

import type { LayerToggles } from "./controller";

/** The Map_Data sets the island can load (dataManifest.json keys), in request order. */
// `names`, `places` and `numbers`: the Label_Hierarchy (nyc-map task 26, Req 64).
export const MAP_DATA_SETS = ["basemap", "names", "landmarks", "avenues", "districts", "vanished", "streets", "places", "numbers"] as const;
export type MapDataSet = (typeof MAP_DATA_SETS)[number];

/** The zoom at which each set is first requested (design section 15: Landmark_Set 11, Avenue_Label_Set 13, ...). */
export const FIRST_ZOOM: Readonly<Record<MapDataSet, number>> = Object.freeze({
  basemap: 11,
  names: 0,
  landmarks: 11,
  avenues: 13,
  districts: 13.5,
  vanished: 14,
  streets: 14.5,
  places: 14.5,
  numbers: 17,
});

/**
 * While the Base is Map (Req 58.5, design 24.3) the Drawn_Map needs its land and water at once and draws its streets
 * from the Street_Label_Set, so those come at the first frame; the label zooms of the Avenue_Label_Set stay.
 */
export const MAP_BASE_FIRST_ZOOM: Readonly<Record<MapDataSet, number>> = Object.freeze({
  ...FIRST_ZOOM,
  // 0 since 1 Dec 2026 (was 11): the camera can zoom out to the whole city (8.5 and up), and the Map Base's first frame
  // waits for the Basemap_Set, so it is asked for at any zoom (nyc-map task 25).
  basemap: 0,
  avenues: 11,
  streets: 11,
});

/** The GeoJSON source each set feeds (lib/map/layers.ts). */
export const MAP_DATA_SOURCE: Readonly<Record<MapDataSet, string>> = Object.freeze({
  basemap: "map-basemap",
  names: "map-names",
  places: "map-places",
  numbers: "map-numbers",
  landmarks: "map-landmarks",
  avenues: "map-avenues",
  districts: "map-districts",
  vanished: "map-vanished",
  streets: "map-streets",
});

/** Whether the Layers_Control has a set's layer on. The Landmark_Set feeds both "Landmarks" and "Neighbourhoods". */
export function setIsOn(set: MapDataSet, t: LayerToggles, base: "photo" | "map" = "photo"): boolean {
  switch (set) {
    case "basemap":
      return base === "map";
    case "landmarks":
      return t.landmarks || t.neighbourhoods;
    case "names":
      return t.neighbourhoods;
    case "places":
      return t.landmarks;
    case "districts":
      return t.districts;
    case "streets":
    case "avenues":
      // The Drawn_Map draws its streets from these sets whether or not "Street names" is on.
      return t.streets || base === "map";
    default:
      return t.streets;
  }
}

/** The Layers_Control toggle whose health a set's failure marks `unavailable`. */
export const HEALTH_KEY: Readonly<Record<MapDataSet, keyof LayerToggles>> = Object.freeze({
  basemap: "streets",
  names: "neighbourhoods",
  places: "landmarks",
  numbers: "streets",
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
  /** The Base (Req 60); default Photo. */
  base?: "photo" | "map";
}

/** The sets to request now, in MAP_DATA_SETS order. */
export function filesToRequest({ firstFrame, zoom, toggles, requested, available, base = "photo" }: GateInput): MapDataSet[] {
  if (!firstFrame || !Number.isFinite(zoom)) return [];
  const first = base === "map" ? MAP_BASE_FIRST_ZOOM : FIRST_ZOOM;
  return MAP_DATA_SETS.filter((s) => available.has(s) && !requested.has(s) && setIsOn(s, toggles, base) && zoom >= first[s]);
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
