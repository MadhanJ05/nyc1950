// The Camera_URL (nyc-map tasks 6B.7, 9.11; Req 52.1, 52.3, 52.4, 52.8, 60.3; design 24.5). Pure.
//
//   formatCameraQuery({ camera: { lat: 40.7268, lon: -73.9862, zoom: 17 }, base: "photo", card: null })
//     -> "at=40.72680,-73.98620,17z"
//   formatCameraQuery({ camera, base: "map", card: { kind: "place", bbl: "1004480021" } })
//     -> "at=40.72680,-73.98620,17z&base=map&place=1004480021"
//
// `at=<lat>,<lon>,<zoom>z` with exactly 5 decimals and up to 2 zoom decimals with no trailing zero, then `base=map`
// while the Base is Map, then `place=<BBL>` or `landmark=<id>`. Built by hand, so the commas stay unescaped.
// `parseCameraQuery` reads any order and `%2C`, never throws, and drops what is malformed, outside the
// Manhattan_Tile_Bounds or the zoom range, repeated, or both `place` and `landmark`. The URL holds no person value,
// typed text, Divider, Year_Switch or layer state (Req 30.5).

import { CITY_TILE_BOUNDS } from "../tiles/bounds";
import type { Camera } from "./camera";
import type { MapBase } from "./controller";

export type UrlCard = { kind: "place"; bbl: string } | { kind: "landmark"; id: string };

export interface CameraUrlState {
  camera: Camera | null;
  base: MapBase;
  card: UrlCard | null;
}

/** The Camera_URL's own parameters; every other one is dropped at the next write (Req 52.8). */
export const CAMERA_URL_PARAMS = ["at", "base", "place", "landmark"] as const;

/** The camera's zoom range (MAP_ZOOM of lib/map/mapOptions.ts; 8.5 to 19.5 since the whole city, 1 Dec 2026). */
const ZOOM = { min: 8.5, max: 19.5 } as const;
const BBL = /^1\d{9}$/;
const LANDMARK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const AT = /^(-?\d{1,3}(?:\.\d{1,8})?),(-?\d{1,3}(?:\.\d{1,8})?),(\d{1,2}(?:\.\d{1,4})?)z$/;

const params = (search: string): URLSearchParams => new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);

/** The one value of a parameter, or null when it is missing or repeated. */
function one(p: URLSearchParams, key: string): string | null {
  const all = p.getAll(key);
  return all.length === 1 ? all[0] : null;
}

/** "17", "16.5", "16.25": up to 2 decimals, no trailing zero. */
export function formatZoom(z: number): string {
  return String(Number(z.toFixed(2)));
}

export function formatAt(c: Camera): string {
  return `at=${c.lat.toFixed(5)},${c.lon.toFixed(5)},${formatZoom(c.zoom)}z`;
}

/** The camera of an `at` value at the Camera_URL's precision, or null (malformed, out of bounds or of zoom range). */
export function parseAt(value: string | null): Camera | null {
  if (value === null) return null;
  const m = AT.exec(value.trim());
  if (!m) return null;
  const lat = Number(Number(m[1]).toFixed(5));
  const lon = Number(Number(m[2]).toFixed(5));
  const zoom = Number(Number(m[3]).toFixed(2));
  // Anywhere over the 1951 survey, the whole city (nyc-map task 25).
  const [w, s, e, n] = CITY_TILE_BOUNDS;
  if (!(lon >= w && lon <= e && lat >= s && lat <= n)) return null;
  if (!(zoom >= ZOOM.min && zoom <= ZOOM.max)) return null;
  return { lon, lat, zoom };
}

/** The Base a query string asks for: "map" only for exactly `base=map` (one value); anything else is the default. */
export function parseBase(search: string): MapBase {
  return one(params(search), "base") === "map" ? "map" : "photo";
}

export function parseCameraQuery(search: string): CameraUrlState {
  let p: URLSearchParams;
  try {
    p = params(search);
  } catch {
    return { camera: null, base: "photo", card: null };
  }
  const place = one(p, "place");
  const landmark = one(p, "landmark");
  const hasPlace = p.has("place");
  const hasLandmark = p.has("landmark");
  let card: UrlCard | null = null;
  if (hasPlace && !hasLandmark && place !== null && BBL.test(place)) card = { kind: "place", bbl: place };
  else if (hasLandmark && !hasPlace && landmark !== null && LANDMARK_ID.test(landmark)) card = { kind: "landmark", id: landmark };
  return { camera: parseAt(one(p, "at")), base: one(p, "base") === "map" ? "map" : "photo", card };
}

/** The canonical query string, without the "?" ("" for nothing to say). */
export function formatCameraQuery(s: CameraUrlState): string {
  const parts: string[] = [];
  if (s.camera) parts.push(formatAt(s.camera));
  if (s.base === "map") parts.push("base=map");
  if (s.card?.kind === "place" && BBL.test(s.card.bbl)) parts.push(`place=${s.card.bbl}`);
  else if (s.card?.kind === "landmark" && LANDMARK_ID.test(s.card.id)) parts.push(`landmark=${s.card.id}`);
  return parts.join("&");
}

/** The path with the canonical Camera_URL; every other parameter is dropped (Req 52.8: Record_URLs have none). */
export function mapAppUrl(path: string, s: CameraUrlState, hash = ""): string {
  const q = formatCameraQuery(s);
  return `${path}${q ? `?${q}` : ""}${hash}`;
}

/** The query string with `base` set for a Base (removed for Photo), other parameters kept in order (task 6B.7). */
export function withBase(search: string, base: MapBase): string {
  const p = params(search);
  p.delete("base");
  if (base === "map") p.append("base", "map");
  const s = p.toString().replace(/%2C/gi, ",");
  return s ? `?${s}` : "";
}
