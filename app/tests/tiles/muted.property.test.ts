// Feature: nyc-map, Property 8: The muted tone at most halves saturation
// Validates: Requirements 9.5
//
// Subject: the Muted_Tone of the `today` layer, reached through `tonePixel(r, g, b, "today")` and `toneRaw`
// (src/lib/tiles/tone.ts). Req 9.5: for every output pixel, the HSL saturation is at most half the saturation of
// the source pixel, S_out <= 0.5 * S_in, checked on the integer (pre-JPEG) output.
//
// The oracle is written here, independently of the module's `rgbToHsl`, and is exact: for integer channels,
// HSL saturation is C / (255 - |max + min - 255|) with C = max - min (0 when C = 0). The test compares the two
// fractions by cross-multiplication in integers, so no floating-point tolerance is involved.
//
//   8a  uniform random sRGB pixels.
//   8b  nearly gray pixels (each channel within 3 of a base value), where integer rounding is most likely to
//       push the output saturation above half; and the pure grays, whose output must be neutral.
//   8c  `toneRaw` over a generated buffer satisfies the same bound pixel by pixel.
//
// Offline: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { toneRaw, tonePixel, type Rgb } from "../../src/lib/tiles/tone";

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
console.info(`Property 8 (muted.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- independent oracle ----------

/** HSL saturation of an integer sRGB pixel as an exact fraction [numerator, denominator]; gray is [0, 1]. */
function hslSaturation([r, g, b]: Rgb): [number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma === 0) return [0, 1];
  // 255 * (1 - |2L - 1|) with L = (max + min) / 510; positive whenever chroma > 0.
  return [chroma, 255 - Math.abs(max + min - 255)];
}

/** True when saturation(out) <= saturation(src) / 2, compared exactly. */
function atMostHalf(src: Rgb, out: Rgb): boolean {
  const [ni, di] = hslSaturation(src);
  const [no, dout] = hslSaturation(out);
  return 2 * no * di <= ni * dout;
}

function expectValidPixel(out: Rgb): void {
  expect(out).toHaveLength(3);
  for (const v of out) {
    expect(Number.isInteger(v)).toBe(true);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(255);
  }
}

function describeCase(src: Rgb, out: Rgb): string {
  const [ni, di] = hslSaturation(src);
  const [no, dout] = hslSaturation(out);
  return `src ${src.join(",")} (S ${(ni / di).toFixed(5)}) -> out ${out.join(",")} (S ${(no / dout).toFixed(5)})`;
}

// ---------- generators ----------

const byteArb = fc.integer({ min: 0, max: 255 });
const pixelArb: fc.Arbitrary<Rgb> = fc.tuple(byteArb, byteArb, byteArb);

const nearGrayArb: fc.Arbitrary<Rgb> = fc
  .tuple(byteArb, fc.tuple(fc.integer({ min: -3, max: 3 }), fc.integer({ min: -3, max: 3 }), fc.integer({ min: -3, max: 3 })))
  .map(([base, d]) => d.map((x) => Math.min(255, Math.max(0, base + x))) as Rgb);

// ---------- properties ----------

describe("Property 8: the muted tone at most halves saturation", () => {
  it("8a: for uniform random pixels, S_out <= S_in / 2", () => {
    fc.assert(
      fc.property(fc.array(pixelArb, { minLength: 1, maxLength: 256 }), (pixels) => {
        for (const src of pixels) {
          const out = tonePixel(...src, "today");
          expectValidPixel(out);
          expect(atMostHalf(src, out), describeCase(src, out)).toBe(true);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("8b: for nearly gray and gray pixels, S_out <= S_in / 2 (gray stays neutral)", () => {
    fc.assert(
      fc.property(fc.array(nearGrayArb, { minLength: 1, maxLength: 256 }), byteArb, (pixels, v) => {
        for (const src of pixels) {
          const out = tonePixel(...src, "today");
          expectValidPixel(out);
          expect(atMostHalf(src, out), describeCase(src, out)).toBe(true);
        }
        const gray = tonePixel(v, v, v, "today");
        expect(hslSaturation(gray)[0], `gray ${v} -> ${gray.join(",")}`).toBe(0);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("8c: toneRaw on the today layer satisfies the bound pixel by pixel", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(pixelArb, nearGrayArb), { minLength: 1, maxLength: 64 }), (pixels) => {
        const buf = new Uint8Array(pixels.length * 3);
        pixels.forEach((p, i) => buf.set(p, i * 3));
        const out = toneRaw(buf, "today");
        expect(out.length).toBe(buf.length);
        pixels.forEach((src, i) => {
          const o: Rgb = [out[i * 3], out[i * 3 + 1], out[i * 3 + 2]];
          expect(atMostHalf(src, o), describeCase(src, o)).toBe(true);
        });
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
