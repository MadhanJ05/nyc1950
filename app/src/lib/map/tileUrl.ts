// Tile URLs of the Map_Engine and the Fallback_Tile share (nyc-map Req 7.2, 7.6, 9.8, 14.4; design sections 1 and 11).
//
// Pure: no I/O, no DOM and no MapLibre import, so the style builder, the `po-tile` protocol handler (lib/map/protocol.ts,
// the only module that registers it with MapLibre) and the unit tests share it without loading maplibre-gl.
//
// The raster sources request `po-tile:///api/tiles/<layer>/{z}/{x}/{y}?v=<Tone_Version>`. The protocol handler maps that
// URL to the same path on our own origin, reads `X-Tile-Fallback` and feeds the result to `fallbackShare`. Anything that
// does not match the exact Tile_Proxy shape maps to null, so the handler never requests another path or host (Req 7.2).

import type { AerialLayer } from "../tiles/validate";

/** The aerials the map requests: the Then_Layers only (the `today` aerial left the map on 30 Nov 2026, nyc-map task 22). */
export type MapAerial = Exclude<AerialLayer, "today">;

/** The custom protocol of the raster sources (registered by lib/map/protocol.ts). */
export const PO_TILE_PROTOCOL = "po-tile";

/** The Tile_Proxy path on our own origin. */
export const TILE_PROXY_PATH = "/api/tiles/";

/** The response header the Tile_Proxy sets on a Fallback_Tile (design section 2). */
export const TILE_FALLBACK_HEADER = "X-Tile-Fallback";

/** The Map_Notice shows when the Fallback_Tile share of the current view is at least this (Req 14.4). */
export const FALLBACK_NOTICE_SHARE = 0.5;

const TONE_VERSION = /^[0-9a-f]{8}$/;

/** One raster tile of one Aerial_Layer, in XYZ (y counted from the top), as MapLibre requests it. */
export interface TileRef {
  layer: MapAerial;
  z: number;
  x: number;
  y: number;
}

/** The tile URL template of a raster source: own-origin Tile_Proxy path behind the `po-tile` protocol, with `v` (Req 9.8). */
export function tileTemplate(layer: MapAerial, toneVersion: string, tone: "colour" | "original" = "colour"): string {
  if (!TONE_VERSION.test(toneVersion)) throw new Error(`tileTemplate: Tone_Version must be 8 hex digits, got ${JSON.stringify(toneVersion)}`);
  if (layer !== "1951" && layer !== "1924") throw new Error(`tileTemplate: the map draws 1951 or 1924, got ${JSON.stringify(layer)}`);
  const extra = tone === "original" ? "&tone=original" : "";
  return `${PO_TILE_PROTOCOL}://${TILE_PROXY_PATH}${layer}/{z}/{x}/{y}?v=${toneVersion}${extra}`;
}

// Same integer shape as the Tile_Proxy's Canonical_Integer (lib/tiles/validate.ts); the proxy still validates ranges.
const PO_TILE_URL = /^po-tile:\/\/(\/api\/tiles\/(1951|1924)\/(0|[1-9][0-9]?)\/(0|[1-9][0-9]{0,5})\/(0|[1-9][0-9]{0,5})\?v=[0-9a-f]{8}(?:&tone=original)?)$/;

/**
 * Maps a `po-tile:///api/tiles/...` URL to its own-origin path (`/api/tiles/...?v=...`) and tile, or null when the URL is
 * not exactly that shape (another scheme, host, path, query key or a non-canonical integer).
 */
export function poTileRequest(url: string): { path: string; tile: TileRef } | null {
  const m = PO_TILE_URL.exec(url);
  if (!m) return null;
  return { path: m[1], tile: { layer: m[2] as MapAerial, z: Number(m[3]), x: Number(m[4]), y: Number(m[5]) } };
}

/** True when a Tile_Proxy response is a Fallback_Tile (`X-Tile-Fallback: 1`). */
export function isFallbackResponse(headers: { get(name: string): string | null }): boolean {
  return headers.get(TILE_FALLBACK_HEADER) === "1";
}

/** Stable key of a tile, for counting each tile of a view once. */
export const tileKey = (t: TileRef): string => `${t.layer}/${t.z}/${t.x}/${t.y}`;

/** The share (0 to 1) of the given tiles that are Fallback_Tiles; 0 when there are none. */
export function fallbackShare(tiles: Iterable<{ fallback: boolean }>): number {
  let n = 0;
  let f = 0;
  for (const t of tiles) {
    n++;
    if (t.fallback) f++;
  }
  return n === 0 ? 0 : f / n;
}

/** Whether the Fallback Map_Notice shows for a share: at half or more, hidden again below half (Req 14.4). */
export const fallbackNoticeShown = (share: number): boolean => share >= FALLBACK_NOTICE_SHARE;
