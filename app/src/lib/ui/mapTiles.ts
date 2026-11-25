// Loads Map_Tiles on demand (Req 13.4, 27.6): the manifest once, then only the tile of each shown ED. Tile files are
// immutable (their name holds a content hash), so a loaded tile is kept for the life of the page. The manifest is
// cached for the page too; a failed load is forgotten so that the next attempt asks again.
import { parseTile, type MapTile } from "./mapGeometry";

export const MANIFEST_URL = "/map/manifest.json";

export type MapFetch = (url: string) => Promise<Response>;

const defaultFetch: MapFetch = (url) => fetch(url);

let manifestLoad: Promise<Record<string, string>> | null = null;
const tileLoads = new Map<string, Promise<MapTile>>();

/** For tests: forget everything that was loaded. */
export function resetMapCache(): void {
  manifestLoad = null;
  tileLoads.clear();
}

async function getJson(fetchFn: MapFetch, url: string): Promise<unknown> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

function loadManifest(fetchFn: MapFetch): Promise<Record<string, string>> {
  if (manifestLoad !== null) return manifestLoad;
  const p = getJson(fetchFn, MANIFEST_URL).then((raw) => {
    if (typeof raw !== "object" || raw === null) throw new Error("bad manifest");
    return raw as Record<string, string>;
  });
  manifestLoad = p;
  p.catch(() => {
    if (manifestLoad === p) manifestLoad = null;
  });
  return p;
}

/** The tile of one ED. Rejects when the ED has no tile, or the request or the file is bad. */
export async function loadTile(ed: string, fetchFn: MapFetch = defaultFetch): Promise<MapTile> {
  const manifest = await loadManifest(fetchFn);
  const file = Object.prototype.hasOwnProperty.call(manifest, ed) ? manifest[ed] : undefined;
  if (typeof file !== "string" || !/^[0-9A-Za-z-]+\.[0-9a-f]+\.json$/.test(file)) throw new Error(`no map tile for ${ed}`);
  let p = tileLoads.get(file);
  if (p === undefined) {
    const load = getJson(fetchFn, `/map/${file}`).then((raw) => {
      const tile = parseTile(raw);
      if (tile === null) throw new Error(`bad map tile ${file}`);
      return tile;
    });
    p = load;
    tileLoads.set(file, load);
    load.catch(() => {
      if (tileLoads.get(file) === load) tileLoads.delete(file);
    });
  }
  return p;
}
