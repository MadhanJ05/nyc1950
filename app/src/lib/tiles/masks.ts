// Class_Masks for the Colour_Tone (nyc-map task 6A.3; Req 56.3, 56.4, 56.8; design section 23.3).
//
// Pure apart from `loadColourMasks`, which reads the Colour_Mask_Data (`data/ref/colour_masks.json`, copied to
// `<cwd>/data/colour_masks.json` by copy-data.mjs) once per server instance. `classMasks(index, z, x, y, margin)` gives
// the water, park and (from zoom 15) street coverage of a tile, 0 to 255 per pixel, over the tile grown by `margin` px.
//
// Seam safety (Property 34): a pixel's coverage is the share of its 4 x 4 sub-sample points inside the class shapes,
// and every number compared is an absolute world-pixel coordinate at zoom z (a vertex: its world position times
// 256 * 2^z; a sample: an integer pixel index plus a binary fraction). No value depends on the tile's own origin, so two
// tiles compute bit-identical coverage for any world pixel they share. Nothing reads a neighbouring pixel.

import { readFileSync } from "node:fs";
import path from "node:path";

type Pos = readonly [number, number];
export interface ColourMaskData {
  version: number;
  sha8: string;
  water: Pos[][][];
  park: Pos[][][];
  /** Shoreline_1950 piers: land over the water (the water coverage is reduced by them). Optional in older files. */
  pier?: Pos[][][];
  /**
   * The Land_Mask (nyc-map task 20): the 1950 Manhattan district outlines. The survey photographed all of it, so the
   * Tone_Map draws no No_Data there. Optional in older files.
   */
  land?: Pos[][][];
  street: { w: number; line: Pos[] }[];
}

interface Poly {
  rings: Float64Array[]; // world units 0..1, interleaved x, y
  bbox: [number, number, number, number];
}
interface Line {
  pts: Float64Array;
  /** Half the drawn width in world units at the line's mean latitude. */
  half: number;
  bbox: [number, number, number, number];
}
export interface MaskIndex {
  sha8: string;
  water: Poly[];
  park: Poly[];
  pier: Poly[];
  land: Poly[];
  street: Line[];
  grid: Map<number, { water: number[]; park: number[]; pier: number[]; land: number[]; street: number[] }>;
}

export const SUB = 4; // sub-samples per pixel side
export const STREET_MIN_ZOOM = 15;
const GRID_Z = 12;
const GRID_N = 2 ** GRID_Z;
const EARTH_M = 2 * Math.PI * 6378137;

const toWorldX = (lon: number): number => (lon + 180) / 360;
function toWorldY(lat: number): number {
  const phi = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  return (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2;
}

function ringWorld(ring: readonly Pos[]): Float64Array {
  const out = new Float64Array(ring.length * 2);
  for (let i = 0; i < ring.length; i++) {
    out[2 * i] = toWorldX(ring[i][0]);
    out[2 * i + 1] = toWorldY(ring[i][1]);
  }
  return out;
}

function bboxOf(arrs: Float64Array[], pad = 0): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const a of arrs) {
    for (let i = 0; i < a.length; i += 2) {
      x0 = Math.min(x0, a[i]);
      x1 = Math.max(x1, a[i]);
      y0 = Math.min(y0, a[i + 1]);
      y1 = Math.max(y1, a[i + 1]);
    }
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

/** Converts the Colour_Mask_Data to world units and indexes every feature's bounding box on a zoom-12 grid. */
export function indexColourMasks(data: ColourMaskData): MaskIndex {
  const water = data.water.map((p) => {
    const rings = p.map(ringWorld);
    return { rings, bbox: bboxOf(rings) };
  });
  const park = data.park.map((p) => {
    const rings = p.map(ringWorld);
    return { rings, bbox: bboxOf(rings) };
  });
  const pier = (data.pier ?? []).map((p) => {
    const rings = p.map(ringWorld);
    return { rings, bbox: bboxOf(rings) };
  });
  const land = (data.land ?? []).map((p) => {
    const rings = p.map(ringWorld);
    return { rings, bbox: bboxOf(rings) };
  });
  const street = data.street.map((s) => {
    const pts = ringWorld(s.line);
    const lat = s.line.reduce((t, p) => t + p[1], 0) / s.line.length;
    const half = s.w / 2 / (EARTH_M * Math.cos((lat * Math.PI) / 180));
    return { pts, half, bbox: bboxOf([pts], half) };
  });
  const grid = new Map<number, { water: number[]; park: number[]; pier: number[]; land: number[]; street: number[] }>();
  const add = (kind: "water" | "park" | "pier" | "land" | "street", i: number, [x0, y0, x1, y1]: [number, number, number, number]) => {
    for (let gx = Math.floor(x0 * GRID_N); gx <= Math.floor(x1 * GRID_N); gx++) {
      for (let gy = Math.floor(y0 * GRID_N); gy <= Math.floor(y1 * GRID_N); gy++) {
        const k = gy * GRID_N + gx;
        let cell = grid.get(k);
        if (!cell) grid.set(k, (cell = { water: [], park: [], pier: [], land: [], street: [] }));
        cell[kind].push(i);
      }
    }
  };
  water.forEach((p, i) => add("water", i, p.bbox));
  park.forEach((p, i) => add("park", i, p.bbox));
  pier.forEach((p, i) => add("pier", i, p.bbox));
  land.forEach((p, i) => add("land", i, p.bbox));
  street.forEach((l, i) => add("street", i, l.bbox));
  return { sha8: data.sha8, water, park, pier, land, street, grid };
}

let cached: MaskIndex | undefined;

/**
 * The indexed Colour_Mask_Data. With no argument it is read once per server instance from the route copy
 * `<cwd>/data/colour_masks.json` (copy-data.mjs, traced for /api/tiles only), a statically scoped path. Tests and the
 * offline builders pass the committed `data/ref/colour_masks.json` explicitly; that read is not traced.
 */
export function loadColourMasks(file?: string): MaskIndex {
  if (file !== undefined) {
    const index = indexColourMasks(JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, "utf8")) as ColourMaskData);
    cached = index;
    return index;
  }
  if (cached) return cached;
  cached = indexColourMasks(JSON.parse(readFileSync(path.join(process.cwd(), "data", "colour_masks.json"), "utf8")) as ColourMaskData);
  return cached;
}

/** The Colour_Mask_Data `sha8` for the Tone_Version, or "none" when the file cannot be read. */
export function colourMasksSha8(): string {
  try {
    return loadColourMasks().sha8;
  } catch {
    return "none";
  }
}

function candidates(index: MaskIndex, kind: "water" | "park" | "pier" | "land" | "street", box: [number, number, number, number]): number[] {
  const seen = new Set<number>();
  for (let gx = Math.floor(box[0] * GRID_N); gx <= Math.floor(box[2] * GRID_N); gx++) {
    for (let gy = Math.floor(box[1] * GRID_N); gy <= Math.floor(box[3] * GRID_N); gy++) {
      for (const i of index.grid.get(gy * GRID_N + gx)?.[kind] ?? []) seen.add(i);
    }
  }
  return [...seen].sort((a, b) => a - b);
}

const meets = (a: readonly number[], b: readonly number[]): boolean => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

/** Sub-sample coordinate (absolute world px) of sample k from origin o: exact, since o is an integer. */
const sampleAt = (o: number, k: number): number => o + (k + 0.5) / SUB;

/** Even-odd fill of polygons into a sub-sample bitmap of (n * SUB)^2 (1 = inside), union over polygons. */
function fillPolys(polys: Poly[], scale: number, ox: number, oy: number, n: number, bits: Uint8Array): void {
  const S = n * SUB;
  for (const poly of polys) {
    // Edges in absolute world px, with the sub-sample rows each one spans.
    const edges: number[] = [];
    for (const r of poly.rings) {
      for (let i = 0; i + 3 < r.length; i += 2) {
        const x1 = r[i] * scale;
        const y1 = r[i + 1] * scale;
        const x2 = r[i + 2] * scale;
        const y2 = r[i + 3] * scale;
        if (y1 === y2) continue;
        const lo = Math.min(y1, y2);
        const hi = Math.max(y1, y2);
        if (hi < oy || lo > oy + n) continue;
        edges.push(x1, y1, x2, y2);
      }
    }
    if (edges.length === 0) continue;
    const xs: number[] = [];
    for (let row = 0; row < S; row++) {
      const Y = sampleAt(oy, row);
      xs.length = 0;
      for (let e = 0; e < edges.length; e += 4) {
        const y1 = edges[e + 1];
        const y2 = edges[e + 3];
        if (y1 > Y !== y2 > Y) {
          const x1 = edges[e];
          xs.push(x1 + ((Y - y1) * (edges[e + 2] - x1)) / (y2 - y1));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const base = row * S;
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const xa = xs[s];
        const xb = xs[s + 1];
        // Samples with xa < X < xb, decided by comparing absolute coordinates (tile independent).
        let k = Math.max(0, Math.floor((xa - ox) * SUB - 0.5));
        while (k < S && sampleAt(ox, k) <= xa) k++;
        for (; k < S; k++) {
          if (sampleAt(ox, k) >= xb) break;
          bits[base + k] = 1;
        }
      }
    }
  }
}

/** Marks every sub-sample within `half` (world units) of a line. */
function fillLines(lines: Line[], scale: number, ox: number, oy: number, n: number, bits: Uint8Array): void {
  const S = n * SUB;
  for (const l of lines) {
    const h = l.half * scale;
    const h2 = h * h;
    for (let i = 0; i + 3 < l.pts.length; i += 2) {
      const ax = l.pts[i] * scale;
      const ay = l.pts[i + 1] * scale;
      const bx = l.pts[i + 2] * scale;
      const by = l.pts[i + 3] * scale;
      const k0 = Math.max(0, Math.floor((Math.min(ax, bx) - h - ox) * SUB - 1));
      const k1 = Math.min(S - 1, Math.ceil((Math.max(ax, bx) + h - ox) * SUB + 1));
      const r0 = Math.max(0, Math.floor((Math.min(ay, by) - h - oy) * SUB - 1));
      const r1 = Math.min(S - 1, Math.ceil((Math.max(ay, by) + h - oy) * SUB + 1));
      if (k0 > k1 || r0 > r1) continue;
      const dx = bx - ax;
      const dy = by - ay;
      const L = dx * dx + dy * dy;
      const dist2 = (X: number, Y: number): number => {
        const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((X - ax) * dx + (Y - ay) * dy) / L));
        const ex = ax + t * dx - X;
        const ey = ay + t * dy - Y;
        return ex * ex + ey * ey;
      };
      // Whole pixels first: a pixel whose centre is within h - 0.75 px has every sub-sample inside (the samples lie
      // within 0.53 px of the centre), one beyond h + 0.75 px has none; only the pixels between are sub-sampled. Every
      // value compared is absolute, so the result does not depend on the tile (Property 34).
      const inner = h > 0.75 ? (h - 0.75) * (h - 0.75) : -1;
      const outer = (h + 0.75) * (h + 0.75);
      for (let j = r0 >> 2; j <= r1 >> 2; j++) {
        const Yc = oy + j + 0.5;
        for (let i = k0 >> 2; i <= k1 >> 2; i++) {
          const d = dist2(ox + i + 0.5, Yc);
          if (d >= outer) continue;
          for (let b = 0; b < SUB; b++) {
            const row = j * SUB + b;
            const base = row * S;
            for (let a = 0; a < SUB; a++) {
              const k = i * SUB + a;
              if (bits[base + k]) continue;
              if (d <= inner || dist2(sampleAt(ox, k), sampleAt(oy, row)) <= h2) bits[base + k] = 1;
            }
          }
        }
      }
    }
  }
}

/** Sums a sub-sample bitmap into per-pixel coverage 0..255. */
const COVER_LUT = Uint8Array.from({ length: SUB * SUB + 1 }, (_, c) => Math.round((c * 255) / (SUB * SUB)));

function coverage(bits: Uint8Array, n: number): Uint8Array {
  const S = n * SUB;
  const counts = new Uint8Array(n * n);
  for (let row = 0; row < S; row++) {
    const base = row * S;
    const dst = Math.floor(row / SUB) * n;
    for (let k = 0; k < S; k++) if (bits[base + k]) counts[dst + Math.floor(k / SUB)]++;
  }
  for (let p = 0; p < counts.length; p++) counts[p] = COVER_LUT[counts[p]];
  return counts;
}

export interface TileMasks {
  size: number;
  water: Uint8Array;
  park: Uint8Array;
  /** null below STREET_MIN_ZOOM. */
  street: Uint8Array | null;
}

/**
 * The Land_Mask coverage of tile (z, x, y), 0 to 255 per pixel (nyc-map task 20). Computed only when a tile has No_Data
 * candidates, so the common tile pays nothing. All zeros when the data has no `land`.
 */
export function landCoverage(index: MaskIndex, z: number, x: number, y: number, tile = 256): Uint8Array {
  const scale = tile * 2 ** z;
  const ox = tile * x;
  const oy = tile * y;
  const box: [number, number, number, number] = [ox / scale, oy / scale, (ox + tile) / scale, (oy + tile) / scale];
  const polys = candidates(index, "land", box).map((i) => index.land[i]).filter((p) => meets(p.bbox, box));
  if (polys.length === 0) return new Uint8Array(tile * tile);
  const bits = new Uint8Array(tile * SUB * tile * SUB);
  fillPolys(polys, scale, ox, oy, tile, bits);
  return coverage(bits, tile);
}

/** Water, park and street coverage of tile (z, x, y) grown by `margin` px on each side. */
export function classMasks(index: MaskIndex, z: number, x: number, y: number, margin = 0, tile = 256): TileMasks {
  const n = tile + 2 * margin;
  const scale = tile * 2 ** z;
  const ox = tile * x - margin;
  const oy = tile * y - margin;
  const box: [number, number, number, number] = [ox / scale, oy / scale, (ox + n) / scale, (oy + n) / scale];
  const S = n * SUB;
  const run = (kind: "water" | "park" | "pier"): Uint8Array => {
    const polys = candidates(index, kind, box).map((i) => index[kind][i]).filter((p) => meets(p.bbox, box));
    if (polys.length === 0) return new Uint8Array(n * n);
    const bits = new Uint8Array(S * S);
    fillPolys(polys, scale, ox, oy, n, bits);
    return coverage(bits, n);
  };
  let street: Uint8Array | null = null;
  if (z >= STREET_MIN_ZOOM) {
    const lines = candidates(index, "street", box).map((i) => index.street[i]).filter((l) => meets(l.bbox, box));
    if (lines.length === 0) street = new Uint8Array(n * n);
    else {
      const bits = new Uint8Array(S * S);
      fillLines(lines, scale, ox, oy, n, bits);
      street = coverage(bits, n);
    }
  }
  // Piers (Shoreline_1950) are land over the water: the water coverage is reduced by theirs.
  const water = run("water");
  const pier = run("pier");
  for (let p = 0; p < water.length; p++) if (pier[p]) water[p] = Math.max(0, water[p] - pier[p]);
  return { size: n, water, park: run("park"), street };
}
