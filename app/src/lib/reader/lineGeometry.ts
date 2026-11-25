// Line_Geometry: where the 30 lines of a census Page are, as fractions of the page.
// Spec: .kiro/specs/page-reader/design.md sections 9, 22; requirements 8.9, 19.1-19.6, 19.15.
//
// Pure: no sharp, no I/O, no environment, no clock, no randomness. This is the ONLY file under
// app/src/lib/reader/ that holds the calibrated line positions (Req 19.1).
//
// Task 24.1 builds the constants, the types, the Calibrated_Geometry and the pixel/percent conversions.
// Task 24.2 adds `computeGeometry` (design 22.3): a phase-and-pitch fit of the printed rules, anchored by the end of the
// printed column lines, with a Geometry_Confidence test. It does not need the bold sample-line rules (they are on only
// some pages and sit at different lines on others).

import { canonicalJson } from "./prompts";

/** Changes whenever GEOMETRY_CONSTANTS change (Req 19.15). `geometry.lock.json` records the hash that goes with it. */
export const GEOMETRY_VERSION = "geo-2026-11-25b";

export const LINE_COUNT = 30;

/**
 * Every number that decides where a line is (design 22.2, 22.3, 22.5). Percentages are percent of the page width
 * or height, as the names say. Changing any value changes the hash in `geometry.lock.json`, and the lock test then
 * requires a new GEOMETRY_VERSION.
 */
export const GEOMETRY_CONSTANTS = deepFreeze({
  /** Algorithm id; a different detection method needs a new id and a new version (Req 19.15). */
  algorithm: "rule-strips-comb-2",

  /** Geometry measured by hand on sheet 7 of ED 31-533 (Req 19.2). Line n is centred at line1CentrePct + (n - 1) * pitchPct. */
  calibrated: {
    line1CentrePct: 28.5,
    pitchPct: 1.283,
    halfHeightPct: 0.78,
    xLeftPct: 6.0,
    xRightPct: 52.5,
  },

  /**
   * Rule strips (design 22.3 step 1). The schedule columns x 5%-50% are cut into `count` vertical strips. For each
   * strip and pixel row the mean grey level is taken, and the dip is how much darker the row is than the mean of the
   * `baseHalfPct` rows around it, measured on the mean of the `thinHalfPct` rows around it (a thin dark line).
   * The y range is where the rules of the schedule can lie.
   */
  strips: {
    xLeftPct: 5,
    xRightPct: 50,
    count: 24,
    yTopPct: 10,
    yBottomPct: 80,
    thinHalfPct: 0.04,
    baseHalfPct: 0.75,
    /** The x at which the fitted line positions are given (the middle of the Line_Crop, 6.0%-52.5%). */
    xRefPct: 29.25,
  },

  /**
   * Tilt (design 22.3 step 2). A scan can be rotated: the rules of one page then fall by `slope` rows per pixel column.
   * Each strip is shifted by slope x (its x - xRef) before the median over strips is taken (a rule is dark in most
   * strips, handwriting in few). The slope that makes the median profile sharpest is kept.
   */
  tilt: {
    maxSlope: 0.06,
    coarseStep: 0.004,
    fineStep: 0.001,
  },

  /** Rule strength (design 22.3 step 3). */
  rules: {
    /** A rule is the local maximum of the median profile within this many percent of the page height. */
    peakRadiusPct: 0.12,
    /** The profile is divided by `localGain` x its mean within `localHalfPitches` nominal pitches, but by at least `floorShare` x the `percentile` of the page. */
    localHalfPitches: 2.5,
    localGain: 3,
    floorShare: 0.3,
    percentile: 0.97,
    /** A rule counts as located when its strength is at least this. */
    locatedStrength: 0.25,
  },

  /**
   * End of the schedule (design 22.3 step 4). The printed column lines run through all 30 lines and end under line 30.
   * A pixel is "line-dark" when it is darker than the mean of its row neighbourhood (`neighbourHalfPct` of the width on
   * each side) by `darkRatio`; a column is "in a line" at a row when `runShare` of the rows within `windowHalfPitches`
   * nominal pitches are line-dark. E(y) is the number of such columns. The end strength at y is the fall of E from the
   * `edgeWinPitches` above y to the same distance below, relative to the E above (at least `edgeFloor` x the reference level).
   */
  columns: {
    xLeftPct: 6,
    xRightPct: 50,
    yTopPct: 10,
    yBottomPct: 85,
    neighbourHalfPct: 0.5,
    minNeighbourMean: 30,
    darkRatio: 0.1,
    windowHalfPitches: 0.5,
    runShare: 0.85,
    edgeWinPitches: 0.6,
    edgeGapPitches: 0.1,
    edgeFloor: 0.35,
    levelPercentile: 0.6,
    levelYTopPct: 35,
    levelYBottomPct: 60,
  },

  /**
   * Joint search of the line pitch p and the line 1 centre c1 (design 22.3 step 5). The grid has the rule positions
   * o + k p, k = 0..30 (o = c1 - p / 2). Score = interior (rules k = 1..29 weighted 1, the top rule k = 0 weighted
   * `topWeight`, the bottom rule k = 30 weighted `bottomWeight`, divided by the total weight)
   * - `exteriorWeight` x the mean strength at the positions just outside both ends (no rule above line 1 or below line 30)
   * + `edgeWeight` x 2 / total weight x the match of the column-line end with k = 30 + `edgeBiasPitch` (within `edgeTolPitch`,
   * strength capped at `edgeNorm`). The search window for c1 is wider than the confidence range so that a grid shifted
   * by a line is never the best in range.
   */
  search: {
    pitchMinPct: 1.155,
    pitchMaxPct: 1.411,
    pitchStepPct: 0.004,
    centreMinPct: 20.0,
    centreMaxPct: 37.0,
    centreStepPct: 0.04,
    topWeight: 5,
    bottomWeight: 2,
    exteriorWeight: 1,
    exteriorAbove: [-1, -2, -3],
    exteriorBelow: [31, 32, 33],
    edgeWeight: 6,
    edgeBiasPitch: -0.25,
    edgeTolPitch: 0.2,
    edgeNorm: 0.6,
    /** The runner-up for the margin is the best grid whose c1 differs from the best by at least this many pitches. */
    rivalMinPitch: 0.6,
  },

  /** Refinement (design 22.3 step 6): each k takes the strongest peak within `reachFirst` (then `reachNext`) pitches; least squares; `rounds` rounds. */
  refine: {
    rounds: 3,
    reachFirstPitch: 0.3,
    reachNextPitch: 0.15,
    minPoints: 10,
  },

  /** Geometry_Confidence test (design 22.3 step 7, Req 19.4). All of them must hold. */
  confidence: {
    /** Rules located by the refinement. */
    minRules: 18,
    /** Interior strength of the best grid (0..1). */
    minInterior: 0.5,
    /** Mean strength just outside both ends (a regular grid has no rule above line 1 or below line 30). */
    maxExterior: 0.2,
    /** Best score minus the score of the best rival grid (a different line number for the same rules). */
    minMargin: 0.02,
    maxResidualPitch: 0.2,
    pitchMinPct: 1.155,
    pitchMaxPct: 1.411,
    line1MinPct: 22.0,
    line1MaxPct: 35.0,
    /** The column-line end: strength, position of the strongest end within `endSearchPitch` of line 30's rule (in pitches), and the strongest rival 0.8-3.5 pitches away. */
    minEdgeStrength: 0.55,
    edgePosMinPitch: -0.7,
    edgePosMaxPitch: 0.3,
    endSearchPitch: 1.6,
    maxRivalRatio: 0.8,
    rivalNearPitch: 0.8,
    rivalFarPitch: 3.5,
    /** Rise of the fitted line across half the Line_Crop width, in pitches (a band is horizontal). */
    maxTiltPitch: 0.5,
  },

  /** A detected band reaches this many fitted pitches above and below its centre (design 22.3 step 8, Req 19.3). */
  bandHalfHeightFactor: 0.608,

  /** Line_Crop output settings (Req 8.4). */
  output: {
    widthPx: 1600,
    quality: 80,
  },
});

export type GeometryConstants = typeof GEOMETRY_CONSTANTS;

/** Fractions of the page width (`left`, `right`) and height (`top`, `bottom`), each between 0 and 1. */
export interface LineBand {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The 30 bands of a Page, line 1 first. */
export interface PageGeometry {
  v: 1;
  version: string;
  source: "detected" | "calibrated";
  bands: LineBand[];
}

/** One channel, row-major, 0 = black. */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** What the Geometry_Confidence test looked at (all of it re-checkable from these numbers, Req 20.4). Percentages are of the page height. */
export interface GeometryDiagnostics {
  /** Rules located by the refinement (0..31). */
  rules: number;
  pitchPct: number;
  line1Pct: number;
  /** Largest distance of a located rule from its fitted position, in pitches. */
  maxResidual: number;
  /** Rows per column of the rules (rotation of the scan). */
  slope: number;
  /** Rise of the fitted line across half the Line_Crop width, in pitches. */
  tiltPitch: number;
  interior: number;
  exterior: number;
  margin: number;
  edgeStrength: number;
  /** Position of the column-line end relative to the fitted rule k = 30, in pitches. */
  edgePosPitch: number;
  /** Strongest rival end 0.8-3.5 pitches from it, relative to the strength of the end. */
  edgeRivalRatio: number;
}

export interface PixelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LineBoxPct {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bands of a regular grid: line n centred at `line1CentrePct + (n - 1) * pitchPct`, `halfHeightPct` above and below. */
export function gridBands(line1CentrePct: number, pitchPct: number, halfHeightPct: number): LineBand[] {
  const { xLeftPct, xRightPct } = GEOMETRY_CONSTANTS.calibrated;
  const bands: LineBand[] = [];
  for (let n = 1; n <= LINE_COUNT; n++) {
    const centre = line1CentrePct + (n - 1) * pitchPct;
    bands.push({
      left: xLeftPct / 100,
      top: (centre - halfHeightPct) / 100,
      right: xRightPct / 100,
      bottom: (centre + halfHeightPct) / 100,
    });
  }
  return bands;
}

/** The geometry measured by hand (Req 19.2). A fresh object on every call. */
export function calibratedGeometry(): PageGeometry {
  const c = GEOMETRY_CONSTANTS.calibrated;
  return {
    v: 1,
    version: GEOMETRY_VERSION,
    source: "calibrated",
    bands: gridBands(c.line1CentrePct, c.pitchPct, c.halfHeightPct),
  };
}

/** Rule strips: per strip, the dip of every row of the y range, and the strip's centre as a fraction of the width. */
interface Strips {
  dips: Float32Array[];
  xc: Float64Array;
  /** First pixel row of the y range, and the number of rows. */
  y0: number;
  rows: number;
}

/** Box means of `a` over [i - half, i + half] clipped to the array, from a prefix sum `pre` (length n + 1). */
function boxMean(pre: Float64Array, n: number, i: number, half: number): number {
  const a = Math.max(0, i - half);
  const b = Math.min(n, i + half + 1);
  return (pre[b] - pre[a]) / (b - a);
}

/**
 * Design 22.3 step 1. Returns null when the page is too small for the strips (fewer than 8 columns per strip or
 * fewer than 100 rows in the y range).
 */
function ruleStrips(img: GrayImage): Strips | null {
  const { width: W, height: H, data } = img;
  const S = GEOMETRY_CONSTANTS.strips;
  const x0 = Math.floor((W * S.xLeftPct) / 100);
  const x1 = Math.floor((W * S.xRightPct) / 100);
  const y0 = Math.floor((H * S.yTopPct) / 100);
  const y1 = Math.floor((H * S.yBottomPct) / 100);
  const rows = y1 - y0;
  const sw = Math.floor((x1 - x0) / S.count);
  if (sw < 8 || rows < 100) return null;
  const thin = Math.max(1, Math.round((H * S.thinHalfPct) / 100));
  const base = Math.max(thin + 1, Math.round((H * S.baseHalfPct) / 100));
  const dips: Float32Array[] = [];
  const xc = new Float64Array(S.count);
  const mean = new Float64Array(rows);
  const pre = new Float64Array(rows + 1);
  for (let s = 0; s < S.count; s++) {
    const xs = x0 + s * sw;
    xc[s] = (xs + sw / 2) / W;
    for (let y = 0; y < rows; y++) {
      const row = (y + y0) * W + xs;
      let sum = 0;
      for (let x = 0; x < sw; x++) sum += data[row + x];
      mean[y] = sum / sw;
    }
    for (let i = 0; i < rows; i++) pre[i + 1] = pre[i] + mean[i];
    const dip = new Float32Array(rows);
    for (let y = 0; y < rows; y++) {
      const d = boxMean(pre, rows, y, base) - boxMean(pre, rows, y, thin);
      dip[y] = d > 0 ? d : 0;
    }
    dips.push(dip);
  }
  return { dips, xc, y0, rows };
}

/** The median over strips of the dips, each strip shifted by `slope` x (its x - xRef) pixels (design 22.3 step 2). */
function medianProfile(st: Strips, W: number, slope: number, out: Float32Array, tmp: Float32Array): void {
  const n = st.dips.length;
  const mid = (n - 1) >> 1;
  const xRef = GEOMETRY_CONSTANTS.strips.xRefPct / 100;
  const shift = new Int32Array(n);
  for (let j = 0; j < n; j++) shift[j] = Math.round(slope * (st.xc[j] - xRef) * W);
  for (let y = 0; y < st.rows; y++) {
    for (let j = 0; j < n; j++) {
      const yy = y + shift[j];
      tmp[j] = yy >= 0 && yy < st.rows ? st.dips[j][yy] : 0;
    }
    tmp.sort();
    out[y] = tmp[mid];
  }
}

function sumSquares(a: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return s / a.length;
}

/** Column-line end signal (design 22.3 step 4): E(y), and the end strength Sg(y) for every row of the y range. */
interface ColumnEnd {
  sg: Float32Array;
  y0: number;
  rows: number;
}

function columnEnd(img: GrayImage): ColumnEnd | null {
  const { width: W, height: H, data } = img;
  const C = GEOMETRY_CONSTANTS.columns;
  const nominal = (GEOMETRY_CONSTANTS.calibrated.pitchPct / 100) * H;
  const xa = Math.floor((W * C.xLeftPct) / 100);
  const xb = Math.floor((W * C.xRightPct) / 100);
  const y0 = Math.floor((H * C.yTopPct) / 100);
  const y1 = Math.floor((H * C.yBottomPct) / 100);
  const rows = y1 - y0;
  const cols = xb - xa;
  const bx = Math.max(3, Math.round((W * C.neighbourHalfPct) / 100));
  if (rows < 100 || cols < 40 || xa - bx < 0 || xb + bx > W) return null;

  // 1 where the pixel is darker than the mean of its row neighbourhood by darkRatio, then widened by one pixel each side.
  const bin = new Uint8Array(rows * cols);
  const pre = new Float64Array(cols + 2 * bx + 1);
  const span = 2 * bx + 1;
  for (let y = 0; y < rows; y++) {
    const row = (y + y0) * W + xa - bx;
    for (let i = 0; i < cols + 2 * bx; i++) pre[i + 1] = pre[i] + data[row + i];
    const out = y * cols;
    for (let x = 0; x < cols; x++) {
      const baseMean = (pre[x + 2 * bx + 1] - pre[x]) / span;
      const v = data[(y + y0) * W + xa + x];
      bin[out + x] = baseMean > C.minNeighbourMean && (baseMean - v) / baseMean > C.darkRatio ? 1 : 0;
    }
  }
  for (let y = 0; y < rows; y++) {
    const r = y * cols;
    let prev = 0;
    for (let x = 0; x < cols; x++) {
      const cur = bin[r + x];
      if (x + 1 < cols && bin[r + x + 1]) bin[r + x] = 1;
      if (prev) bin[r + x] = 1;
      prev = cur;
    }
  }

  // E(y): columns that are line-dark in at least runShare of the 2 half + 1 rows centred on y.
  const half = Math.max(1, Math.round(C.windowHalfPitches * nominal));
  const need = Math.ceil((2 * half + 1) * C.runShare);
  const E = new Float32Array(rows);
  const cnt = new Int32Array(cols);
  for (let y = 0; y < Math.min(rows, 2 * half + 1); y++) for (let x = 0; x < cols; x++) cnt[x] += bin[y * cols + x];
  for (let y = 0; y < rows; y++) {
    const c = y - half;
    if (c >= 1 && c + 2 * half < rows) {
      for (let x = 0; x < cols; x++) cnt[x] += bin[(c + 2 * half) * cols + x] - bin[(c - 1) * cols + x];
    }
    if (y >= half && y + half < rows) {
      let e = 0;
      for (let x = 0; x < cols; x++) if (cnt[x] >= need) e++;
      E[y] = e;
    }
  }

  const epre = new Float64Array(rows + 1);
  for (let i = 0; i < rows; i++) epre[i + 1] = epre[i] + E[i];
  const meanE = (a: number, b: number): number => {
    const lo = Math.max(0, a);
    const hi = Math.min(rows, b);
    return hi > lo ? (epre[hi] - epre[lo]) / (hi - lo) : 0;
  };
  const refLo = Math.max(0, Math.floor((H * C.levelYTopPct) / 100) - y0);
  const refHi = Math.min(rows, Math.floor((H * C.levelYBottomPct) / 100) - y0);
  if (refHi <= refLo) return null;
  const ref = Float32Array.from(E.subarray(refLo, refHi)).sort();
  const level = ref[Math.floor(ref.length * C.levelPercentile)] || 1;
  const win = Math.max(1, Math.round(C.edgeWinPitches * nominal));
  const gap = Math.round(C.edgeGapPitches * nominal);
  const sg = new Float32Array(rows);
  for (let y = 0; y < rows; y++) {
    const above = meanE(y - win - gap, y - gap);
    const below = meanE(y + gap, y + win + gap);
    const s = (above - below) / Math.max(above, C.edgeFloor * level);
    sg[y] = s > 0 ? s : 0;
  }
  return { sg, y0, rows };
}

interface Refined {
  /** Fitted pitch and line 1 centre, percent of the height. */
  pitch: number;
  line1: number;
  located: number;
  maxResidual: number;
}

/**
 * Line_Geometry of a decoded Page (design 22.3). Never throws. The Detected_Geometry is returned only when the
 * Geometry_Confidence test passes; otherwise the whole Calibrated_Geometry (Req 19.3-19.5). `rules` is the number of
 * printed rules located. `diagnostics` is null when no fit could be computed (a region too small, a blank page, a
 * malformed raster, no rule at all) and holds the numbers the confidence test used otherwise. A function of the pixels
 * and GEOMETRY_CONSTANTS only.
 */
export function computeGeometry(img: GrayImage): {
  geometry: PageGeometry;
  rules: number;
  diagnostics: GeometryDiagnostics | null;
} {
  const none = { geometry: calibratedGeometry(), rules: 0, diagnostics: null };
  try {
    const { width: W, height: H, data } = img;
    if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1 || !data || data.length < W * H) return none;
    const K = GEOMETRY_CONSTANTS;
    const st = ruleStrips(img);
    if (st === null) return none;
    const rows = st.rows;

    // Tilt: the slope with the sharpest median profile.
    const prof = new Float32Array(rows);
    const tmp = new Float32Array(st.dips.length);
    let bestSlope = 0;
    let bestSharp = -1;
    const tryTilt = (s: number): void => {
      medianProfile(st, W, s, prof, tmp);
      const v = sumSquares(prof);
      if (v > bestSharp) {
        bestSharp = v;
        bestSlope = s;
      }
    };
    const nCoarse = Math.round((2 * K.tilt.maxSlope) / K.tilt.coarseStep);
    for (let i = 0; i <= nCoarse; i++) tryTilt(-K.tilt.maxSlope + i * K.tilt.coarseStep);
    const centre = bestSlope;
    const nFine = Math.round(K.tilt.coarseStep / K.tilt.fineStep);
    for (let i = -nFine; i <= nFine; i++) tryTilt(centre + i * K.tilt.fineStep);
    medianProfile(st, W, bestSlope, prof, tmp);

    // Rule strength z(y): local maxima of the profile, normalised by the local level, 0..1.
    const R = K.rules;
    const r = Math.max(1, Math.round((H * R.peakRadiusPct) / 100));
    const cm = new Float32Array(rows);
    for (let y = 0; y < rows; y++) {
      let mx = 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        if (yy >= 0 && yy < rows && prof[yy] > mx) mx = prof[yy];
      }
      cm[y] = mx;
    }
    const sorted = Float32Array.from(cm).sort();
    const gscale = sorted[Math.floor(rows * R.percentile)];
    if (!(gscale > 0)) return none; // no rule candidate: a blank or uniform page
    const nominalRows = (K.calibrated.pitchPct / 100) * H;
    const lw = Math.max(1, Math.round(R.localHalfPitches * nominalRows));
    const cpre = new Float64Array(rows + 1);
    for (let i = 0; i < rows; i++) cpre[i + 1] = cpre[i] + cm[i];
    const z = new Float32Array(rows);
    for (let y = 0; y < rows; y++) {
      const local = boxMean(cpre, rows, y, lw);
      const v = cm[y] / Math.max(local * R.localGain, R.floorShare * gscale);
      z[y] = v < 1 ? v : 1;
    }
    const zAt = (pct: number): number => {
      const y = Math.round((pct / 100) * H - 0.5 - st.y0);
      return y < 0 || y >= rows ? 0 : z[y];
    };

    // Column-line end.
    const ce = columnEnd(img);
    if (ce === null) return none;
    const S = K.search;
    const edgeSig = new Float32Array(ce.rows);
    for (let y = 0; y < ce.rows; y++) {
      const v = ce.sg[y] / S.edgeNorm;
      edgeSig[y] = v < 1 ? v : 1;
    }
    const edgeAt = (pct: number, pitch: number): number => {
      const y0 = Math.round((pct / 100) * H - 0.5 - ce.y0);
      const t = Math.round(S.edgeTolPitch * pitch * 0.01 * H);
      let best = 0;
      for (let dy = -t; dy <= t; dy++) {
        const y = y0 + dy;
        if (y < 0 || y >= ce.rows) continue;
        const v = edgeSig[y] * (1 - Math.abs(dy) / (t + 1));
        if (v > best) best = v;
      }
      return best;
    };

    // Joint search of pitch and line 1 centre.
    const den = 29 + S.topWeight + S.bottomWeight;
    const nP = Math.round((S.pitchMaxPct - S.pitchMinPct) / S.pitchStepPct) + 1;
    const nC = Math.round((S.centreMaxPct - S.centreMinPct) / S.centreStepPct) + 1;
    const scores = new Float64Array(nP * nC);
    let bestScore = -Infinity;
    let bestA = 0;
    let bestB = 0;
    for (let a = 0; a < nP; a++) {
      const p = S.pitchMinPct + a * S.pitchStepPct;
      for (let b = 0; b < nC; b++) {
        const off = S.centreMinPct + b * S.centreStepPct - p / 2;
        let sum = 0;
        for (let k = 1; k <= 29; k++) sum += zAt(off + k * p);
        const interior = (sum + S.topWeight * zAt(off) + S.bottomWeight * zAt(off + 30 * p)) / den;
        let ext = 0;
        for (const k of S.exteriorAbove) ext += zAt(off + k * p);
        let extB = 0;
        for (const k of S.exteriorBelow) extB += zAt(off + k * p);
        const exterior = (ext / S.exteriorAbove.length + extB / S.exteriorBelow.length) / 2;
        const edge = edgeAt(off + (30 + S.edgeBiasPitch) * p, p);
        const score = interior - S.exteriorWeight * exterior + ((S.edgeWeight * 2) / den) * edge;
        scores[a * nC + b] = score;
        if (score > bestScore) {
          bestScore = score;
          bestA = a;
          bestB = b;
        }
      }
    }
    const bestPitch = S.pitchMinPct + bestA * S.pitchStepPct;
    const bestC1 = S.centreMinPct + bestB * S.centreStepPct;
    let rival = -Infinity;
    for (let a = 0; a < nP; a++) {
      for (let b = 0; b < nC; b++) {
        const c1 = S.centreMinPct + b * S.centreStepPct;
        if (Math.abs(c1 - bestC1) >= S.rivalMinPitch * bestPitch && scores[a * nC + b] > rival) rival = scores[a * nC + b];
      }
    }
    const margin = rival === -Infinity ? bestScore : bestScore - rival;
    // Interior and exterior of the best grid, for the confidence test.
    const off0 = bestC1 - bestPitch / 2;
    let sum0 = 0;
    for (let k = 1; k <= 29; k++) sum0 += zAt(off0 + k * bestPitch);
    const interior = (sum0 + S.topWeight * zAt(off0) + S.bottomWeight * zAt(off0 + 30 * bestPitch)) / den;
    let eA = 0;
    for (const k of S.exteriorAbove) eA += zAt(off0 + k * bestPitch);
    let eB = 0;
    for (const k of S.exteriorBelow) eB += zAt(off0 + k * bestPitch);
    const exterior = (eA / S.exteriorAbove.length + eB / S.exteriorBelow.length) / 2;

    // Refinement: least squares over the strongest peaks near each grid position.
    const F = K.refine;
    let pit = (bestPitch / 100) * H;
    let off = (off0 / 100) * H - 0.5 - st.y0;
    let pts: { k: number; y: number }[] = [];
    for (let round = 0; round < F.rounds; round++) {
      pts = [];
      const reach = (round === 0 ? F.reachFirstPitch : F.reachNextPitch) * pit;
      for (let k = 0; k <= LINE_COUNT; k++) {
        const g = off + k * pit;
        let by = -1;
        let bv = 0;
        const lo = Math.max(0, Math.ceil(g - reach));
        const hi = Math.min(rows - 1, Math.floor(g + reach));
        for (let y = lo; y <= hi; y++) {
          if (prof[y] > bv) {
            bv = prof[y];
            by = y;
          }
        }
        if (by >= 0 && z[by] >= R.locatedStrength) pts.push({ k, y: by });
      }
      if (pts.length < F.minPoints) break;
      const n = pts.length;
      let sk = 0;
      let sy = 0;
      let skk = 0;
      let sky = 0;
      for (const q of pts) {
        sk += q.k;
        sy += q.y;
        skk += q.k * q.k;
        sky += q.k * q.y;
      }
      const d = n * skk - sk * sk;
      if (d === 0) break;
      pit = (n * sky - sk * sy) / d;
      off = (sy - pit * sk) / n;
    }
    let maxResidual = 0;
    for (const q of pts) maxResidual = Math.max(maxResidual, Math.abs(q.y - (off + q.k * pit)) / pit);
    if (!Number.isFinite(pit) || !Number.isFinite(off) || pit <= 0) return { geometry: calibratedGeometry(), rules: pts.length, diagnostics: null };
    const fit: Refined = {
      pitch: (pit / H) * 100,
      line1: ((off + 0.5 * pit + st.y0 + 0.5) / H) * 100,
      located: pts.length,
      maxResidual,
    };

    // The column-line end against the fitted rule k = 30.
    const C = K.confidence;
    const k30 = off + 30 * pit + st.y0 - ce.y0; // row of the end signal
    let edgeStrength = -1;
    let edgeRow = 0;
    const eLo = Math.max(0, Math.round(k30 - C.endSearchPitch * pit));
    const eHi = Math.min(ce.rows - 1, Math.round(k30 + C.endSearchPitch * pit));
    for (let y = eLo; y <= eHi; y++) {
      if (ce.sg[y] > edgeStrength) {
        edgeStrength = ce.sg[y];
        edgeRow = y;
      }
    }
    if (edgeStrength < 0) edgeStrength = 0;
    let rivalStrength = 0;
    for (let y = 0; y < ce.rows; y++) {
      const dd = Math.abs(y - edgeRow) / pit;
      if (dd >= C.rivalNearPitch && dd <= C.rivalFarPitch && ce.sg[y] > rivalStrength) rivalStrength = ce.sg[y];
    }
    const edgePosPitch = (edgeRow - k30) / pit;
    const edgeRivalRatio = rivalStrength / Math.max(edgeStrength, 1e-6);
    const halfCropFrac = (K.calibrated.xRightPct - K.calibrated.xLeftPct) / 200;
    const tiltPitch = (Math.abs(bestSlope) * halfCropFrac * W) / pit;

    const diagnostics: GeometryDiagnostics = {
      rules: fit.located,
      pitchPct: fit.pitch,
      line1Pct: fit.line1,
      maxResidual: fit.maxResidual,
      slope: bestSlope,
      tiltPitch,
      interior,
      exterior,
      margin,
      edgeStrength,
      edgePosPitch,
      edgeRivalRatio,
    };
    const confident =
      fit.located >= C.minRules &&
      interior >= C.minInterior &&
      exterior <= C.maxExterior &&
      margin >= C.minMargin &&
      fit.maxResidual <= C.maxResidualPitch &&
      fit.pitch >= C.pitchMinPct &&
      fit.pitch <= C.pitchMaxPct &&
      fit.line1 >= C.line1MinPct &&
      fit.line1 <= C.line1MaxPct &&
      edgeStrength >= C.minEdgeStrength &&
      edgePosPitch >= C.edgePosMinPitch &&
      edgePosPitch <= C.edgePosMaxPitch &&
      edgeRivalRatio <= C.maxRivalRatio &&
      tiltPitch <= C.maxTiltPitch;
    if (!confident) return { geometry: calibratedGeometry(), rules: fit.located, diagnostics };
    return {
      geometry: {
        v: 1,
        version: GEOMETRY_VERSION,
        source: "detected",
        bands: gridBands(fit.line1, fit.pitch, K.bandHalfHeightFactor * fit.pitch),
      },
      rules: fit.located,
      diagnostics,
    };
  } catch {
    return none;
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * Integer pixel box that contains `band` on a W x H page: floor for `left` and `top`, ceil for `right` and
 * `bottom`, clamped to the page. Its edges differ from the band's by less than one pixel (Req 8.4, design 22.4).
 */
export function bandPixelBox(band: LineBand, W: number, H: number): PixelBox {
  if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1) {
    throw new RangeError("page size must be positive integers");
  }
  return {
    left: clamp(Math.floor(band.left * W), 0, W),
    top: clamp(Math.floor(band.top * H), 0, H),
    right: clamp(Math.ceil(band.right * W), 0, W),
    bottom: clamp(Math.ceil(band.bottom * H), 0, H),
  };
}

/** The Name_Side_Limit as a fraction of the page width (Req 23.1): no page-derived image outside the viewer goes right of it. */
export const NAME_SIDE_LIMIT = 0.525;

/**
 * The pixel box of a Line_Crop: `bandPixelBox`, with `right` clamped to `floor(W x 0.525)` so the crop never overshoots
 * the Name_Side_Limit by the rounding-outward pixel (Req 23.1, design 22.4). Only the right edge differs from
 * `bandPixelBox`, and only by less than one pixel.
 */
export function lineCropPixelBox(band: LineBand, W: number, H: number): PixelBox {
  const box = bandPixelBox(band, W, H);
  return { ...box, right: Math.min(box.right, Math.floor(W * NAME_SIDE_LIMIT)) };
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

/** The band as percentages of the page: x = left * 100, y = top * 100, w = (right - left) * 100, h = (bottom - top) * 100, 4 decimals. */
export function lineBoxPct(band: LineBand): LineBoxPct {
  return {
    x: round4(band.left * 100),
    y: round4(band.top * 100),
    w: round4((band.right - band.left) * 100),
    h: round4((band.bottom - band.top) * 100),
  };
}

/** The text the geometry lock hashes: the canonical JSON of GEOMETRY_CONSTANTS. The version string is not part of it. */
export function geometryLockInput(): string {
  return canonicalJson(GEOMETRY_CONSTANTS);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
