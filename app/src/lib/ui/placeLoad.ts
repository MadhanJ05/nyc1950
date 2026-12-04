// Loads the Place_Index (nyc-map Req 68) from the map's own Map_Data files: Landmarks, labels and Place_Labels, by
// their hashed names in lib/map/dataManifest.json. They are the files the map draws, so the browser usually has them
// already. Imported on demand by the Combobox (never in Map_Home's first-load JS). Nothing typed is sent anywhere.

import manifest from "../map/dataManifest.json";
import { buildPlaceIndex, type PlaceIndex } from "./placeSuggest";

let loading: Promise<PlaceIndex> | null = null;

async function getJson(f: typeof fetch, file: unknown): Promise<unknown> {
  if (typeof file !== "string" || !/^[a-z]+\.[0-9a-f]{8}\.json$/.test(file)) throw new Error("bad map-data name");
  const res = await f(`/map-data/${file}`, { credentials: "omit" });
  if (!res.ok) throw new Error(`/map-data/${file}: HTTP ${res.status}`);
  return res.json();
}

/** The Place_Index, loaded once per page; a failure is forgotten so the next focus tries again. */
export function loadPlaceIndex(f: typeof fetch = (...a) => fetch(...a)): Promise<PlaceIndex> {
  if (!loading) {
    const m = manifest as Record<string, unknown>;
    loading = Promise.all([getJson(f, m.landmarks), getJson(f, m.names), getJson(f, m.places)]).then(
      ([l, n, p]) => buildPlaceIndex(l as never, n as never, p as never),
      (e: unknown) => {
        loading = null;
        throw e;
      },
    );
  }
  return loading;
}

/** For tests: forget the loaded index. */
export function resetPlaceIndex(): void {
  loading = null;
}
