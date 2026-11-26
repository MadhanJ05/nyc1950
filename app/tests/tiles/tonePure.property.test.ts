// Feature: nyc-map, Property 6: The tone map is a pure per-pixel function with no seam
// Validates: Requirements 9.3
//
// Subjects: `tonePixel`, `toneRaw`, `grayOf` and `toneTile` (src/lib/tiles/tone.ts), for each Aerial_Layer
// (`1951`, `1924`, `today`). Req 9.3 covers every photo pixel; `toneRaw` is the per-pixel Tone_Map of those pixels.
// The No_Data pixels (blank unphotographed areas, historic layers only) that `toneTileRaw` overwrites with `--ink`
// and position-seeded grain are tested by example in tone.test.ts; 6d covers `toneTile` with them included.
//
//   6a  for any generated raw RGB buffer, `toneRaw` equals `tonePixel` mapped over each pixel on its own, and the
//       result does not depend on the order in which the reference pixels are computed (no hidden state).
//   6b  two generated 8 x 8 tiles that share pixel values (tile B's left column is tile A's right column, the seam,
//       and some further A pixels are copied into B at other positions) give identical toned output for every
//       shared value, whatever the rest of each tile holds. Checked on the raw (pre-JPEG) path, so exactly.
//   6c  for the Duotone layers, two source pixels with the same gray value give the same output pixel, in any tile.
//   6d  sharp-backed (at most 20 runs, small inputs): `toneTile` on identical bytes returns identical JPEG bytes.
//
// Offline: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { grayOf, toneRaw, tonePixel, toneTile, type Rgb } from "../../src/lib/tiles/tone";
import type { AerialLayer } from "../../src/lib/tiles/validate";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;
const SHARP_RUNS = QUICK ? 5 : 20;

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
console.info(`Property 6 (tonePure.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

const LAYERS: readonly AerialLayer[] = ["1951", "1924", "today"];
const layerArb = fc.constantFrom(...LAYERS);
const byteArb = fc.integer({ min: 0, max: 255 });
const pixelArb: fc.Arbitrary<Rgb> = fc.tuple(byteArb, byteArb, byteArb);

const SIDE = 8;
const tileArb = fc.array(pixelArb, { minLength: SIDE * SIDE, maxLength: SIDE * SIDE });

function toBuffer(pixels: readonly Rgb[]): Uint8Array {
  const buf = new Uint8Array(pixels.length * 3);
  pixels.forEach((p, i) => buf.set(p, i * 3));
  return buf;
}

const at = (buf: Uint8Array, i: number): Rgb => [buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]];

// ---------- properties ----------

describe("Property 6: the tone map is a pure per-pixel function with no seam", () => {
  it("6a: toneRaw equals tonePixel mapped over each pixel independently", () => {
    fc.assert(
      fc.property(layerArb, fc.array(pixelArb, { minLength: 1, maxLength: 64 }), (layer, pixels) => {
        const out = toneRaw(toBuffer(pixels), layer);
        expect(out.length).toBe(pixels.length * 3);
        // Reference computed in reverse order, so state carried from pixel to pixel would show.
        for (let i = pixels.length - 1; i >= 0; i--) {
          expect(at(out, i)).toEqual(tonePixel(...pixels[i], layer));
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("6b: two tiles sharing pixel values give identical output for those pixels", () => {
    const copyArb = fc.array(
      fc.record({ from: fc.nat({ max: SIDE * SIDE - 1 }), to: fc.nat({ max: SIDE * SIDE - 1 }) }),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(layerArb, tileArb, tileArb, copyArb, (layer, a, bRest, copies) => {
        const b = bRest.slice();
        const shared: Array<{ ia: number; ib: number }> = [];
        // The seam: B's left column (x = 0) is A's right column (x = SIDE - 1).
        for (let y = 0; y < SIDE; y++) {
          b[y * SIDE] = a[y * SIDE + SIDE - 1];
          shared.push({ ia: y * SIDE + SIDE - 1, ib: y * SIDE });
        }
        // The same values at other positions, never overwriting the seam column.
        for (const { from, to } of copies) {
          if (to % SIDE === 0) continue;
          b[to] = a[from];
          shared.push({ ia: from, ib: to });
        }
        // A later copy may overwrite an earlier one at the same B position; keep only pairs that still match.
        const live = shared.filter(({ ia, ib }) => b[ib].every((v, c) => v === a[ia][c]));

        const outA = toneRaw(toBuffer(a), layer);
        const outB = toneRaw(toBuffer(b), layer);
        for (const { ia, ib } of live) {
          expect(at(outB, ib), `A[${ia}] -> B[${ib}]`).toEqual(at(outA, ia));
        }
        // Re-toning A alone (other tile contents absent) gives the same output: no tile statistic.
        expect(toneRaw(toBuffer(a), layer)).toEqual(outA);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("6c: on the Duotone layers, equal source gray values give equal output pixels", () => {
    fc.assert(
      fc.property(fc.constantFrom<AerialLayer>("1951", "1924"), tileArb, tileArb, (layer, a, b) => {
        const outA = toneRaw(toBuffer(a), layer);
        const outB = toneRaw(toBuffer(b), layer);
        const byGray = new Map<number, Rgb>();
        const check = (pixels: Rgb[], out: Uint8Array) =>
          pixels.forEach((p, i) => {
            const g = grayOf(...p);
            const seen = byGray.get(g);
            if (seen) expect(at(out, i), `gray ${g}`).toEqual(seen);
            else byGray.set(g, at(out, i));
          });
        check(a, outA);
        check(b, outB);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("6d: toneTile is deterministic on identical inputs (sharp)", async () => {
    await fc.assert(
      fc.asyncProperty(
        layerArb,
        fc.array(pixelArb, { minLength: 16, maxLength: 16 }),
        fc.constantFrom(4, 256),
        async (layer, pattern, side) => {
          // A side x side image tiled from a 4 x 4 pattern; side 4 exercises the resize, 256 the direct path.
          const raw = new Uint8Array(side * side * 3);
          for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++) raw.set(pattern[(y % 4) * 4 + (x % 4)], (y * side + x) * 3);
          const png = await sharp(raw, { raw: { width: side, height: side, channels: 3 } }).png().toBuffer();
          const first = await toneTile(new Uint8Array(png), layer);
          const second = await toneTile(new Uint8Array(png), layer);
          expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
          const meta = await sharp(first).metadata();
          expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 256, 256]);
        },
      ),
      { numRuns: SHARP_RUNS, seed: SEED },
    );
  }, 60_000);
});
