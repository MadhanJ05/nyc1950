// Tile_Proxy request validation (nyc-map Req 8.1, 8.2, 8.3; design section 2 and Data Models).
//
// Pure: no I/O, no fetch, no sharp. The route calls this first and answers every reject with HTTP 404
// `{"error":"not_found"}` before any upstream request.
//
// Checks, in order:
//   1. layer is an Aerial_Layer (`1951`, `1924`, `today`)            -> else `bad_layer`
//   2. z, x, y are Canonical_Integers, z in the Proxied_Zoom_Range,
//      x and y in 0 to 2^z - 1                                          -> else `bad_coord`
//   3. every query key is `v`                                          -> else `bad_query`
//   4. the tile extent intersects the Manhattan_Tile_Bounds            -> else `out_of_bounds`

import { intersectsBounds, PROXIED_ZOOM, tileExtent } from "./bounds";

export { MANHATTAN_TILE_BOUNDS, PROXIED_ZOOM, tileExtent } from "./bounds";

export type AerialLayer = "1951" | "1924" | "today";

export const AERIAL_LAYERS: readonly AerialLayer[] = ["1951", "1924", "today"];

export interface TileAddress {
  layer: AerialLayer;
  z: number;
  x: number;
  y: number;
}

export type TileReject =
  | { ok: false; reason: "bad_layer" | "bad_coord" | "bad_query"; http: 404 }
  | { ok: false; reason: "out_of_bounds"; http: 404 };

export type TileValidation = { ok: true; addr: TileAddress } | TileReject;

/** Canonical_Integer: digits 0-9 only, no sign, no leading zero except `0` itself, at most 6 digits. */
export const CANONICAL_INTEGER = /^(0|[1-9][0-9]{0,5})$/;

/** The only query key the Tile_Proxy accepts. */
export const ALLOWED_QUERY_KEY = "v";

function isAerialLayer(s: string): s is AerialLayer {
  return (AERIAL_LAYERS as readonly string[]).includes(s);
}

function parseCanonical(s: string): number | null {
  return typeof s === "string" && CANONICAL_INTEGER.test(s) ? Number(s) : null;
}

export function validateTileRequest(raw: {
  layer: string;
  z: string;
  x: string;
  y: string;
  searchKeys: string[];
}): TileValidation {
  const { layer } = raw;
  if (!isAerialLayer(layer)) return { ok: false, reason: "bad_layer", http: 404 };

  const z = parseCanonical(raw.z);
  const x = parseCanonical(raw.x);
  const y = parseCanonical(raw.y);
  if (z === null || x === null || y === null) return { ok: false, reason: "bad_coord", http: 404 };
  if (z < PROXIED_ZOOM.min || z > PROXIED_ZOOM.max) return { ok: false, reason: "bad_coord", http: 404 };
  const max = 2 ** z - 1;
  if (x > max || y > max) return { ok: false, reason: "bad_coord", http: 404 };

  if (!raw.searchKeys.every((k) => k === ALLOWED_QUERY_KEY)) return { ok: false, reason: "bad_query", http: 404 };

  if (!intersectsBounds(tileExtent(z, x, y))) return { ok: false, reason: "out_of_bounds", http: 404 };

  return { ok: true, addr: { layer, z, x, y } };
}
