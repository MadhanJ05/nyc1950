// Upstream TMS URL for the Tile_Proxy (nyc-map Req 8.4, 8.6; design section 2 and Data Models).
//
// Pure. The URL is built only from the fixed root, the allowlisted Upstream_Layer string and the validated
// integers z, x and y_tms = 2^z - 1 - y:
//   <root><layer>@EPSG%3A900913@jpeg/{z}/{x}/{y_tms}.jpeg
// The NYC_API_KEY never goes in the URL; the route sends it only in the Ocp-Apim-Subscription-Key header.

import type { AerialLayer, TileAddress } from "./validate";

export const UPSTREAM_ROOT = "https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/";

/** URL-encoded Upstream_Layer of each Aerial_Layer (`photo:1951` -> `photo%3A1951`). */
export const UPSTREAM_LAYER: Record<AerialLayer, string> = {
  "1951": "photo%3A1951",
  "1924": "photo%3A1924",
  today: "photo%3A2024",
};

/** Grid set and format suffix of the GeoWebCache TMS layer name. */
export const UPSTREAM_GRID_FORMAT = "@EPSG%3A900913@jpeg";

/** XYZ y (from the top) to TMS y (from the bottom), and back: the conversion is its own inverse. */
export const tmsY = (z: number, y: number): number => 2 ** z - 1 - y;

function assertTileInt(name: string, v: number, max: number): void {
  if (!Number.isSafeInteger(v) || v < 0 || v > max) throw new RangeError(`upstreamUrl: invalid ${name}`);
}

/** The upstream tile URL for a validated Tile_Address. Throws on an address that could not have passed validation. */
export function upstreamUrl(a: TileAddress): string {
  if (!Object.prototype.hasOwnProperty.call(UPSTREAM_LAYER, a.layer)) throw new RangeError("upstreamUrl: invalid layer");
  assertTileInt("z", a.z, 30);
  const max = 2 ** a.z - 1;
  assertTileInt("x", a.x, max);
  assertTileInt("y", a.y, max);
  const layer = UPSTREAM_LAYER[a.layer];
  return `${UPSTREAM_ROOT}${layer}${UPSTREAM_GRID_FORMAT}/${a.z}/${a.x}/${tmsY(a.z, a.y)}.jpeg`;
}
