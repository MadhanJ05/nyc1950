// The Map_View region's name and hidden description (nyc-map task 16.1; Req 27.2; design section 12). Pure.
//
//   regionName({ eds: ["31-533"], yearView: "1951", base: "photo" })        -> "Aerial map of district 31-533, 1951 and 2024"
//   regionName({ eds: [], yearView: "today", base: "photo" })               -> "Aerial map of Manhattan, 2024"
//   regionName({ eds: [], yearView: "1951", base: "map", place: "San Juan Hill" }) -> "Drawn map of San Juan Hill, 1950"
//   regionDescription(toggles, 3) -> "Layers on: 1950 districts, landmarks, street names, neighbourhoods. 3 landmarks in view."
//
// The description is never the only place a 1950 street name is given: it names layers, not streets (Req 27.2).

import type { LayerToggles, MapBase, MapState } from "./controller";

const YEARS: Readonly<Record<MapState["yearView"], string>> = { "1951": "1951 and 2024", "1924": "1924 and 2024", today: "2024" };

/** "district 31-533", "districts 31-549 and 31-551", "4 districts", or "Manhattan". */
export function regionPlace(eds: readonly string[]): string {
  if (eds.length === 0) return "Manhattan";
  if (eds.length === 1) return `district ${eds[0]}`;
  if (eds.length === 2) return `districts ${eds[0]} and ${eds[1]}`;
  return `${eds.length} districts`;
}

export function regionName(s: { eds: readonly string[]; yearView: MapState["yearView"]; base: MapBase; place?: string }): string {
  const place = s.place ?? regionPlace(s.eds);
  return s.base === "map" ? `Drawn map of ${place}, 1950` : `Aerial map of ${place}, ${YEARS[s.yearView]}`;
}

const LAYER_NAMES: readonly [keyof LayerToggles, string][] = [
  ["districts", "1950 districts"],
  ["landmarks", "landmarks"],
  ["streets", "street names"],
  ["neighbourhoods", "neighbourhoods"],
];

export function regionDescription(toggles: LayerToggles, landmarksInView: number): string {
  const on = LAYER_NAMES.filter(([k]) => toggles[k]).map(([, n]) => n);
  const layers = on.length ? `Layers on: ${on.join(", ")}.` : "No layers on.";
  if (!toggles.landmarks) return layers;
  return `${layers} ${landmarksInView === 1 ? "1 landmark" : `${landmarksInView} landmarks`} in view.`;
}
