// computeGeometry on drawn pages (page-reader task 24.3, design 23.3, Req 19.3-19.6, 20.6).
// Pages come from helpers/syntheticPage.ts: 31 rules across the schedule columns and printed column lines that stop
// under line 30. Offline, no sharp, no network. Property 54 (generated grids) is task 24.7, not this file.
import { describe, expect, it } from "vitest";
import {
  GEOMETRY_CONSTANTS,
  GEOMETRY_VERSION,
  calibratedGeometry,
  computeGeometry,
  type GeometryDiagnostics,
  type GrayImage,
} from "../../src/lib/reader/lineGeometry";
import {
  bandCentrePct,
  blankPage,
  drawSyntheticPage,
  noisePage,
  ruleSubset,
  type SyntheticOptions,
} from "./helpers/syntheticPage";

const C = GEOMETRY_CONSTANTS.confidence;
const CAL_PITCH = GEOMETRY_CONSTANTS.calibrated.pitchPct;
const CAL_LINE1 = GEOMETRY_CONSTANTS.calibrated.line1CentrePct;

/** Largest distance of a band centre from the drawn centre, in drawn pitches. */
function worstCentreError(result: ReturnType<typeof computeGeometry>, centresPct: number[], pitchPct: number): number {
  let worst = 0;
  for (let n = 0; n < 30; n++) worst = Math.max(worst, Math.abs(bandCentrePct(result.geometry.bands[n]) - centresPct[n]) / pitchPct);
  return worst;
}

function expectDetected(opts: SyntheticOptions): ReturnType<typeof computeGeometry> {
  const page = drawSyntheticPage(opts);
  const r = computeGeometry(page.image);
  expect(r.geometry.source).toBe("detected");
  expect(r.geometry.version).toBe(GEOMETRY_VERSION);
  expect(r.geometry.bands).toHaveLength(30);
  expect(worstCentreError(r, page.centresPct, page.pitchPct)).toBeLessThan(0.1);
  return r;
}

function expectCalibrated(image: GrayImage): ReturnType<typeof computeGeometry> {
  const r = computeGeometry(image);
  expect(r.geometry).toEqual(calibratedGeometry());
  expect(r.geometry.source).toBe("calibrated");
  return r;
}

describe("a drawn grid at the calibrated positions", () => {
  it("gives `detected` with every band centre within 0.1 pitch of the drawn centre", () => {
    const page = drawSyntheticPage();
    const r = computeGeometry(page.image);
    expect(r.geometry.source).toBe("detected");
    expect(r.rules).toBeGreaterThanOrEqual(C.minRules);
    expect(page.centresPct[0]).toBe(CAL_LINE1);
    expect(worstCentreError(r, page.centresPct, page.pitchPct)).toBeLessThan(0.1);
  });

  it("reaches 0.608 fitted pitches above and below each centre and keeps the calibrated horizontal extent", () => {
    const r = computeGeometry(drawSyntheticPage().image);
    const pitch = r.diagnostics!.pitchPct;
    for (const b of r.geometry.bands) {
      expect(((b.bottom - b.top) / 2) * 100).toBeCloseTo(0.608 * pitch, 9);
      expect(b.left).toBeCloseTo(0.06, 12);
      expect(b.right).toBeCloseTo(0.525, 12);
    }
  });

  it("passes every condition of the confidence test with its numbers in diagnostics (Req 20.4)", () => {
    const d = computeGeometry(drawSyntheticPage().image).diagnostics as GeometryDiagnostics;
    expect(d.rules).toBeGreaterThanOrEqual(C.minRules);
    expect(d.interior).toBeGreaterThanOrEqual(C.minInterior);
    expect(d.exterior).toBeLessThanOrEqual(C.maxExterior);
    expect(d.margin).toBeGreaterThanOrEqual(C.minMargin);
    expect(d.maxResidual).toBeLessThanOrEqual(C.maxResidualPitch);
    expect(d.pitchPct).toBeCloseTo(CAL_PITCH, 1);
    expect(d.line1Pct).toBeCloseTo(CAL_LINE1, 1);
    expect(d.edgeStrength).toBeGreaterThanOrEqual(C.minEdgeStrength);
    expect(d.edgePosPitch).toBeGreaterThanOrEqual(C.edgePosMinPitch);
    expect(d.edgePosPitch).toBeLessThanOrEqual(C.edgePosMaxPitch);
    expect(d.edgeRivalRatio).toBeLessThanOrEqual(C.maxRivalRatio);
    expect(d.tiltPitch).toBeLessThanOrEqual(C.maxTiltPitch);
  });

  it("needs no heavier sample-line rules, and is not disturbed by them at any slot", () => {
    for (const first of [0, 2, 3]) {
      const heavy = Array.from({ length: 31 }, (_, k) => k).filter((k) => k % 5 === first % 5);
      expectDetected({ heavy });
    }
  });

  it("is not shifted by decoy rules above the schedule (the column headings)", () => {
    const plain = drawSyntheticPage();
    const base = computeGeometry(plain.image);
    for (const decoys of [1, 2, 4]) {
      const page = drawSyntheticPage({ decoys, heavy: [3, 8, 13, 18, 23, 28] });
      const r = computeGeometry(page.image);
      expect(r.geometry.source).toBe("detected");
      for (let n = 0; n < 30; n++) {
        expect(Math.abs(bandCentrePct(r.geometry.bands[n]) - bandCentrePct(base.geometry.bands[n]))).toBeLessThan(0.02 * CAL_PITCH);
      }
      expect(worstCentreError(r, plain.centresPct, plain.pitchPct)).toBeLessThan(0.1);
    }
  });

  it("is detected with mild uniform noise on the page (fixed seed)", () => {
    expectDetected({ noise: { seed: 7, amplitude: 25 } });
  });

  it("is detected with the minimum of 18 located rules", () => {
    const r = expectDetected({ rules: ruleSubset(18) });
    expect(r.rules).toBe(C.minRules);
  });

  it("is detected on a larger and on a smaller page", () => {
    expectDetected({ width: 3000, height: 3600 });
    expectDetected({ width: 1600, height: 1900 });
  });

  it("is detected with the rules falling by up to 0.3 pitch across the half crop (a slightly tilted scan)", () => {
    const r = expectDetected({ slope: 0.02 });
    expect(r.diagnostics!.tiltPitch).toBeGreaterThan(0.2);
    expect(r.diagnostics!.tiltPitch).toBeLessThanOrEqual(C.maxTiltPitch);
  });
});

describe("line 1 inside the confidence range 22.0%-35.0% is detected, not a fallback (design 22.3)", () => {
  it.each([24.5, 32.5, 22.5, 34.5])("line 1 at %s%% (4.0%% from 28.5 is inside the range)", (line1Pct) => {
    const r = expectDetected({ line1Pct });
    expect(r.diagnostics!.line1Pct).toBeCloseTo(line1Pct, 1);
  });

  it("line 1 4.0% above and below 28.5% are 24.5% and 32.5%", () => {
    expect([CAL_LINE1 - 4, CAL_LINE1 + 4]).toEqual([24.5, 32.5]);
    expect(24.5).toBeGreaterThan(C.line1MinPct);
    expect(32.5).toBeLessThan(C.line1MaxPct);
  });
});

describe("the range of Property 54: shifted by up to ±2.5% and scaled in pitch by up to ±8%", () => {
  const corners: [number, number][] = [
    [-2.5, -0.08],
    [-2.5, 0.08],
    [2.5, -0.08],
    [2.5, 0.08],
    [0, 0.08],
    [0, -0.08],
    [2.5, 0],
    [-2.5, 0],
    [1.1, 0.037],
    [-1.7, -0.052],
  ];
  it.each(corners)("shift %s%%, pitch scale %s gives `detected` within 0.1 pitch (with heavy rules and decoys)", (shift, scale) => {
    const opts: SyntheticOptions = { line1Pct: CAL_LINE1 + shift, pitchPct: CAL_PITCH * (1 + scale), heavy: [3, 8, 13, 18, 23, 28], decoys: 3 };
    const r = expectDetected(opts);
    expect(r.diagnostics!.pitchPct).toBeCloseTo(CAL_PITCH * (1 + scale), 1);
  });
});

describe("pages that give the Calibrated_Geometry (Req 19.5, 20.6)", () => {
  it("a blank page, with no diagnostics", () => {
    const r = expectCalibrated(blankPage());
    expect(r.rules).toBe(0);
    expect(r.diagnostics).toBeNull();
  });

  it("a page of uniform noise (fixed seed)", () => {
    for (const seed of [1, 12345]) expectCalibrated(noisePage(seed));
  });

  it("a grid with 17 rules, below the minimum of 18 (every other condition holds)", () => {
    const r = expectCalibrated(drawSyntheticPage({ rules: ruleSubset(17) }).image);
    expect(r.rules).toBe(17);
    expect(r.rules).toBeLessThan(C.minRules);
    expect(r.diagnostics!.interior).toBeGreaterThanOrEqual(C.minInterior);
    expect(r.diagnostics!.edgeStrength).toBeGreaterThanOrEqual(C.minEdgeStrength);
  });

  it("a grid with very few rules, and a grid with only the two end rules", () => {
    expectCalibrated(drawSyntheticPage({ rules: ruleSubset(10) }).image);
    expectCalibrated(drawSyntheticPage({ rules: [0, 30] }).image);
  });

  it("a grid of rules with no column lines at all (nothing fixes the line number)", () => {
    const r = expectCalibrated(drawSyntheticPage({ columns: false }).image);
    expect(r.rules).toBeGreaterThanOrEqual(C.minRules);
    expect(r.diagnostics!.edgeStrength).toBeLessThan(C.minEdgeStrength);
  });

  it("a grid whose column lines end half a pitch above the rule under line 30 (the end is not at line 30)", () => {
    const r = expectCalibrated(drawSyntheticPage({ columns: -0.5 }).image);
    expect(r.diagnostics!.edgePosPitch).toBeLessThan(C.edgePosMinPitch);
  });

  it("a grid whose column lines end beyond the 1.6 pitch window of line 30 (above or below)", () => {
    expectCalibrated(drawSyntheticPage({ columns: -3 }).image);
    expectCalibrated(drawSyntheticPage({ columns: -1.5 }).image);
  });

  it("a grid whose column lines have a rival end (7 of 9 stop 2 pitches above line 30)", () => {
    const r = expectCalibrated(drawSyntheticPage({ columns: [0, 0, -2, -2, -2, -2, -2, -2, -2] }).image);
    expect(r.diagnostics!.edgeRivalRatio).toBeGreaterThan(C.maxRivalRatio);
  });

  it("a grid whose column lines have a rival end below line 30 (the strongest end is out of position)", () => {
    expectCalibrated(drawSyntheticPage({ columns: [0, 0, 2, 2, 2, 2, 2, 2, 2] }).image);
  });

  it("a pitch 12% above the calibrated pitch", () => {
    expectCalibrated(drawSyntheticPage({ pitchPct: CAL_PITCH * 1.12 }).image);
  });

  it("a pitch 12% below the calibrated pitch", () => {
    expectCalibrated(drawSyntheticPage({ pitchPct: CAL_PITCH * 0.88 }).image);
  });

  it("line 1 at 18% of the page height (outside 22.0%-35.0%)", () => {
    expectCalibrated(drawSyntheticPage({ line1Pct: 18 }).image);
  });

  it("line 1 at 40% of the page height (outside 22.0%-35.0%)", () => {
    expectCalibrated(drawSyntheticPage({ line1Pct: 40 }).image);
  });

  it("a grid tilted by more than 0.5 pitch across the half crop, either way", () => {
    for (const slope of [0.045, -0.045]) {
      const r = expectCalibrated(drawSyntheticPage({ slope }).image);
      expect(r.diagnostics!.tiltPitch).toBeGreaterThan(C.maxTiltPitch);
    }
  });

  it("a page rotated by 90 degrees (a grid that is detected unrotated)", () => {
    expect(computeGeometry(drawSyntheticPage().image).geometry.source).toBe("detected");
    const rotated = drawSyntheticPage({ rotate90: true }).image;
    expect([rotated.width, rotated.height]).toEqual([2400, 2000]);
    expectCalibrated(rotated);
  });

  it("images too small for the strips, a malformed raster and an empty image, without throwing", () => {
    expectCalibrated(blankPage(100, 90));
    expect(computeGeometry({ width: 2000, height: 2400, data: new Uint8Array(10) }).geometry).toEqual(calibratedGeometry());
    expect(computeGeometry({ width: 0, height: 0, data: new Uint8Array(0) }).geometry).toEqual(calibratedGeometry());
  });
});

describe("determinism (Req 19.6)", () => {
  it("two calls on the same page give identical results, detected or not", () => {
    for (const opts of [{}, { columns: false as const }, { rotate90: true }]) {
      const image = drawSyntheticPage(opts).image;
      expect(computeGeometry(image)).toEqual(computeGeometry(image));
    }
  });

  it("two separately drawn copies of the same page give identical results", () => {
    const a = computeGeometry(drawSyntheticPage({ noise: { seed: 3, amplitude: 20 } }).image);
    const b = computeGeometry(drawSyntheticPage({ noise: { seed: 3, amplitude: 20 } }).image);
    expect(a).toEqual(b);
  });

  it("the same options draw the same bytes, and another noise seed draws other bytes", () => {
    const x = drawSyntheticPage({ noise: { seed: 3, amplitude: 20 } }).image.data;
    const y = drawSyntheticPage({ noise: { seed: 3, amplitude: 20 } }).image.data;
    const z = drawSyntheticPage({ noise: { seed: 4, amplitude: 20 } }).image.data;
    expect(Buffer.compare(Buffer.from(x), Buffer.from(y))).toBe(0);
    expect(Buffer.compare(Buffer.from(x), Buffer.from(z))).not.toBe(0);
  });
});
