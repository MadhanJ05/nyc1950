// Shared setup of Property 54 (page-reader task 24.7): seed, run counts, generators and the fallback check. The property
// is split over two files so that they run in parallel (nyc-map step 0b): tests/reader/geometryProperty.test.ts (the
// detected property and the first fallback bands) and tests/reader/geometryPropertyFallback.test.ts (the other fallback
// bands). The generator bands and the detector's weak spots are documented in the header of geometryProperty.test.ts.
// Every property passes the same SEED to fast-check as before the split, so the generated pages are unchanged.
import fc from "fast-check";
import { expect, it } from "vitest";
import {
  GEOMETRY_CONSTANTS,
  calibratedGeometry,
  computeGeometry,
  type GrayImage,
} from "../../../src/lib/reader/lineGeometry";
import type { SyntheticOptions } from "./syntheticPage";

export const CAL_LINE1 = GEOMETRY_CONSTANTS.calibrated.line1CentrePct;
export const CAL_PITCH = GEOMETRY_CONSTANTS.calibrated.pitchPct;
export const C = GEOMETRY_CONSTANTS.confidence;
/** Half of the Line_Crop width as a fraction of the page width (x 6.0% to 52.5%): the tilt of the confidence test is measured over it. */
export const HALF_CROP = (GEOMETRY_CONSTANTS.calibrated.xRightPct - GEOMETRY_CONSTANTS.calibrated.xLeftPct) / 200;

/** PROPERTY_QUICK=1 (the regression self-check): fewer runs and a fixed seed; `npm test` keeps the full runs. */
export const QUICK = process.env.PROPERTY_QUICK === "1";

export function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  // Quick mode (scripts/regression-check.sh sets PROPERTY_QUICK=1): a fixed seed, so the self-check never flakes.
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

export const SEED = readSeed();

export const DETECT_RUNS = QUICK ? 25 : 150;
export const FALLBACK_RUNS = QUICK ? 5 : 25;
export const TIMEOUT_MS = 300_000;
/** Pages with fewer drawn rules than this get no noise (see the header: noise peaks are read as rules on a nearly empty page). */
export const NOISE_MIN_RULES = 8;

// ---------- generators ----------

export const ALL_K = Array.from({ length: 31 }, (_, k) => k);

/**
 * Page sizes from 2,000 x 2,300 to 2,400 x 3,120 (the aspect of a census page is about 1 : 1.2; real scans are 4,000 x 4,800).
 * Smaller rasters are not drawn, for two reasons found while writing this test (see the report of task 24.7):
 * on clean pages of 1,000-1,200 px width the column-line end is not seen at all (`edgeStrength` 0, so `calibrated`), and
 * at 1,400-1,900 px the measured end position of a drawn grid drifts to -0.71 pitch, just outside the window of -0.7 to
 * +0.3, so a grid at pitch -5.5% (1,559 x 1,793) falls back although it is inside the tolerance. From 2,000 px the
 * smallest end position seen over 60 random pages is -0.62.
 */
export const sizeArb = fc
  .record({ width: fc.integer({ min: 2000, max: 2400 }), aspect: fc.double({ min: 1.15, max: 1.3, noNaN: true }) })
  .map(({ width, aspect }) => ({ width, height: Math.round(width * aspect) }));

/** Heavier "sample line" rules at random slots: none, every 5th rule from a random start, or an arbitrary subset. */
export const heavyArb: fc.Arbitrary<number[]> = fc.oneof(
  fc.constant<number[]>([]),
  fc.integer({ min: 0, max: 4 }).map((first) => ALL_K.filter((k) => k % 5 === first)),
  fc.subarray(ALL_K),
);

export const noiseArb = fc.option(
  fc.record({ seed: fc.integer({ min: 1, max: 1_000_000 }), amplitude: fc.integer({ min: 5, max: 25 }) }),
  { nil: undefined },
);

/** Everything about a page that does not decide detection: size, heavy rules, decoys above the schedule, noise. */
export const decorArb = fc.record({
  size: sizeArb,
  heavy: heavyArb,
  decoys: fc.integer({ min: 0, max: 4 }),
  noise: noiseArb,
});
export type Decor = typeof decorArb extends fc.Arbitrary<infer T> ? T : never;

export function decorOptions(d: Decor): SyntheticOptions {
  return { width: d.size.width, height: d.size.height, heavy: d.heavy, decoys: d.decoys, noise: d.noise };
}

export const shiftArb = fc.double({ min: -2.5, max: 2.5, noNaN: true });
export const scaleArb = fc.double({ min: -0.08, max: 0.08, noNaN: true });

/** A signed value whose magnitude is in [lo, hi]. */
export const signedArb = (lo: number, hi: number) =>
  fc.tuple(fc.double({ min: lo, max: hi, noNaN: true }), fc.boolean()).map(([m, neg]) => (neg ? -m : m));

// ---------- checks ----------

export function expectCalibrated(image: GrayImage): void {
  const r = computeGeometry(image);
  expect(r.geometry.source).toBe("calibrated");
  // The Calibrated_Geometry is in fractions of the page, so it is the same for every image size.
  expect(r.geometry).toEqual(calibratedGeometry());
}

// ---------- the fallback check ----------

export const fallback = (name: string, arb: fc.Arbitrary<{ params: unknown; draw: () => GrayImage }>) =>
  it(
    `${name} (${FALLBACK_RUNS} runs)`,
    () => {
      fc.assert(
        fc.property(arb, ({ params, draw }) => {
          try {
            expectCalibrated(draw());
          } catch (e) {
            throw new Error(`${(e as Error).message} -- generated page: ${JSON.stringify(params)}`);
          }
        }),
        { seed: SEED, numRuns: FALLBACK_RUNS },
      );
    },
    TIMEOUT_MS,
  );
// Pages are drawn lazily, inside the property, so that a shrunk counter-example does not hold every image in memory.
export const lazy = <T>(arb: fc.Arbitrary<T>, draw: (t: T) => GrayImage) => arb.map((t) => ({ params: t, draw: () => draw(t) }));
