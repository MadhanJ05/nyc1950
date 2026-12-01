// Tone_Map for the Tile_Proxy (nyc-map Req 9, 56, 57; design section 2 "Toning" and section 23).
//
// Historic layers (`1951`, `1924`) get the Colour_Tone (Req 56, owner direction 26 Nov 2026): each pixel's lightness
// comes from its own gray value through fixed per-layer levels, a soft curve and a gamma (constants frozen from the
// Fixture_Tile_Set, never measured per tile), and its colour from the ramp of its Map_Class in the steering's "Map
// palettes" table. The Map_Classes come from Class_Masks rasterised from the Colour_Mask_Data in world coordinates
// (lib/tiles/masks.ts), so two tiles agree at their edge and no seam shows. Built areas mix the stone and brick ramps by
// the pixel's own lightness; water is calmed by compressing its lightness; streets (zoom 15+) lie at 55 % over the rest.
// No colour is invented and none comes from a model.
//
// `today` gets the Light_Grade: hue kept, saturation at 85 %, lightness through fixed levels, so today stays true colour.
// The Original_View (`tone=original`, Req 57) is the gray value through the levels only, as a single-channel JPEG.
//
// No_Data (historic layers only): the blank near-white areas the 1951 and 1924 surveys never photographed (New Jersey,
// the outer harbour) are found from the tile's own pixels, never by place: a pixel is No_Data when its local mean is
// near-white, it is low-chroma, its neighbourhood is flat, and it is connected to a flat near-white area that reaches
// the tile edge. They are drawn as `--ink` with a fixed, position-seeded grain (`noDataPixel`), last, over everything.
// Apart from that grain, no grain, vignette or Lamp_Glow is baked in (Req 9.10). The JPEG is encoded from raw pixels,
// so no upstream metadata (EXIF, ICC, XMP) reaches it (Req 9.9).
//
// Server only (sharp). The pure per-pixel functions below are exported for the property tests.

import sharp from "sharp";
import { classMasks, colourMasksSha8, landCoverage, loadColourMasks, type TileMasks } from "./masks";
import { UPSTREAM_LAYER } from "./tms";
import type { AerialLayer } from "./validate";

export type Rgb = [number, number, number];
export type HistoricLayer = Exclude<AerialLayer, "today">;
export type MapClassRamp = "stone" | "brick" | "street" | "park" | "water";

export interface ToneConstants {
  /** Input black and white points (0 to 255) per layer: gray for historic layers, HSL lightness for `today`. */
  levels: Record<AerialLayer, [number, number]>;
  /** Midtone exponent per layer, applied after the soft curve: t^gamma. */
  gamma: Record<AerialLayer, number>;
  /** 0 = linear; higher flattens midtone contrast. End points stay fixed. */
  softness: number;
  /** Integer gray weights for R, G, B (sum 1000; Rec. 601). */
  grayWeights: [number, number, number];
  /** The Colour_Tone ramps, dark to light: `.kiro/steering/design-system.md` "Map palettes", colour photo table. */
  ramps: Record<MapClassRamp, readonly string[]>;
  /** The Colour_Tone mixing constants (design 23.4). */
  colour: {
    brickWeight: number;
    brickLo: number;
    brickHi: number;
    waterMid: number;
    waterGain: number;
    streetAlpha: number;
  };
  /** Light_Grade saturation factor for `today` (Req 56.10). */
  lightGradeSaturation: number;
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
export const TONE_ALGORITHM_VERSION = 4;

export const TONE: ToneConstants = Object.freeze({
  levels: Object.freeze({
    "1951": [49, 226] as [number, number],
    "1924": [36, 207] as [number, number],
    today: [16, 244] as [number, number],
  }),
  gamma: Object.freeze({ "1951": 1.15, "1924": 1.15, today: 1.05 }),
  softness: 0.15,
  grayWeights: [299, 587, 114] as [number, number, number],
  ramps: Object.freeze({
    stone: Object.freeze(["#1A1918", "#4A4540", "#8F857A", "#D4CABB", "#F5F0E7"]),
    brick: Object.freeze(["#1B1614", "#4D3A32", "#8E6C5C", "#CFB7A5", "#F1E7DD"]),
    street: Object.freeze(["#222325", "#5D5F60", "#9C9D9A", "#E6E6E2"]),
    park: Object.freeze(["#141C15", "#2C3F2C", "#5A7550", "#A3B38A", "#DDE3C8"]),
    water: Object.freeze(["#0C1F27", "#1B3C48", "#356170", "#7FA3AD"]),
  }),
  colour: Object.freeze({ brickWeight: 0.65, brickLo: 0.3, brickHi: 0.75, waterMid: 0.3, waterGain: 0.45, streetAlpha: 0.55 }),
  lightGradeSaturation: 0.85,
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
const clamp255 = (v: number): number => Math.min(255, Math.max(0, Math.round(v)));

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
 * midtone slope is 1 - softness * (1 - 2/pi).
 */
export function softCurve(t: number, softness = TONE.softness): number {
  const x = clamp01(t);
  return (1 - softness) * x + softness * (0.5 + Math.asin(2 * x - 1) / Math.PI);
}

/** The Colour_Tone lightness t in [0, 1] of a gray value on a historic layer. */
export function lightnessOf(gray: number, layer: HistoricLayer): number {
  return softCurve(applyLevels(gray, TONE.levels[layer])) ** TONE.gamma[layer];
}

/** A ramp's colour at t in [0, 1]: its stops spaced evenly, linear in sRGB, unrounded. */
export function rampAt(stops: readonly Rgb[], t: number): [number, number, number] {
  const x = clamp01(t) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = stops[i];
  const b = stops[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

const smoothstep = (lo: number, hi: number, t: number): number => {
  const x = clamp01((t - lo) / (hi - lo));
  return x * x * (3 - 2 * x);
};
const mix = (a: readonly number[], b: readonly number[], w: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * w,
  a[1] + (b[1] - a[1]) * w,
  a[2] + (b[2] - a[2]) * w,
];

const RAMPS: Readonly<Record<MapClassRamp, readonly Rgb[]>> = Object.freeze(
  Object.fromEntries(Object.entries(TONE.ramps).map(([k, v]) => [k, Object.freeze(v.map(hexToRgb))])) as Record<
    MapClassRamp,
    readonly Rgb[]
  >,
);

/** The four class colours of one gray value on a historic layer (unrounded), cached per layer and gray. */
interface ClassColours {
  built: [number, number, number];
  park: [number, number, number];
  street: [number, number, number];
  water: [number, number, number];
}
const classLut = new Map<HistoricLayer, readonly ClassColours[]>();

export function classColours(gray: number, layer: HistoricLayer): ClassColours {
  let lut = classLut.get(layer);
  if (!lut) {
    const C = TONE.colour;
    const out: ClassColours[] = [];
    for (let g = 0; g < 256; g++) {
      const t = lightnessOf(g, layer);
      const wb = C.brickWeight * (1 - smoothstep(C.brickLo, C.brickHi, t));
      const tw = clamp01(C.waterMid + C.waterGain * (t - C.waterMid));
      out.push(
        Object.freeze({
          built: mix(rampAt(RAMPS.stone, t), rampAt(RAMPS.brick, t), wb),
          park: rampAt(RAMPS.park, t),
          street: rampAt(RAMPS.street, t),
          water: rampAt(RAMPS.water, tw),
        }),
      );
    }
    lut = Object.freeze(out);
    classLut.set(layer, lut);
  }
  return lut[gray];
}

/**
 * The Colour_Tone of one source pixel (before No_Data), with coverages 0..1 of water, park and street (street 0 below
 * zoom 15): built, then park over it, then water, then the street at 55 % where there is no water (design 23.4).
 */
export function colourPixel(r: number, g: number, b: number, layer: HistoricLayer, water = 0, park = 0, street = 0): Rgb {
  const c = classColours(grayOf(r, g, b), layer);
  let out = c.built;
  if (park > 0) out = mix(out, c.park, park);
  if (water > 0) out = mix(out, c.water, water);
  if (street > 0) out = mix(out, c.street, TONE.colour.streetAlpha * street * (1 - water));
  return [clamp255(out[0]), clamp255(out[1]), clamp255(out[2])];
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

/**
 * The Light_Grade of one `today` pixel (Req 56.10): hue kept, saturation times TONE.lightGradeSaturation, lightness
 * levelled and through the `today` gamma. If integer rounding would lift the saturation above the source's (only
 * possible for nearly gray sources), the neutral gray of the same lightness is returned, so saturation never rises.
 */
export function lightGradePixel(r: number, g: number, b: number): Rgb {
  const [h, s, l] = rgbToHsl(r, g, b);
  const l2 = applyLevels(l * 255, TONE.levels.today) ** TONE.gamma.today;
  const out = hslToRgb(h, s * TONE.lightGradeSaturation, l2).map(clamp255) as Rgb;
  if (rgbToHsl(out[0], out[1], out[2])[1] <= s + 1e-9) return out;
  const gray = clamp255(l2 * 255);
  return [gray, gray, gray];
}

/** The Original_View gray of one source pixel (Req 57.2): the gray value through the layer's levels only. */
export function originalGray(r: number, g: number, b: number, layer: HistoricLayer): number {
  return clamp255(255 * applyLevels(grayOf(r, g, b), TONE.levels[layer]));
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
  // The spread (max - min) of the local mean over each pixel's window, by separable sliding passes: the minimum over a
  // rectangle is the minimum over its rows of each row's minimum, so this equals the direct 7 x 7 scan exactly.
  const rowLo = new Float64Array(n);
  const rowHi = new Float64Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let xx = Math.max(0, x - r); xx <= Math.min(width - 1, x + r); xx++) {
        const v = mean[y * width + xx];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      rowLo[y * width + x] = lo;
      rowHi[y * width + x] = hi;
    }
  const cand = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (mean[p] < minGray || chroma[p] > nd.maxChroma) continue;
      let lo = Infinity;
      let hi = -Infinity;
      for (let yy = Math.max(0, y - r); yy <= Math.min(height - 1, y + r); yy++) {
        const q = yy * width + x;
        if (rowLo[q] < lo) lo = rowLo[q];
        if (rowHi[q] > hi) hi = rowHi[q];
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
 * The Tone_Map of one source pixel with no Class_Mask coverage: the Light_Grade for `today`, the Colour_Tone's `built`
 * colour for a historic layer. Property 6 (a pure per-pixel function) is stated on this.
 */
export function tonePixel(r: number, g: number, b: number, layer: AerialLayer): Rgb {
  return layer === "today" ? lightGradePixel(r, g, b) : colourPixel(r, g, b, layer);
}

/** `tonePixel` over a raw interleaved RGB buffer (no spatial step, no masks). */
export function toneRaw(rgb: Uint8Array, layer: AerialLayer): Uint8Array {
  return layer === "today" ? lightGradeRaw(rgb) : colourRaw(rgb, layer, null);
}

/** A tile address for the Class_Masks: zoom and tile column and row. */
export interface MaskAddress {
  z: number;
  x: number;
  y: number;
}

/** The Class_Masks of a tile address, or null when the Colour_Mask_Data cannot be read (built colour everywhere). */
export function masksFor(addr: MaskAddress | undefined, size: number): TileMasks | null {
  if (!addr || size !== TILE_SIZE) return null;
  try {
    return classMasks(loadColourMasks(), addr.z, addr.x, addr.y);
  } catch {
    return null;
  }
}

/** The Colour_Tone of a raw historic tile with its masks (null: built everywhere), before No_Data. */
export function colourRaw(rgb: Uint8Array, layer: HistoricLayer, masks: TileMasks | null): Uint8Array {
  // `colourPixel` inlined with no allocation per pixel (the CPU budget, Req 56.8); the same arithmetic in the same order,
  // so the output equals `colourPixel` pixel for pixel (tests/tiles/colourTone.property.test.ts checks it).
  const out = new Uint8Array(rgb.length);
  classColours(0, layer);
  const lut = classLut.get(layer)!;
  const alpha = TONE.colour.streetAlpha;
  const wm = masks?.water;
  const pm = masks?.park;
  const sm = masks?.street ?? null;
  for (let p = 0, i = 0; i < rgb.length; p++, i += 3) {
    const c = lut[grayOf(rgb[i], rgb[i + 1], rgb[i + 2])];
    let r0 = c.built[0];
    let g0 = c.built[1];
    let b0 = c.built[2];
    const k = pm ? pm[p] / 255 : 0;
    if (k > 0) {
      r0 += (c.park[0] - r0) * k;
      g0 += (c.park[1] - g0) * k;
      b0 += (c.park[2] - b0) * k;
    }
    const w = wm ? wm[p] / 255 : 0;
    if (w > 0) {
      r0 += (c.water[0] - r0) * w;
      g0 += (c.water[1] - g0) * w;
      b0 += (c.water[2] - b0) * w;
    }
    const st = sm ? sm[p] / 255 : 0;
    if (st > 0) {
      const a = alpha * st * (1 - w);
      r0 += (c.street[0] - r0) * a;
      g0 += (c.street[1] - g0) * a;
      b0 += (c.street[2] - b0) * a;
    }
    out[i] = clamp255(r0);
    out[i + 1] = clamp255(g0);
    out[i + 2] = clamp255(b0);
  }
  return out;
}

/** The Light_Grade of a raw `today` tile. */
export function lightGradeRaw(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i += 3) {
    const c = lightGradePixel(rgb[i], rgb[i + 1], rgb[i + 2]);
    out[i] = c[0];
    out[i + 1] = c[1];
    out[i + 2] = c[2];
  }
  return out;
}

/**
 * No_Data never lies on Manhattan land (nyc-map task 20, Req 9.10 as amended 29 Nov 2026): the 1951 survey photographed
 * all of it, and a flat bright roof cut by a tile edge passes the pixel test. Clears the mask wherever the Land_Mask
 * covers at least half a pixel within LAND_REACH px (the district outlines are simplified one by one, so hairline
 * cracks open between neighbours; the reach closes them and moves the island's edge out by at most that much). Runs
 * only when the mask has a pixel and the tile has an address; without the Colour_Mask_Data the mask is kept as it is.
 */
export const LAND_REACH = 2;

export function keepLandPhotographed(mask: Uint8Array, addr: MaskAddress | undefined, width: number, height: number): void {
  if (!addr || width !== TILE_SIZE || height !== TILE_SIZE || !mask.includes(1)) return;
  let land: Uint8Array;
  try {
    land = landCoverage(loadColourMasks(), addr.z, addr.x, addr.y);
  } catch {
    return;
  }
  const r = LAND_REACH;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!mask[p]) continue;
      search: for (let dy = Math.max(0, y - r); dy <= Math.min(height - 1, y + r); dy++) {
        for (let dx = Math.max(0, x - r); dx <= Math.min(width - 1, x + r); dx++) {
          if (land[dy * width + dx] >= 128) {
            mask[p] = 0;
            break search;
          }
        }
      }
    }
  }
}

/**
 * The full Tone_Map of a raw width x height tile: the Light_Grade for `today`; for a historic layer the Colour_Tone
 * over the Class_Masks of `addr`, then `noDataPixel` on the No_Data pixels. `toneTile` and the Hero_Builder call this.
 */
export function toneTileRaw(rgb: Uint8Array, width: number, height: number, layer: AerialLayer, addr?: MaskAddress): Uint8Array {
  if (layer === "today") return lightGradeRaw(rgb);
  const out = colourRaw(rgb, layer, masksFor(addr, width === height ? width : -1));
  const mask = noDataMask(rgb, width, height, layer);
  keepLandPhotographed(mask, addr, width, height);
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

/** The string the Tone_Version hashes: algorithm version, TONE constants, Upstream_Layer names and the Colour_Mask_Data. */
export function toneVersionInput(masksSha8 = colourMasksSha8()): string {
  return canonical({ algorithm: TONE_ALGORITHM_VERSION, masks: masksSha8, tone: TONE, upstream: UPSTREAM_LAYER });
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

/** The Tone_Version: 8 lowercase hex digits. Changes with a Tone_Map constant, the algorithm, an Upstream_Layer or the masks. */
export function toneVersion(): string {
  versionCache ??= fnv1a32(toneVersionInput()).toString(16).padStart(8, "0");
  return versionCache;
}

// ---------------------------------------------------------------- toneTile (sharp)

/** The Tile_Proxy's tone modes: the Tone_Map, or the Original_View of a historic layer (Req 57.2). */
export type ToneMode = "colour" | "original";

async function encodeWithinCap(raw: Uint8Array, width: number, height: number, channels: 1 | 3): Promise<Uint8Array> {
  for (let q = JPEG_QUALITY_START; q >= JPEG_QUALITY_MIN; q -= JPEG_QUALITY_STEP) {
    // Encoded from raw pixels and without keepMetadata/withMetadata: the JPEG carries no EXIF, ICC or XMP.
    const img = sharp(raw, { raw: { width, height, channels } });
    const jpeg = await (channels === 1 ? img.toColourspace("b-w") : img).jpeg({ quality: q }).toBuffer();
    if (jpeg.length <= MAX_TILE_BYTES) return new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.length);
  }
  throw new Error(`toned tile exceeds ${MAX_TILE_BYTES} bytes at quality ${JPEG_QUALITY_MIN}`);
}

let inkTilePromise: Promise<Uint8Array> | null = null;

/**
 * The `--ink` ground with the No_Data grain (`noDataPixel`) as a served 256 x 256 JPEG, encoded once per instance. The
 * Tile_Proxy answers it for a tile outside its layer's survey (`outsideSurvey`), with no upstream or fixture read.
 */
export function inkTile(): Promise<Uint8Array> {
  inkTilePromise ??= (async () => {
    const raw = new Uint8Array(TILE_SIZE * TILE_SIZE * 3);
    for (let p = 0; p < TILE_SIZE * TILE_SIZE; p++) raw.set(noDataPixel(p % TILE_SIZE, Math.floor(p / TILE_SIZE)), p * 3);
    return encodeWithinCap(raw, TILE_SIZE, TILE_SIZE, 3);
  })();
  return inkTilePromise;
}

/**
 * Decodes an upstream tile, tones it and returns a 256 x 256 baseline JPEG of at most 45 KB, stepping the quality down
 * from 72. `addr` gives the Class_Masks of a historic tile. `mode: "original"` (historic layers only) returns the
 * Original_View, a single-channel JPEG. Throws when the bytes cannot be decoded or no quality fits the cap; the route
 * turns that into a Fallback_Tile.
 */
export async function toneTile(bytes: Uint8Array, layer: AerialLayer, addr?: MaskAddress, mode: ToneMode = "colour"): Promise<Uint8Array> {
  const { rgb, width, height } = await decodeTileRgb(bytes);
  if (mode === "original" && layer !== "today") {
    const gray = new Uint8Array(width * height);
    for (let p = 0, i = 0; p < gray.length; p++, i += 3) gray[p] = originalGray(rgb[i], rgb[i + 1], rgb[i + 2], layer);
    return encodeWithinCap(gray, width, height, 1);
  }
  return encodeWithinCap(toneTileRaw(rgb, width, height, layer, addr), width, height, 3);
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
