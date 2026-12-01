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
//   4. the tile extent intersects the City_Tile_Bounds                 -> else `out_of_bounds`
//      (the Manhattan_Tile_Bounds until 1 Dec 2026; nyc-map task 25: the 1951 aerial covers the whole city)

import { CITY_TILE_BOUNDS, intersectsBounds, MANHATTAN_TILE_BOUNDS as MANHATTAN_TILE_BOUNDS_LOCAL, PROXIED_ZOOM, tileExtent } from "./bounds";

export { CITY_TILE_BOUNDS, MANHATTAN_TILE_BOUNDS, PROXIED_ZOOM, tileExtent } from "./bounds";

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

/** The tone of a served tile: the Tone_Map, or the Original_View of a historic layer (`tone=original`, Req 57.2). */
export type TileTone = "colour" | "original";
export type TileValidation = { ok: true; addr: TileAddress; tone: TileTone } | TileReject;

/** Canonical_Integer: digits 0-9 only, no sign, no leading zero except `0` itself, at most 6 digits. */
export const CANONICAL_INTEGER = /^(0|[1-9][0-9]{0,5})$/;

/** The query keys the Tile_Proxy accepts: the Tone_Version `v`, and `tone` (only `original`, historic layers only). */
export const ALLOWED_QUERY_KEY = "v";
export const TONE_QUERY_KEY = "tone";
export const ORIGINAL_TONE = "original";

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
  /** Every value of the `tone` query key, in order (absent: none). */
  toneValues?: string[];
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

  if (!raw.searchKeys.every((k) => k === ALLOWED_QUERY_KEY || k === TONE_QUERY_KEY)) {
    return { ok: false, reason: "bad_query", http: 404 };
  }
  const tones = raw.toneValues ?? [];
  const toneKeys = raw.searchKeys.filter((k) => k === TONE_QUERY_KEY).length;
  if (toneKeys > 0 && (toneKeys !== 1 || tones.length !== 1 || tones[0] !== ORIGINAL_TONE || layer === "today")) {
    return { ok: false, reason: "bad_query", http: 404 };
  }

  if (!intersectsBounds(tileExtent(z, x, y), CITY_TILE_BOUNDS)) return { ok: false, reason: "out_of_bounds", http: 404 };

  return { ok: true, addr: { layer, z, x, y }, tone: toneKeys ? "original" : "colour" };
}

/**
 * True for a tile no survey of its layer photographed, which the Tile_Proxy answers with the `--ink` ground and no
 * upstream request (nyc-map task 25): a `1924` tile wholly outside the Manhattan_Tile_Bounds (the 1924 survey is drawn
 * for Manhattan only, the owner's choice of 1 Dec 2026). Every `1951` tile in the City_Tile_Bounds is fetched.
 */
export function outsideSurvey(addr: TileAddress): boolean {
  return addr.layer === "1924" && !intersectsBounds(tileExtent(addr.z, addr.x, addr.y), MANHATTAN_TILE_BOUNDS_LOCAL);
}
