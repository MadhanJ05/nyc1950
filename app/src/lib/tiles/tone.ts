// Tone_Map for the Tile_Proxy (nyc-map Req 9.1 to 9.5, 9.9, 9.10, 12.8; design section 2 "Toning").
//
// Historic layers (`1951`, `1924`) get the Duotone: gray value (fixed integer weights), fixed per-layer levels,
// a slightly soft contrast curve, then a 256-entry LUT onto the line from TONE.shadow (`--sepia`) to
// TONE.highlight (`--paper`). `today` gets the Muted_Tone: HSL saturation times 0.45 (at most half), the hue
// pulled toward the warm hue of the Duotone, and the lightness remapped into the Duotone's lightness range.
//
// Every output pixel is a fixed function of its own source pixel: no tile statistic, no blur, sharpen or
// other spatial step, so equal source pixels give equal outputs in any tile and adjacent tiles show no seam
// (Req 9.3). The one spatial step is a resize to 256 x 256 of an input of another size, done before toning.
// No grain, vignette or Lamp_Glow is baked in; the client draws those (Req 9.10). The JPEG is encoded from
// raw pixels, so no upstream metadata (EXIF, ICC, XMP) reaches it (Req 9.9).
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
  /** 0 = linear; higher flattens midtone contrast. End points stay fixed. */
  softness: number;
  /** Integer gray weights for R, G, B (sum 1000; Rec. 601). */
  grayWeights: [number, number, number];
  /** Muted_Tone saturation factor; at most 0.5 (Req 9.5). */
  mutedSaturation: number;
  /** Warm hue (degrees) the Muted_Tone pulls toward. */
  warmHueDeg: number;
  /** Fraction of the shortest hue arc to the warm hue that the Muted_Tone moves. */
  warmHuePull: number;
}

/** Bump when the toning algorithm changes without a constant changing. Part of the Tone_Version. */
export const TONE_ALGORITHM_VERSION = 1;

export const TONE: ToneConstants = Object.freeze({
  shadow: "#2E241B",
  highlight: "#F3EDE1",
  levels: Object.freeze({
    "1951": [10, 245] as [number, number],
    "1924": [18, 238] as [number, number],
    today: [0, 255] as [number, number],
  }),
  softness: 0.25,
  grayWeights: [299, 587, 114] as [number, number, number],
  mutedSaturation: 0.45,
  warmHueDeg: 34,
  warmHuePull: 0.3,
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
    const f = softCurve(applyLevels(g, levels));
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
 * Muted_Tone of one source pixel. Saturation is multiplied by TONE.mutedSaturation; the hue moves toward the
 * warm hue; the lightness is levelled, softened and placed in the shadow..highlight lightness range. If integer
 * rounding would lift the saturation above half the source's (only possible for nearly gray sources), the
 * pixel is output as the neutral gray of the same lightness, so Req 9.5 holds exactly on the integer output.
 */
export function mutedPixel(r: number, g: number, b: number): Rgb {
  const [h, s, l] = rgbToHsl(r, g, b);
  const lLo = hslLightness(hexToRgb(TONE.shadow));
  const lHi = hslLightness(hexToRgb(TONE.highlight));
  const l2 = lLo + (lHi - lLo) * softCurve(applyLevels(l * 255, TONE.levels.today));
  const delta = ((((TONE.warmHueDeg - h) % 360) + 540) % 360) - 180;
  const h2 = h + TONE.warmHuePull * delta;
  const s2 = s * TONE.mutedSaturation;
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
  const toned = toneRaw(rgb, layer);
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
