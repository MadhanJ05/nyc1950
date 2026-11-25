// Pure geometry of the Then_And_Now_Map (design section 10, Req 13): Map_Tile parsing and decoding, the projection
// (equirectangular, scaled by cos(lat)), and the SVG path strings. Browser-safe: no Node imports, no DOM.
import type { Candidate, MapPosition } from "../resolver/types";

export type LonLat = [number, number];

/** Street classes of a Map_Tile: 0 primary/secondary road, 1 local road, 2 other road, 3 rail, 4 water. */
export type StreetClass = 0 | 1 | 2 | 3 | 4;

export interface MapTile {
  v: 1;
  ed: string;
  bbox: [number, number, number, number];
  q: number;
  streets: { c: StreetClass; n: string; l: number[][] }[];
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** The tile as a `MapTile`, or null when it is not one (a bad file is a failed load, not a crash). */
export function parseTile(raw: unknown): MapTile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const t = raw as Record<string, unknown>;
  const { bbox, q, streets } = t;
  if (t.v !== 1 || typeof t.ed !== "string") return null;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(isNum)) return null;
  if (!(bbox[2]! > bbox[0]! && bbox[3]! > bbox[1]!)) return null;
  if (!isNum(q) || q <= 0 || !Array.isArray(streets)) return null;
  for (const s of streets) {
    if (typeof s !== "object" || s === null) return null;
    const { c, l } = s as { c: unknown; l: unknown };
    if (!Number.isInteger(c) || (c as number) < 0 || (c as number) > 4) return null;
    if (!Array.isArray(l) || !l.every((line) => Array.isArray(line) && line.every(isNum))) return null;
  }
  return raw as MapTile;
}

/**
 * Decodes one delta-encoded line: the first pair is an absolute grid position, the rest are deltas. The grid has `q`
 * steps over the bbox; y grows north. A trailing odd number is ignored.
 */
export function decodeLine(line: readonly number[], bbox: MapTile["bbox"], q: number): LonLat[] {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const out: LonLat[] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < line.length; i += 2) {
    x = i === 0 ? line[0]! : x + line[i]!;
    y = i === 0 ? line[1]! : y + line[i + 1]!;
    out.push([minLon + (x / q) * (maxLon - minLon), minLat + (y / q) * (maxLat - minLat)]);
  }
  return out;
}

/** The fixed width of the viewBox; its height follows the extent. */
export const VIEW_W = 1000;
const MIN_ASPECT = 0.6;
const MAX_ASPECT = 1.2;
/** The frame rule, the same as `frame_box` in pipeline/build_map_tiles.py (which clips each tile to it). */
const M_PER_DEG = 111000;
export const FRAME_MIN_M = 500;
export const FRAME_SCALE = 1.6;
/** The frame never reaches less than this beyond the outline: the Vanished_Street test reads streets 150 m out. */
export const FRAME_MARGIN_M = 150;

export interface Frame {
  w: number;
  h: number;
  /** [x, y] in viewBox units; y grows downwards (north is up). */
  project: (p: LonLat) => [number, number];
}

/**
 * The frame of a map: an equirectangular projection (lon scaled by cos of the middle latitude) of the district in its
 * neighbourhood. The box of `points` is grown, about its centre, to at least 500 m across or 1.6 times its size when
 * that is larger (each way) and never less than 150 m beyond it on a side, then widened on its short side to keep the aspect between 0.6 and 1.2. The viewBox is
 * `VIEW_W` wide. The frame depends only on the outlines and the address, never on the tile, so the SVG has its final
 * size before any street has arrived; and for one district it is the box its Map_Tile was clipped to.
 */
export function makeFrame(points: readonly LonLat[]): Frame | null {
  if (points.length === 0) return null;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const cLon = (minLon + maxLon) / 2;
  const cLat = (minLat + maxLat) / 2;
  const k = Math.cos((cLat * Math.PI) / 180);
  const minDeg = FRAME_MIN_M / M_PER_DEG;
  const pad = (2 * FRAME_MARGIN_M) / M_PER_DEG;
  let wDeg = Math.max(FRAME_SCALE * (maxLon - minLon) * k, (maxLon - minLon) * k + pad, minDeg);
  let hDeg = Math.max(FRAME_SCALE * (maxLat - minLat), maxLat - minLat + pad, minDeg);
  if (hDeg / wDeg < MIN_ASPECT) hDeg = MIN_ASPECT * wDeg;
  else if (hDeg / wDeg > MAX_ASPECT) wDeg = hDeg / MAX_ASPECT;
  const scale = VIEW_W / wDeg;
  return {
    w: VIEW_W,
    h: Math.round(hDeg * scale),
    project: ([lon, lat]) => [((lon - cLon) * k + wDeg / 2) * scale, (hDeg / 2 - (lat - cLat)) * scale],
  };
}

const fmt = (n: number): string => String(Math.round(n * 10) / 10);

/** `M x y L x y ...` of one polyline. */
const polyline = (pts: readonly [number, number][]): string =>
  pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${fmt(x)} ${fmt(y)}`).join("");

/** The SVG path data of the outline: every ring closed, to be filled with the even-odd rule. Empty for null. */
export function outlinePath(geometry: Candidate["geometry"], frame: Frame): string {
  if (geometry === null) return "";
  return geometry.coordinates
    .filter((ring) => ring.length >= 3)
    .map((ring) => `${polyline(ring.map((p) => frame.project([p[0]!, p[1]!])))}Z`)
    .join("");
}

/**
 * The street path data of a tile, one string per street class. Lines wholly outside the frame are left out. Only the
 * classes that have a line are present.
 */
export function streetPaths(tile: MapTile, frame: Frame): Partial<Record<StreetClass, string>> {
  const out: Partial<Record<StreetClass, string>> = {};
  for (const s of tile.streets) {
    for (const line of s.l) {
      const pts = decodeLine(line, tile.bbox, tile.q).map(frame.project);
      if (pts.length < 2) continue;
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      if (Math.max(...xs) < 0 || Math.min(...xs) > frame.w || Math.max(...ys) < 0 || Math.min(...ys) > frame.h) continue;
      out[s.c] = (out[s.c] ?? "") + polyline(pts);
    }
  }
  return out;
}

/** Every outline vertex of the candidates and every point of the address, for the frame. */
export function framePoints(geometries: readonly Candidate["geometry"][], position: MapPosition): LonLat[] {
  const pts: LonLat[] = [];
  for (const g of geometries) for (const ring of g?.coordinates ?? []) for (const p of ring) pts.push([p[0]!, p[1]!]);
  pts.push(...positionPoints(position));
  return pts;
}

/** The address as lon/lat points. A segment's `a` and `b` are [lat, lon] (block rule); a point has `lat` and `lon`. */
export function positionPoints(position: MapPosition): LonLat[] {
  if (position === null) return [];
  if (position.kind === "point") return [[position.lon, position.lat]];
  return [
    [position.a[1], position.a[0]],
    [position.b[1], position.b[0]],
  ];
}
