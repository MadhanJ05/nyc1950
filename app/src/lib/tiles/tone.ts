// Tone_Map for the Tile_Proxy (nyc-map Req 9.1 to 9.5, 9.9, 9.10, 12.8; design section 2 "Toning").
//
// Historic layers (`1951`, `1924`) get the Duotone: gray value (fixed integer weights), fixed per-layer levels
// (set from each layer's own percentiles over the Fixture_Tile_Set, then frozen), a slightly soft contrast curve
// and a per-layer midtone gamma, then a 256-entry LUT onto the line from TONE.shadow (`--sepia`) to
// TONE.highlight (`--paper`). `today` gets the Muted_Tone: the HSL chroma (saturation and hue as a vector) is
// scaled to 0.45 of the source and mostly re-pointed at the warm hue of the Duotone, so every output hue stays
// within about 30 degrees of it (no violet or green shadows), and the lightness is levelled into the Duotone's
// lightness range.
//
// Every photo pixel's output is a fixed function of its own source pixel: no tile statistic, no blur, sharpen
// or other spatial step, so equal source pixels give equal outputs in any tile and adjacent tiles show no seam
// (Req 9.3). The one spatial step is a resize to 256 x 256 of an input of another size, done before toning.
//
// No_Data (historic layers only): the blank near-white areas the 1951 and 1924 surveys never photographed
// (New Jersey, the outer harbour) are found from the tile's own pixels, never by place or coordinates: a pixel
// is No_Data when its local mean is near-white, it is low-chroma, its neighbourhood is flat, and it is
// connected to a flat near-white area that reaches the tile edge (photo highlights such as gas-holder roofs are
// enclosed by the photo and stay photo). No_Data pixels are drawn as `--ink` with a fixed, position-seeded
// grain (`noDataPixel`), so the island reads as the subject and the seams between blank tiles of different
// whites vanish. Apart from that grain, no grain, vignette or Lamp_Glow is baked in; the client draws those
// (Req 9.10). The JPEG is encoded from raw pixels, so no upstream metadata (EXIF, ICC, XMP) reaches it (Req 9.9).
//
// Server only (sharp). The pure per-pixel functions below are exported for the property tests.

import sharp from "sharp";
import { UPSTREAM_LAYER } from "./tms";
import type { AerialLayer } from "./validate";

export type Rgb = [number, number, number];

export interface ToneConstants {
  /** Duotone shadow end point, the `--sepia` Design_Token. */
  shadow: string;
  /** Duotone highlight end point, the `--paper` Design_Token. */
  highlight: string;
  /** Input black and white points (0 to 255) per layer: gray for the Duotone, HSL lightness for `today`. */
  levels: Record<AerialLayer, [number, number]>;
  /** Midtone exponent per layer, applied after the soft curve: t^gamma. Above 1 deepens the midtones. */
  gamma: Record<AerialLayer, number>;
  /** 0 = linear; higher flattens midtone contrast. End points stay fixed. */
  softness: number;
  /** Integer gray weights for R, G, B (sum 1000; Rec. 601). */
  grayWeights: [number, number, number];
  /** Muted_Tone saturation factor; at most 0.5 (Req 9.5). The output saturation is at most this times the source's. */
  mutedSaturation: number;
  /** Warm hue (degrees) the Muted_Tone points the chroma at. */
  warmHueDeg: number;
  /**
   * Share (0.5 to 1) of the Muted_Tone chroma placed on the warm hue; the rest keeps the source hue. The output hue
   * lies within asin((1 - share) / share) of the warm hue (about 30 degrees at 0.67).
   */
  warmHueShare: number;
  /** No_Data detection and drawing (historic layers only). */
  noData: NoDataConstants;
}

export interface NoDataConstants {
  /** `--ink`, the colour No_Data is drawn in. */
  ink: string;
  /** Grain amplitude: each No_Data pixel is ink plus an integer in [-grain, grain] on every channel. */
  grain: number;
  /** Radius of the square neighbourhood (side 2r + 1) used for the local mean and the flatness test. */
  radius: number;
  /** Minimum local mean gray per historic layer. */
  minGray: Record<"1951" | "1924", number>;
  /** Maximum chroma (max - min channel) of a No_Data pixel. */
  maxChroma: number;
  /** Maximum spread (max - min) of the local mean over the neighbourhood. */
  maxRange: number;
  /**
   * A flat near-white area must reach the tile edge and be at least this thick somewhere, per historic layer: some
   * pixel of it lies at least this chessboard distance from every pixel outside it (outside the tile counts as
   * inside). Bright streets and roofs touching the edge are thin; the unphotographed areas are not.
   */
  minThickness: Record<"1951" | "1924", number>;
  /**
   * Edge slivers (per historic layer, or null): a small blank corner cut off by a tile edge is too narrow for the
   * neighbourhood test. Pixels with gray at least `minGray` and chroma at most maxChroma form 4-connected areas; one
   * that touches the tile edge, is at least `minThickness` thick and whose mean gray is at least `minMean` is No_Data.
   */
  edgeSliver: Record<"1951" | "1924", { minGray: number; minMean: number; minThickness: number } | null>;
  /**
   * The area then grows by up to `growSteps` px into pixels at least `growMinGray` bright: the bright fringe at the
   * edge of the photographed area, where the neighbourhood straddles the edge and the candidate test fails.
   */
  growSteps: number;
  growMinGray: number;
  /** Photo islands enclosed by No_Data and at most this many pixels are filled (specks, band edges). */
  maxHole: number;
}

/** Bump when the toning algorithm changes without a constant changing. Part of the Tone_Version. */
export const TONE_ALGORITHM_VERSION = 2;

export const TONE: ToneConstants = Object.freeze({
  shadow: "#2E241B",
  highlight: "#F3EDE1",
  levels: Object.freeze({
    "1951": [49, 226] as [number, number],
    "1924": [36, 207] as [number, number],
    today: [32, 240] as [number, number],
  }),
  gamma: Object.freeze({ "1951": 1.3, "1924": 1.3, today: 1.15 }),
  softness: 0.15,
  grayWeights: [299, 587, 114] as [number, number, number],
  mutedSaturation: 0.45,
  warmHueDeg: 34,
  warmHueShare: 0.67,
  noData: Object.freeze({
    ink: "#0E0D0B",
    grain: 3,
    radius: 3,
    minGray: Object.freeze({ "1951": 234, "1924": 205 }),
    maxChroma: 12,
    maxRange: 12,
    minThickness: Object.freeze({ "1951": 3, "1924": 20 }),
    edgeSliver: Object.freeze({ "1951": Object.freeze({ minGray: 230, minMean: 240, minThickness: 3 }), "1924": null }),
    growSteps: 9,
    growMinGray: 165,
    maxHole: 1024,
  }),
}) as ToneConstants;

export const TILE_SIZE = 256;
export const MAX_TILE_BYTES = 45 * 1024;
export const JPEG_QUALITY_START = 72;
export const JPEG_QUALITY_STEP = 8;
export const JPEG_QUALITY_MIN = 24;

// ---------------------------------------------------------------- pure helpers

export function hexToRgb(hex: string): Rgb {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!m) throw new Error(`not a #RRGGBB colour: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Gray value 0 to 255 of an sRGB pixel, by the fixed integer weights. */
export function grayOf(r: number, g: number, b: number): number {
  const [wr, wg, wb] = TONE.grayWeights;
  return Math.floor((wr * r + wg * g + wb * b + 500) / 1000);
}

/** Levels: maps the black..white input range onto 0..1, clamped. */
export function applyLevels(v: number, [black, white]: [number, number]): number {
  return clamp01((v - black) / (white - black));
}

/**
 * Soft contrast: a blend of the identity and the inverse sine S-curve. Monotonic, f(0) = 0, f(1) = 1, and the
 * midtone slope is 1 - softness * (1 - 2/pi) (about 0.91 at softness 0.25).
 */
export function softCurve(t: number, softness = TONE.softness): number {
  const x = clamp01(t);
  return (1 - softness) * x + softness * (0.5 + Math.asin(2 * x - 1) / Math.PI);
}

const lutCache = new Map<AerialLayer, readonly Rgb[]>();

/** The 256-entry Duotone LUT of a layer: index = source gray value, value = output RGB on the duotone line. */
export function duotoneLut(layer: AerialLayer): readonly Rgb[] {
  const hit = lutCache.get(layer);
  if (hit) return hit;
  const sh = hexToRgb(TONE.shadow);
  const hi = hexToRgb(TONE.highlight);
  const levels = TONE.levels[layer];
  const lut: Rgb[] = [];
  for (let g = 0; g < 256; g++) {
    const f = softCurve(applyLevels(g, levels)) ** TONE.gamma[layer];
    lut.push([0, 1, 2].map((c) => Math.round(sh[c] + (hi[c] - sh[c]) * f)) as Rgb);
  }
  Object.freeze(lut);
  lutCache.set(layer, lut);
  return lut;
}

/** Duotone of one source pixel. */
export function duotonePixel(r: number, g: number, b: number, layer: AerialLayer): Rgb {
  const out = duotoneLut(layer)[grayOf(r, g, b)];
  return [out[0], out[1], out[2]];
}

/** HSL of an sRGB pixel: h in degrees [0, 360), s and l in [0, 1]. */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const c = max - min;
  if (c === 0) return [0, 0, l];
  const s = c / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / c) % 6;
  else if (max === gn) h = (bn - rn) / c + 2;
  else h = (rn - gn) / c + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, Math.min(1, s), l];
}

/** sRGB (unrounded, 0 to 255) of an HSL colour. */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb: [number, number, number];
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = l - c / 2;
  return [(rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255];
}

const hslLightness = (rgb: Rgb): number => (Math.max(...rgb) + Math.min(...rgb)) / 2 / 255;

/**
 * Muted_Tone of one source pixel. The HSL chroma, taken as a vector (radius = saturation, angle = hue), becomes
 * s * mutedSaturation * ((1 - share) * u(hue) + share * u(warmHue)): its length is at most mutedSaturation times the
 * source's, and since share > 1 - share it always points within asin((1 - share) / share) of the warm hue. The map is
 * continuous in the source hue, so a blue shadow turns brown instead of the violet or green the old partial hue
 * rotation gave (it left hue 230 at 279 and hue 200 at 150). The lightness is levelled, softened, deepened by the
 * `today` gamma and placed in the shadow..highlight lightness range. If integer rounding would lift the saturation
 * above half the source's (only possible for nearly gray sources), the pixel is output as the neutral gray of the
 * same lightness, so Req 9.5 holds exactly on the integer output.
 */
export function mutedPixel(r: number, g: number, b: number): Rgb {
  const [h, s, l] = rgbToHsl(r, g, b);
  const lLo = hslLightness(hexToRgb(TONE.shadow));
  const lHi = hslLightness(hexToRgb(TONE.highlight));
  const l2 = lLo + (lHi - lLo) * softCurve(applyLevels(l * 255, TONE.levels.today)) ** TONE.gamma.today;
  const share = TONE.warmHueShare;
  const rad = Math.PI / 180;
  const vx = (1 - share) * Math.cos(h * rad) + share * Math.cos(TONE.warmHueDeg * rad);
  const vy = (1 - share) * Math.sin(h * rad) + share * Math.sin(TONE.warmHueDeg * rad);
  const s2 = s * TONE.mutedSaturation * Math.hypot(vx, vy);
  const h2 = Math.atan2(vy, vx) / rad;
  const out = hslToRgb(h2, s2, l2).map((v) => Math.min(255, Math.max(0, Math.round(v)))) as Rgb;
  if (rgbToHsl(out[0], out[1], out[2])[1] <= s / 2) return out;
  const gray = Math.min(255, Math.max(0, Math.round(l2 * 255)));
  return [gray, gray, gray];
}

/** The Tone_Map of one source pixel for a layer. */
export function tonePixel(r: number, g: number, b: number, layer: AerialLayer): Rgb {
  return layer === "today" ? mutedPixel(r, g, b) : duotonePixel(r, g, b, layer);
}

/** Tones a raw interleaved RGB buffer pixel by pixel (no spatial step). */
export function toneRaw(rgb: Uint8Array, layer: AerialLayer): Uint8Array {
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i += 3) {
    const p = tonePixel(rgb[i], rgb[i + 1], rgb[i + 2], layer);
    out[i] = p[0];
    out[i + 1] = p[1];
    out[i + 2] = p[2];
  }
  return out;
}

// ---------------------------------------------------------------- No_Data (historic layers)

/** 32-bit integer hash of a pixel position (lowbias32 finaliser). Pure, so the grain is identical on every run. */
function positionHash(x: number, y: number): number {
  let h = (Math.imul(x, 0x9e3779b1) ^ Math.imul(y + 0x7f4a7c15, 0x85ebca77)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * The colour of a No_Data pixel at tile position (x, y): `--ink` plus a grain offset in [-grain, grain], the same on
 * every channel, seeded only by the position. The Hero_Builder uses it for the tiles it never serves, too.
 */
export function noDataPixel(x: number, y: number): Rgb {
  const ink = hexToRgb(TONE.noData.ink);
  const a = TONE.noData.grain;
  const d = (positionHash(x, y) % (2 * a + 1)) - a;
  return [ink[0] + d, ink[1] + d, ink[2] + d];
}

/**
 * The No_Data mask of a raw interleaved RGB tile (1 = No_Data), from the tile's own pixels only. Always all zero for
 * `today` (its Muted_Tone keeps Req 9.5 on every pixel). For a historic layer, with r = TONE.noData.radius:
 * 1. candidate: the (2r + 1)^2 mean gray is at least minGray[layer], the pixel's chroma is at most maxChroma, and the
 *    mean varies by at most maxRange over the pixel's (2r + 1)^2 neighbourhood (windows clamp at the tile edge);
 * 2. keep the 4-connected candidate areas that touch the tile edge and are at least minThickness[layer] thick (a
 *    flat bright roof enclosed by photo, or a bright street running to the edge, is not No_Data);
 * 2b. add the edge slivers (TONE.noData.edgeSliver): bright, low-chroma pixel areas touching the tile edge, thick
 *    and bright enough on average, that the neighbourhood test misses because the tile edge cuts them small;
 * 3. grow the kept area by up to growSteps px into pixels with gray at least growMinGray (the bright fringe at the
 *    edge of the photographed area, where the neighbourhood straddles the edge);
 * 4. fill enclosed non-No_Data islands of at most maxHole pixels (specks and scan-band edges inside a blank area).
 */
export function noDataMask(rgb: Uint8Array, width: number, height: number, layer: AerialLayer): Uint8Array {
  const n = width * height;
  const mask = new Uint8Array(n);
  if (layer === "today") return mask;
  const nd = TONE.noData;
  const r = nd.radius;
  const gray = new Uint8Array(n);
  const chroma = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const R = rgb[p * 3];
    const G = rgb[p * 3 + 1];
    const B = rgb[p * 3 + 2];
    gray[p] = grayOf(R, G, B);
    chroma[p] = Math.max(R, G, B) - Math.min(R, G, B);
  }
  // Local mean by an integral image, windows clamped to the tile.
  const w1 = width + 1;
  const integral = new Float64Array(w1 * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x];
      integral[(y + 1) * w1 + x + 1] = integral[y * w1 + x + 1] + row;
    }
  }
  const mean = new Float64Array(n);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r) + 1;
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r) + 1;
      const sum = integral[y1 * w1 + x1] - integral[y0 * w1 + x1] - integral[y1 * w1 + x0] + integral[y0 * w1 + x0];
      mean[y * width + x] = sum / ((x1 - x0) * (y1 - y0));
    }
  }
  const minGray = nd.minGray[layer];
  const cand = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (mean[p] < minGray || chroma[p] > nd.maxChroma) continue;
      let lo = Infinity;
      let hi = -Infinity;
      for (let yy = Math.max(0, y - r); yy <= Math.min(height - 1, y + r); yy++)
        for (let xx = Math.max(0, x - r); xx <= Math.min(width - 1, x + r); xx++) {
          const v = mean[yy * width + xx];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      if (hi - lo <= nd.maxRange) cand[p] = 1;
    }
  // Connected areas of `inside(p)` pixels, in scan order; calls `take(area, touchesEdge)` per area.
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  const pixels = new Int32Array(n); // shared: each area is handed to `take` before the next one is collected
  const areas = (inside: (p: number) => boolean, take: (pixels: Int32Array, count: number, edge: boolean) => void) => {
    label.fill(0);
    for (let s = 0; s < n; s++) {
      if (label[s] || !inside(s)) continue;
      let top = 0;
      let count = 0;
      let edge = false;
      stack[top++] = s;
      label[s] = 1;
      while (top) {
        const p = stack[--top];
        pixels[count++] = p;
        const x = p % width;
        const y = (p - x) / width;
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
        const nb = [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, y > 0 ? p - width : -1, y < height - 1 ? p + width : -1];
        for (const q of nb) {
          if (q >= 0 && !label[q] && inside(q)) {
            label[q] = 1;
            stack[top++] = q;
          }
        }
      }
      take(pixels, count, edge);
    }
  };
  const dist = chessboardDistance(cand, width, height);
  const minThickness = nd.minThickness[layer];
  areas(
    (p) => cand[p] === 1,
    (pixels, count, edge) => {
      if (!edge) return;
      let thick = 0;
      for (let i = 0; i < count; i++) thick = Math.max(thick, dist[pixels[i]]);
      if (thick >= minThickness) for (let i = 0; i < count; i++) mask[pixels[i]] = 1;
    },
  );
  const sliver = nd.edgeSliver[layer];
  if (sliver) {
    const bright = new Uint8Array(n);
    for (let p = 0; p < n; p++) bright[p] = gray[p] >= sliver.minGray && chroma[p] <= nd.maxChroma ? 1 : 0;
    const bdist = chessboardDistance(bright, width, height);
    areas(
      (p) => bright[p] === 1,
      (pixels, count, edge) => {
        if (!edge) return;
        let thick = 0;
        let sum = 0;
        for (let i = 0; i < count; i++) {
          thick = Math.max(thick, bdist[pixels[i]]);
          sum += gray[pixels[i]];
        }
        if (thick >= sliver.minThickness && sum / count >= sliver.minMean) for (let i = 0; i < count; i++) mask[pixels[i]] = 1;
      },
    );
  }
  // Grow into the bright fringe, one 4-neighbour ring per step.
  for (let step = 0; step < nd.growSteps; step++) {
    const add: number[] = [];
    for (let p = 0; p < n; p++) {
      if (mask[p] || gray[p] < nd.growMinGray) continue;
      const x = p % width;
      if ((x > 0 && mask[p - 1]) || (x < width - 1 && mask[p + 1]) || (p >= width && mask[p - width]) || (p + width < n && mask[p + width]))
        add.push(p);
    }
    if (add.length === 0) break;
    for (const p of add) mask[p] = 1;
  }
  // Fill small islands enclosed by No_Data (not touching the tile edge).
  areas(
    (p) => mask[p] === 0,
    (pixels, count, edge) => {
      if (!edge && count <= nd.maxHole) for (let i = 0; i < count; i++) mask[pixels[i]] = 1;
    },
  );
  return mask;
}

/** Chessboard distance from each set pixel to the nearest unset pixel (pixels outside the tile count as set). */
function chessboardDistance(set: Uint8Array, width: number, height: number): Uint16Array {
  const BIG = 0xffff;
  const d = new Uint16Array(width * height);
  for (let p = 0; p < d.length; p++) d[p] = set[p] ? BIG : 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!d[p]) continue;
      let m: number = d[p];
      if (x > 0) m = Math.min(m, d[p - 1] + 1);
      if (y > 0) {
        m = Math.min(m, d[p - width] + 1);
        if (x > 0) m = Math.min(m, d[p - width - 1] + 1);
        if (x < width - 1) m = Math.min(m, d[p - width + 1] + 1);
      }
      d[p] = Math.min(BIG, m);
    }
  for (let y = height - 1; y >= 0; y--)
    for (let x = width - 1; x >= 0; x--) {
      const p = y * width + x;
      if (!d[p]) continue;
      let m: number = d[p];
      if (x < width - 1) m = Math.min(m, d[p + 1] + 1);
      if (y < height - 1) {
        m = Math.min(m, d[p + width] + 1);
        if (x < width - 1) m = Math.min(m, d[p + width + 1] + 1);
        if (x > 0) m = Math.min(m, d[p + width - 1] + 1);
      }
      d[p] = Math.min(BIG, m);
    }
  return d;
}

/**
 * The full Tone_Map of a raw width x height tile: the per-pixel `tonePixel` everywhere except the No_Data pixels,
 * which get `noDataPixel`. `toneTile` and the Hero_Builder both call this.
 */
export function toneTileRaw(rgb: Uint8Array, width: number, height: number, layer: AerialLayer): Uint8Array {
  const out = toneRaw(rgb, layer);
  const mask = noDataMask(rgb, width, height, layer);
  for (let p = 0; p < width * height; p++) {
    if (!mask[p]) continue;
    out.set(noDataPixel(p % width, Math.floor(p / width)), p * 3);
  }
  return out;
}

// ---------------------------------------------------------------- Tone_Version

/** Canonical JSON: object keys sorted, so the hash does not depend on key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** The string the Tone_Version hashes: algorithm version, TONE constants and Upstream_Layer names. */
export function toneVersionInput(): string {
  return canonical({ algorithm: TONE_ALGORITHM_VERSION, tone: TONE, upstream: UPSTREAM_LAYER });
}

/** FNV-1a 32-bit over UTF-16 code units (inputs are ASCII). Pure JS, so no Node crypto is needed. */
function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

let versionCache: string | undefined;

/** The Tone_Version: 8 lowercase hex digits. Changes whenever a Tone_Map constant or Upstream_Layer changes. */
export function toneVersion(): string {
  versionCache ??= fnv1a32(toneVersionInput()).toString(16).padStart(8, "0");
  return versionCache;
}

// ---------------------------------------------------------------- toneTile (sharp)

/**
 * Decodes an upstream tile, tones it and returns a 256 x 256 baseline JPEG of at most 45 KB, stepping the
 * quality down from 72. Throws when the bytes cannot be decoded or no quality fits the cap; the route turns
 * that into a Fallback_Tile.
 */
export async function toneTile(bytes: Uint8Array, layer: AerialLayer): Promise<Uint8Array> {
  const { rgb, width, height } = await decodeTileRgb(bytes);
  const toned = toneTileRaw(rgb, width, height, layer);
  const raw = { raw: { width, height, channels: 3 as const } };
  for (let q = JPEG_QUALITY_START; q >= JPEG_QUALITY_MIN; q -= JPEG_QUALITY_STEP) {
    // Encoded from raw pixels and without keepMetadata/withMetadata: the JPEG carries no EXIF, ICC or XMP.
    const jpeg = await sharp(toned, raw).jpeg({ quality: q }).toBuffer();
    if (jpeg.length <= MAX_TILE_BYTES) return new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.length);
  }
  throw new Error(`toned tile exceeds ${MAX_TILE_BYTES} bytes at quality ${JPEG_QUALITY_MIN}`);
}

/**
 * Decodes an upstream tile to 256 x 256 interleaved sRGB (resized first when it has another size; gray inputs are
 * spread to three channels). The step `toneTile` runs before toning; the Hero_Builder reuses it.
 */
export async function decodeTileRgb(bytes: Uint8Array): Promise<{ rgb: Uint8Array; width: number; height: number }> {
  let img = sharp(bytes, { failOn: "none" }).toColourspace("srgb");
  const meta = await sharp(bytes, { failOn: "none" }).metadata();
  if (meta.width !== TILE_SIZE || meta.height !== TILE_SIZE) {
    img = img.resize(TILE_SIZE, TILE_SIZE, { fit: "fill" });
  }
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const ch = info.channels;
  const rgb = new Uint8Array(n * 3);
  for (let p = 0; p < n; p++) {
    const s = p * ch;
    if (ch >= 3) {
      rgb[p * 3] = data[s];
      rgb[p * 3 + 1] = data[s + 1];
      rgb[p * 3 + 2] = data[s + 2];
    } else {
      rgb[p * 3] = rgb[p * 3 + 1] = rgb[p * 3 + 2] = data[s];
    }
  }
  return { rgb, width: info.width, height: info.height };
}
