import "server-only";
import { exhibitionMarkers, markerKey, type ExhibitionMarker, type MarkerIndex } from "@/lib/map/exhibitionMarkers";
import { pinOf } from "@/lib/map/searchOnMap";
import type { GeocodeCache } from "@/lib/resolver/geocodeCache";
import { resolve, type ResolverDeps } from "@/lib/resolver/resolve";

/** A geocoder that is never called: the Map_Exhibition makes no network request (Req 24.8). */
const noGeocoder: ResolverDeps["fetchGeocode"] = () => Promise.reject(new Error("no geocoder on the Map_Exhibition"));

/**
 * The cache the positions are read through: a cached entry as it is; a miss read as a geocoder answer with no match,
 * so the resolver gives its offline Position_Estimate (the Block_Rule segment of a street that no longer exists) or
 * no position, and never calls the geocoder. Nothing is written.
 */
export function offlineCache(cache: GeocodeCache): GeocodeCache {
  return {
    get: async (key) => (await cache.get(key).catch(() => null)) ?? { kind: "geographies", v: 1, request: { street: "", city: null, state: "NY", zip: null }, matches: [] },
    put: async () => {},
  };
}

/**
 * The Exhibition_Markers of a Street_Index (nyc-map task 15.2; Req 24.5): each house's position from the Geocode_Cache,
 * else the resolver's offline Position_Estimate, else none. No house, no resolver call.
 */
export async function exhibitionMarkersFor(index: MarkerIndex, deps: Omit<ResolverDeps, "fetchGeocode">): Promise<ExhibitionMarker[]> {
  const positions = new Map<string, [number, number]>();
  const resolverDeps: ResolverDeps = { ...deps, cache: offlineCache(deps.cache), fetchGeocode: noGeocoder };
  for (const s of index.streets) {
    for (const h of s.houses) {
      const r = await resolve({ address: `${h.house} ${s.street}`, city: "Manhattan" }, resolverDeps).catch(() => null);
      const pin = r ? pinOf(r) : null;
      if (pin) positions.set(markerKey(h.house, s.street), [pin.lon, pin.lat]);
    }
  }
  return exhibitionMarkers(index, positions);
}
