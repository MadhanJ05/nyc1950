// Synthetic census pages for the Line_Geometry tests (page-reader task 24.3, design 23.3, Req 20.6).
//
// Draws a GrayImage the way a schedule page looks to `computeGeometry` (algorithm rule-strips-comb-2):
//   - 31 horizontal rules (k = 0..30) across the schedule columns, at o + k * pitch, o = line1 - pitch / 2;
//     thin regular rules a few rows thick and, optionally, heavier "sample line" rules on chosen k;
//   - printed vertical column lines that run through the 30 lines and stop under line 30 (this end is the
//     signal that fixes the line number, so a grid without it is never accepted);
//   - optional decoy rules above the schedule (the column headings), optional tilt, optional seeded noise,
//     optional rotation by 90 degrees.
// Everything is a pure function of the options: the same options give the same bytes. No sharp, no I/O.
import type { GrayImage } from "../../../src/lib/reader/lineGeometry";

/** Printed rules reach a little beyond the profile columns (x 5%-50%), as on a real page. */
const RULE_X_LEFT = 0.04;
const RULE_X_RIGHT = 0.52;
/** Where column lines stand (fractions of the width), all inside x 6%-50%. */
export const COLUMN_X = [0.075, 0.12, 0.17, 0.23, 0.29, 0.34, 0.4, 0.45, 0.5];
/** x at which the grid positions are given (middle of the Line_Crop, 29.25%). */
const X_REF = 0.2925;

export interface SyntheticOptions {
  width?: number;
  height?: number;
  /** Centre of line 1, percent of the page height. Default 28.5. */
  line1Pct?: number;
  /** Line pitch, percent of the page height. Default 1.283. */
  pitchPct?: number;
  /** Which rules to draw, as k = 0..30 (rule k is the top of line k + 1; k = 30 is the bottom of line 30). Default all 31. */
  rules?: number[];
  /** Rules drawn heavier (thicker and darker), a subset of k. Default none. */
  heavy?: number[];
  /** Thickness in rows of a regular rule and of a heavy rule. Default 3 and 5. */
  thickness?: number;
  heavyThickness?: number;
  /**
   * Column lines. `false`: none. Otherwise the end of each of the 9 column lines, in pitches below the rule k = 30
   * (negative: above it), either one number for all or one per column. Default 0: they stop at the rule under line 30.
   */
  columns?: false | number | number[];
  /** Decoy rules above the schedule: how many heavy rules to draw in the headings, at irregular distances above rule 0. Default 0. */
  decoys?: number;
  /** Rows the rules fall per pixel column (the scan is rotated); column line ends follow it. Default 0. */
  slope?: number;
  /** Grey of the page, of a thin rule and of a heavy rule. Default 255, 70, 30. */
  background?: number;
  ruleGrey?: number;
  heavyGrey?: number;
  /** Uniform noise from a fixed seed, added to every pixel: value + (u - 0.5) * 2 * amplitude, clamped to 0..255. */
  noise?: { seed: number; amplitude: number };
  /** Rotate the finished page by 90 degrees clockwise (width and height swap). */
  rotate90?: boolean;
}

export interface SyntheticPage {
  image: GrayImage;
  /** Drawn centres of lines 1..30, percent of the page height of the UNROTATED page, at x = 29.25%. */
  centresPct: number[];
  pitchPct: number;
  line1Pct: number;
}

/** Decoys sit at these distances above rule 0, in pitches: more than 3 pitches away (outside the exterior test) and irregular. */
export const DECOY_OFFSETS_PITCH = [3.9, 6.6, 9.3, 12.8];

/** mulberry32: a small seeded generator, so a noise page is the same on every run. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    return mulberryOut(a);
  };
}

/** The output step of mulberry32 for state `a` (already advanced). Shared by the per-pixel loops below, which keep the
 * state in a local variable instead of calling a closure 5 million times a page (about 40% faster, same numbers). */
function mulberryOut(a: number): number {
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const ALL_RULES = Array.from({ length: 31 }, (_, k) => k);

/** `count` rules drawn out of 31: both ends (k = 0 and 30) and then evenly spread interior rules. */
export function ruleSubset(count: number): number[] {
  if (count >= 31) return ALL_RULES.slice();
  if (count <= 2) return [0, 30].slice(0, Math.max(0, count));
  const out = new Set<number>([0, 30]);
  const inner = count - 2;
  for (let i = 0; i < inner; i++) out.add(1 + Math.floor(((i + 0.5) * 29) / inner));
  // Rounding can collide: top up with the lowest unused k.
  for (let k = 1; out.size < count; k++) out.add(k);
  return [...out].sort((a, b) => a - b);
}

export function drawSyntheticPage(opts: SyntheticOptions = {}): SyntheticPage {
  const W = opts.width ?? 2000;
  const H = opts.height ?? 2400;
  const line1 = opts.line1Pct ?? 28.5;
  const pitch = opts.pitchPct ?? 1.283;
  const rules = opts.rules ?? ALL_RULES;
  const heavy = new Set(opts.heavy ?? []);
  const thin = opts.thickness ?? 3;
  const thick = opts.heavyThickness ?? 5;
  const bg = opts.background ?? 255;
  const greyThin = opts.ruleGrey ?? 70;
  const greyHeavy = opts.heavyGrey ?? 30;
  const slope = opts.slope ?? 0;
  const data = new Uint8Array(W * H).fill(bg);

  const off = line1 - pitch / 2; // percent of the height: rule k at off + k * pitch
  const xRef = X_REF * W;
  const x0 = Math.floor(W * RULE_X_LEFT);
  const x1 = Math.floor(W * RULE_X_RIGHT);
  /** First row of a mark of `t` rows centred on y (continuous coordinates, row r covers [r, r + 1)). */
  const startRow = (yc: number, t: number) => Math.round(yc - t / 2);
  const hline = (yc: number, t: number, grey: number) => {
    for (let x = x0; x < x1; x++) {
      const s = startRow(yc + slope * (x - xRef), t);
      for (let y = s; y < s + t; y++) if (y >= 0 && y < H) data[y * W + x] = grey;
    }
  };

  const yOf = (k: number) => ((off + k * pitch) / 100) * H;
  for (const k of rules) hline(yOf(k), heavy.has(k) ? thick : thin, heavy.has(k) ? greyHeavy : greyThin);
  const nDecoys = Math.min(opts.decoys ?? 0, DECOY_OFFSETS_PITCH.length);
  for (let i = 0; i < nDecoys; i++) hline(yOf(0) - ((DECOY_OFFSETS_PITCH[i] * pitch) / 100) * H, thick, greyHeavy);

  if (opts.columns !== false) {
    const ends = Array.isArray(opts.columns)
      ? opts.columns
      : COLUMN_X.map(() => (typeof opts.columns === "number" ? opts.columns : 0));
    const top = Math.round(H * 0.12);
    const w = Math.max(2, Math.round(W * 0.0015));
    COLUMN_X.forEach((fx, i) => {
      const xs = Math.round(W * fx);
      const endPitch = ends[i % ends.length];
      for (let x = xs; x < xs + w; x++) {
        const end = Math.round(yOf(30) + (endPitch * pitch * H) / 100 + slope * (x - xRef) + thin / 2);
        for (let y = top; y < end; y++) if (y >= 0 && y < H) data[y * W + x] = greyThin;
      }
    });
  }

  if (opts.noise) {
    let state = opts.noise.seed >>> 0; // seededRandom(opts.noise.seed), inlined
    const a = opts.noise.amplitude;
    for (let i = 0; i < data.length; i++) {
      state = (state + 0x6d2b79f5) >>> 0;
      const v = data[i] + (mulberryOut(state) - 0.5) * 2 * a;
      data[i] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
  }

  const centresPct = Array.from({ length: 30 }, (_, n) => line1 + n * pitch);
  let image: GrayImage = { width: W, height: H, data };
  if (opts.rotate90) image = rotate90(image);
  return { image, centresPct, pitchPct: pitch, line1Pct: line1 };
}

/** Rotate 90 degrees clockwise: pixel (x, y) goes to (H - 1 - y, x). */
export function rotate90(img: GrayImage): GrayImage {
  const { width: W, height: H, data } = img;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[x * H + (H - 1 - y)] = data[y * W + x];
  return { width: H, height: W, data: out };
}

/** A page of one grey level. */
export function blankPage(width = 2000, height = 2400, grey = 255): GrayImage {
  return { width, height, data: new Uint8Array(width * height).fill(grey) };
}

/** A page of uniform noise over the whole grey range, from a fixed seed. */
export function noisePage(seed: number, width = 2000, height = 2400): GrayImage {
  let state = seed >>> 0; // seededRandom(seed), inlined
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    state = (state + 0x6d2b79f5) >>> 0;
    data[i] = Math.floor(mulberryOut(state) * 256);
  }
  return { width, height, data };
}

/**
 * The six pages of the geometry snapshot (design 22.5 and 23.3, Req 19.15): a grid that passes the confidence test and
 * five that fall back. The names and the drawings are part of the committed snapshot: changing either changes it.
 */
export const SNAPSHOT_PAGE_NAMES = [
  "calibrated_grid",
  "blank",
  "rotated",
  "fewer_than_18_rules",
  "pitch_out_of_range",
  "line1_out_of_range",
] as const;

export function snapshotPages(): { name: (typeof SNAPSHOT_PAGE_NAMES)[number]; image: GrayImage }[] {
  return [
    { name: "calibrated_grid", image: drawSyntheticPage().image },
    { name: "blank", image: blankPage() },
    { name: "rotated", image: drawSyntheticPage({ rotate90: true }).image },
    { name: "fewer_than_18_rules", image: drawSyntheticPage({ rules: ruleSubset(17) }).image },
    { name: "pitch_out_of_range", image: drawSyntheticPage({ pitchPct: 1.283 * 1.12 }).image },
    { name: "line1_out_of_range", image: drawSyntheticPage({ line1Pct: 18 }).image },
  ];
}

/** Band centre (mean of top and bottom) as percent of the page height. */
export const bandCentrePct = (b: { top: number; bottom: number }): number => ((b.top + b.bottom) / 2) * 100;
