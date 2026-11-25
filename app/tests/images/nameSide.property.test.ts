// Feature: experience, Property 1: No page-derived image outside the viewer crosses the Name_Side_Limit
// **Validates: Requirements 7.6, 23.1, 23.2**
//
// Subject: the source pixel boxes of the Strip render (`BOX_STRIP`), the Line_Crop (`lineCropPixelBox`) and the thumbnail
// box, on generated page sizes and geometries; and `renderStrip` on synthetic pages that are black left of
// 52.5% of the width and pure white right of it (no pixel of value 255 may reach the output).
//
// The Share_Card render arrives with task 8.1, which extends this property.
//
// Offline: sharp on generated rasters, no network, no model. PROPERTY_QUICK=1 lowers the runs and fixes the seed;
// otherwise the seed is printed and PROPERTY_SEED replays it.
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { NAME_SIDE_LIMIT, maskRects, pixelBox, renderPage, renderStrip, thumbBox } from "../../src/lib/images/pageImage";
import { BOX_STRIP } from "../../src/lib/reader/images";
import { bandPixelBox, lineCropPixelBox } from "../../src/lib/reader/lineGeometry";
import type { PageGeometry } from "../../src/lib/reader/types";
import { PAGE, headerKey, lineKey, splitPage } from "./helpers";

const QUICK = process.env.PROPERTY_QUICK === "1";
const SEED = ((): number => {
  const given = process.env.PROPERTY_SEED;
  if (given) return Number(given);
  return QUICK ? 20261124 : Math.floor(Math.random() * 2 ** 32) | 0;
})();
console.info(`Property 1 (nameSide.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const BOX_RUNS = QUICK ? 100 : 500;
const SHARP_RUNS = QUICK ? 8 : 20; // the sharp part is capped at 20 runs
const edge = (W: number): number => Math.floor(W * NAME_SIDE_LIMIT);

const size = fc.integer({ min: 200, max: 6000 });

/** Bands inside the Name_Side_Limit (right edge up to exactly 52.5%), fractions in [0, 1]. */
const bandArb = fc
  .record({
    left: fc.double({ min: 0, max: 0.4, noNaN: true }),
    right: fc.oneof(fc.constant(0.525), fc.double({ min: 0.41, max: 0.525, noNaN: true })),
    top: fc.double({ min: 0, max: 0.95, noNaN: true }),
    height: fc.double({ min: 0, max: 0.05, noNaN: true }),
  })
  .map(({ left, right, top, height }) => ({ left, right, top, bottom: Math.min(1, top + height) }));

describe("Property 1: Name_Side_Limit (strip and line crop)", () => {
  it("the BOX_STRIP pixel box ends at or before floor(W x 0.525) for every page size", () => {
    fc.assert(
      fc.property(size, size, (W, H) => {
        const b = pixelBox(W, H, BOX_STRIP);
        expect(b.right).toBeLessThanOrEqual(edge(W));
        expect(b.left).toBeGreaterThanOrEqual(0);
      }),
      { seed: SEED, numRuns: BOX_RUNS },
    );
  });

  it("the Line_Crop box (lineCropPixelBox) never crosses floor(W x 0.525), at any width", () => {
    // Strict (Req 23.1): bandPixelBox rounds a band that ends exactly at 52.5% outward to ceil(W x 0.525), one pixel
    // column past the limit on most widths. lineCropPixelBox clamps that column off; the rest of the box is unchanged.
    fc.assert(
      fc.property(size, size, bandArb, (W, H, band) => {
        const b = lineCropPixelBox(band, W, H);
        expect(b.right).toBeLessThanOrEqual(edge(W));
        const plain = bandPixelBox(band, W, H);
        expect({ left: b.left, top: b.top, bottom: b.bottom }).toEqual({ left: plain.left, top: plain.top, bottom: plain.bottom });
        expect(plain.right - b.right).toBeLessThanOrEqual(1);
      }),
      { seed: SEED, numRuns: BOX_RUNS },
    );
  });

  it("renders no pure-white pixel from a page that is white beyond the limit", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 200, max: 1400 }),
        fc.integer({ min: 200, max: 1800 }),
        fc.boolean(),
        async (W, H, masked) => {
          const geo: PageGeometry | null = masked
            ? { v: 1, version: "x", source: "detected", bands: Array.from({ length: 30 }, (_, i) => ({ left: 0.06, right: 0.525, top: 0.1 + i * 0.02, bottom: 0.11 + i * 0.02 })) }
            : null;
          const out = await renderStrip(await splitPage(W, H), geo, masked ? [14, 15] : []);
          const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
          // The output is exactly the strip box scaled: a white column beyond the limit would widen it.
          const box = pixelBox(W, H, BOX_STRIP);
          const scale = info.height / (box.bottom - box.top);
          expect(Math.abs(info.width - (box.right - box.left) * scale)).toBeLessThanOrEqual(1);
          // Without masks the page is black inside the limit, so any 255 pixel is a leak. Masked pages: the mask is
          // paper-2 (about 226) next to black, and Lanczos3 resampling plus JPEG ringing overshoot a mask edge row to 255
          // (a whole row at a mask edge, never a column at the right edge), so only the width is checked there.
          if (!masked) {
            let max = 0;
            for (const v of data) if (v > max) max = v;
            expect(max).toBeLessThan(255);
          }
        },
      ),
      { seed: SEED, numRuns: SHARP_RUNS },
    );
  });
});

describe("Property 1: Name_Side_Limit (thumbnail)", () => {
  it("the thumb pixel box ends at floor(W x 0.525) and spans the full height for every page size", () => {
    fc.assert(
      fc.property(size, size, (W, H) => {
        const b = thumbBox(W, H);
        expect(b).toEqual({ left: 0, top: 0, right: edge(W), bottom: H });
      }),
      { seed: SEED, numRuns: BOX_RUNS },
    );
  });

  it("renders no pure-white pixel in the thumbnail of a page that is white beyond the limit, at most 360 px high", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 200, max: 1400 }),
        fc.integer({ min: 200, max: 1800 }),
        fc.boolean(),
        async (W, H, masked) => {
          const geo: PageGeometry | null = masked
            ? { v: 1, version: "x", source: "detected", bands: Array.from({ length: 30 }, (_, i) => ({ left: 0.06, right: 0.525, top: 0.1 + i * 0.02, bottom: 0.11 + i * 0.02 })) }
            : null;
          const out = await renderPage(await splitPage(W, H), "thumb", (w, h) => (geo ? maskRects(PAGE, new Set([lineKey(14), lineKey(15), headerKey()]), geo, w, h) : []));
          const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
          expect(info.height).toBeLessThanOrEqual(360);
          // The output is exactly the box scaled: a white column beyond the limit would widen it.
          const scale = Math.min(1, 360 / H);
          expect(Math.abs(info.width - edge(W) * scale)).toBeLessThanOrEqual(1);
          // Without masks the left side is pure black, so any bright pixel is a leak. (Masked pages: paper-2 next to
          // black can overshoot to 255 through JPEG ringing, so only the width is checked there.)
          if (!masked) {
            let max = 0;
            for (const v of data) if (v > max) max = v;
            expect(max).toBeLessThan(255);
          }
        },
      ),
      { seed: SEED, numRuns: SHARP_RUNS },
    );
  });
});
