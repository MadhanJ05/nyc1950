// Feature: nyc-map, Property 7: Duotone output lies on the shadow-to-highlight line
// Validates: Requirements 9.4
//
// Subjects: `duotonePixel`, `tonePixel` and `grayOf` (src/lib/tiles/tone.ts), on the Duotone layers `1951` and `1924`.
//
//   7a  for any generated source pixel, there is a t in [0, 1] such that every output channel lies within
//       TOLERANCE (3 per channel, Req 9.4 and design Property 7) of shadow + t * (highlight - shadow), with
//       shadow = TONE.shadow (#2E241B) and highlight = TONE.highlight (#F3EDE1). Checked before JPEG encoding.
//   7b  the output is monotonic in the source gray value: a pixel with a higher gray value never gives a darker
//       channel than one with a lower gray value.
//
// Offline: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { duotonePixel, grayOf, hexToRgb, tonePixel, TONE, type Rgb } from "../../src/lib/tiles/tone";
import type { AerialLayer } from "../../src/lib/tiles/validate";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 7 (duotone.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

/** Req 9.4: tolerance of 3 per channel, before JPEG encoding. */
const TOLERANCE = 3;
const SHADOW = hexToRgb("#2E241B");
const HIGHLIGHT = hexToRgb("#F3EDE1");

// ---------- generators ----------

const layerArb = fc.constantFrom<AerialLayer>("1951", "1924");
const byteArb = fc.integer({ min: 0, max: 255 });
const pixelArb: fc.Arbitrary<Rgb> = fc.tuple(byteArb, byteArb, byteArb);

// ---------- helpers ----------

/**
 * The interval of t in [0, 1] for which every channel of `out` is within `tol` of shadow + t * (highlight - shadow),
 * or null when it is empty. Exact: each channel constrains t to an interval, and the answer is their intersection.
 */
function lineInterval(out: Rgb, tol: number): [number, number] | null {
  let lo = 0;
  let hi = 1;
  for (let c = 0; c < 3; c++) {
    const d = HIGHLIGHT[c] - SHADOW[c];
    if (d === 0) {
      if (Math.abs(out[c] - SHADOW[c]) > tol) return null;
      continue;
    }
    const a = (out[c] - tol - SHADOW[c]) / d;
    const b = (out[c] + tol - SHADOW[c]) / d;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  return lo <= hi ? [lo, hi] : null;
}

// ---------- properties ----------

describe("Property 7: Duotone output lies on the shadow-to-highlight line", () => {
  it("uses the end points of Req 9.4", () => {
    expect(hexToRgb(TONE.shadow)).toEqual(SHADOW);
    expect(hexToRgb(TONE.highlight)).toEqual(HIGHLIGHT);
  });

  it("7a: every output pixel is within 3 per channel of a point on the line, for some t in [0, 1]", () => {
    fc.assert(
      fc.property(layerArb, pixelArb, (layer, [r, g, b]) => {
        const out = duotonePixel(r, g, b, layer);
        expect(tonePixel(r, g, b, layer)).toEqual(out);
        for (const v of out) expect(Number.isInteger(v) && v >= 0 && v <= 255).toBe(true);
        expect(lineInterval(out, TOLERANCE), `${layer} (${r},${g},${b}) -> (${out.join(",")})`).not.toBeNull();
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("7b: the output is monotonic in the source gray value", () => {
    fc.assert(
      fc.property(layerArb, pixelArb, pixelArb, (layer, p, q) => {
        const [lo, hi] = grayOf(...p) <= grayOf(...q) ? [p, q] : [q, p];
        const outLo = duotonePixel(...lo, layer);
        const outHi = duotonePixel(...hi, layer);
        for (let c = 0; c < 3; c++) {
          expect(outHi[c], `${layer} gray ${grayOf(...lo)} <= ${grayOf(...hi)}, channel ${c}`).toBeGreaterThanOrEqual(
            outLo[c],
          );
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
