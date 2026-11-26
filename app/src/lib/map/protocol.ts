// The `po-tile` protocol of the raster sources (nyc-map Req 7.2, 9.8, 14.4; design sections 1 and 11).
//
// Imports maplibre-gl, so only the map-island chunk may import this module; nothing on a route's first load does
// (Req 7.4; task 5.7's Budget_Check enforces it). The pure parts (URL mapping, fallbackShare) live in lib/map/tileUrl.ts.
//
// For every raster tile MapLibre requests, the handler maps `po-tile:///api/tiles/...` to the same path on our own
// origin (a relative fetch from the page, so no other host can be reached), passes MapLibre's AbortController signal to
// the fetch, reads `X-Tile-Fallback`, tells every listener whether the tile was a Fallback_Tile, and returns the encoded
// bytes, which MapLibre decodes. A URL of any other shape is refused with no request.

import { addProtocol } from "maplibre-gl";
import { isFallbackResponse, PO_TILE_PROTOCOL, poTileRequest, type TileRef } from "./tileUrl";

export interface TileLoad {
  tile: TileRef;
  /** True for a Fallback_Tile (`X-Tile-Fallback: 1`) and for a failed request. */
  fallback: boolean;
}

type Listener = (load: TileLoad) => void;
const listeners = new Set<Listener>();
let registered = false;

function emit(load: TileLoad): void {
  for (const l of listeners) l(load);
}

const isAbort = (e: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (e instanceof Error && e.name === "AbortError");

/**
 * Registers the `po-tile` protocol once per page (MapLibre's protocol table is global, shared by both maps) and adds a
 * listener for tile loads. Returns a function that removes the listener. A cancelled request reports nothing.
 */
export function registerTileProtocol(listener?: Listener): () => void {
  if (listener) listeners.add(listener);
  if (!registered) {
    registered = true;
    addProtocol(PO_TILE_PROTOCOL, async (params, abortController) => {
      const req = poTileRequest(params.url);
      if (!req) throw new Error("po-tile: refused URL");
      const { signal } = abortController;
      let res: Response;
      try {
        res = await fetch(req.path, { signal, credentials: "same-origin" });
      } catch (e) {
        if (!isAbort(e, signal)) emit({ tile: req.tile, fallback: true });
        throw e;
      }
      if (!res.ok) {
        emit({ tile: req.tile, fallback: true });
        throw new Error(`po-tile: HTTP ${res.status}`);
      }
      const data = await res.arrayBuffer();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      emit({ tile: req.tile, fallback: isFallbackResponse(res.headers) });
      return { data, cacheControl: res.headers.get("Cache-Control"), expires: res.headers.get("Expires") };
    });
  }
  return () => {
    if (listener) listeners.delete(listener);
  };
}
