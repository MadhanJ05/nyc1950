// Logger of the Tile_Proxy (nyc-map Req 10.7, 10.8; design section 2 "Logging").
//
// A tile log line holds only a Tile_Log_Code, the Aerial_Layer, z, the upstream HTTP status when there is one,
// and the elapsed milliseconds. `logTile` takes no message string and has no field for x, y, a URL, a header,
// a client address, a body or an error, so none of these (and so never the `NYC_API_KEY` value) can be logged.
// As a second line of defence `formatTileLog` copies only these fields and only values of the expected shape:
// an extra property (for example one added through a cast) and a value of the wrong shape are dropped.

import { AERIAL_LAYERS, type AerialLayer } from "./validate";

/** Every code the Tile_Proxy can log (the Tile_Log_Code set of the requirements). Closed. */
export const TILE_LOG_CODES = [
  "tile_upstream_error",
  "tile_upstream_rate_limited",
  "tile_upstream_timeout",
  "tile_upstream_no_imagery",
  "tile_decode_failed",
  "tiles_unconfigured",
  "tile_fixture_missing",
  "fixture_refused",
] as const;

export type TileLogCode = (typeof TILE_LOG_CODES)[number];

export interface TileLogFields {
  layer: AerialLayer;
  z: number;
  /** Upstream HTTP status, only when an upstream response arrived. */
  status?: number;
  /** Elapsed milliseconds since the request started. */
  ms: number;
}

const CODE_SET: ReadonlySet<string> = new Set(TILE_LOG_CODES);
const LAYER_SET: ReadonlySet<string> = new Set(AERIAL_LAYERS);

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

/**
 * One JSON line with the whitelisted fields in a fixed order (`code`, `layer`, `z`, `status`, `ms`).
 * A code outside `TILE_LOG_CODES` is written as `invalid_log_code`; any other field of the wrong shape is
 * left out. Never throws.
 */
export function formatTileLog(code: TileLogCode, fields: TileLogFields): string {
  const out: Record<string, string | number> = {};
  out.code = typeof code === "string" && CODE_SET.has(code) ? code : "invalid_log_code";
  const f = (fields ?? {}) as Partial<Record<keyof TileLogFields, unknown>>;
  if (typeof f.layer === "string" && LAYER_SET.has(f.layer)) out.layer = f.layer;
  if (isInt(f.z, 0, 30)) out.z = f.z;
  if (isInt(f.status, 100, 599)) out.status = f.status;
  if (typeof f.ms === "number" && Number.isFinite(f.ms) && f.ms >= 0) out.ms = Math.round(f.ms);
  return JSON.stringify(out);
}

/** Writes one tile log line with `console.info`. Never throws: logging must not change a tile response. */
export function logTile(code: TileLogCode, fields: TileLogFields): void {
  try {
    console.info(formatTileLog(code, fields));
  } catch {
    /* a broken sink must not change the response */
  }
}
