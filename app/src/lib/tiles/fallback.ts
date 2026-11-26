// Fallback_Tile (nyc-map Req 10.1 to 10.5, 11.2; design section 2 "Fallback_Tile" and its failure table).
//
// A fully transparent 256 x 256 RGBA PNG that the Tile_Proxy returns, with HTTP 200 and `X-Tile-Fallback: 1`,
// in place of an aerial tile it cannot produce. The bytes were generated once, offline, with
//   sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
//     .png({ compressionLevel: 9 })
// and are frozen here as base64; tests/tiles/fallback.test.ts decodes them and checks size and transparency.
//
// A cache lifetime `max-age=N` means `Cache-Control: public, max-age=N, s-maxage=N` plus
// `CDN-Cache-Control: public, max-age=N` (Vercel caches a function response at the CDN only with those);
// `no-store` is `Cache-Control: no-store` only.

import type { TileLogCode } from "./log";

export const FALLBACK_TILE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAAACXBIWXMAAAPoAAAD6AG1e1JrAAABFUlEQVR42u3BMQEAAADCoPVP7WsIoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAeAMBPAAB2ClDBAAAAABJRU5ErkJggg==";

const FALLBACK_BYTES: Uint8Array = Uint8Array.from(Buffer.from(FALLBACK_TILE_BASE64, "base64"));

/** Byte length of the Fallback_Tile, for `Content-Length`. */
export const FALLBACK_TILE_LENGTH = FALLBACK_BYTES.byteLength;

/**
 * A fresh copy of the Fallback_Tile bytes. A typed array cannot be frozen, so every caller gets its own copy
 * and no caller can change the bytes another response sends.
 */
export function fallbackTileBytes(): Uint8Array {
  return FALLBACK_BYTES.slice();
}

/** Every failure that answers with a Fallback_Tile, named by the Tile_Log_Code the route logs for it. */
export type FallbackKind = Exclude<TileLogCode, "fixture_refused">;

/** Cache lifetime in seconds per failure kind, or `"no-store"` (design section 2 failure table). */
export const FALLBACK_LIFETIME: Readonly<Record<FallbackKind, number | "no-store">> = Object.freeze({
  tile_upstream_error: 60, // Req 10.1
  tile_decode_failed: 60, // Req 10.1
  tile_upstream_rate_limited: 60, // Req 10.2
  tile_upstream_no_imagery: 86400, // Req 10.3
  tile_upstream_timeout: 60, // Req 10.4
  tiles_unconfigured: "no-store", // Req 10.5
  tile_fixture_missing: 60, // Req 11.2
});

export interface FallbackHead {
  status: 200;
  headers: Readonly<Record<string, string>>;
}

/** Status and response headers of the Fallback_Tile for one failure kind. Returns a new frozen object. */
export function fallbackHead(kind: FallbackKind): FallbackHead {
  const lifetime = FALLBACK_LIFETIME[kind];
  if (lifetime === undefined) throw new Error("unknown fallback kind");
  const headers: Record<string, string> = {
    "Content-Type": "image/png",
    "Content-Length": String(FALLBACK_TILE_LENGTH),
    "X-Tile-Fallback": "1",
    "X-Content-Type-Options": "nosniff",
  };
  if (lifetime === "no-store") {
    headers["Cache-Control"] = "no-store";
  } else {
    headers["Cache-Control"] = `public, max-age=${lifetime}, s-maxage=${lifetime}`;
    headers["CDN-Cache-Control"] = `public, max-age=${lifetime}`;
  }
  return Object.freeze({ status: 200, headers: Object.freeze(headers) });
}
