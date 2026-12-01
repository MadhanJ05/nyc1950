// One MissingStyleImageResolver per map, shared by the island and the explore chunk (nyc-map task 25). Only types come
// from maplibre-gl.
//
// MapLibre 6 fires `styleimagemissing` only after it has built the image response for a layout, so an image added in
// that event's handler misses the layout that asked for it (the console showed `Image "lm-…" could not be loaded` for
// every Map_Icon at style load) and is drawn one layout later. A resolver runs before the response is built. MapLibre
// keeps one resolver per map, so each part registers its own function here and one resolver calls them all.

import type { Map as MapLibreMap } from "maplibre-gl";

export type ImageResolverFn = (id: string) => void;

const registry = new WeakMap<MapLibreMap, Set<ImageResolverFn>>();

/** Registers `fn` for the map's missing images; returns the function that removes it again. */
export function addImageResolver(map: MapLibreMap, fn: ImageResolverFn): () => void {
  let set = registry.get(map);
  if (!set) {
    const fns = new Set<ImageResolverFn>();
    set = fns;
    registry.set(map, fns);
    // A test double without the method keeps the `styleimagemissing` handlers alone.
    if (typeof (map as { setMissingStyleImageResolver?: unknown }).setMissingStyleImageResolver === "function") {
      map.setMissingStyleImageResolver((id) => {
        for (const f of fns) f(id);
      });
    }
  }
  set.add(fn);
  return () => {
    set.delete(fn);
  };
}
