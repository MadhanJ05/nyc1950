// Feature: experience, Property 2: Suppressed lines are masked or the page is withheld
// **Validates: Requirements 7.5, 7.7, 12.4, 12.5, 12.11, 22.5**
//
// Subject: `handleStrip` with a MemoryKv-backed Reader_Cache and a fetch spy.
//   - some line is suppressed and the cached geometry is null or calibrated: 410 `withheld` and 0 fetches;
//   - otherwise (detected geometry): 200, and the mask colour (paper-2, grayscale about 226) fills the middle of every
//     mask rectangle that intersects the strip box, on a page that is otherwise black.
//
// The Page_Image route (task 5.3) is covered in the second describe; the Share_Card extends this property in task 8.2.
// Offline: no network, no model. PROPERTY_QUICK=1 lowers the runs and fixes the seed; PROPERTY_SEED replays.
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MASK_RGB, maskRects, pixelBox, thumbBox } from "../../src/lib/images/pageImage";
import { handlePageImage, handleStrip } from "../../src/lib/reader/handlers";
import { GEOMETRY_VERSION } from "../../src/lib/reader/lineGeometry";
import { BOX_STRIP } from "../../src/lib/reader/images";
import type { PageGeometry } from "../../src/lib/reader/types";
import { CURRENT, ED, FILE, PAGE, headerKey, lineKey, makeRig } from "./helpers";

const QUICK = process.env.PROPERTY_QUICK === "1";
const SEED = ((): number => {
  const given = process.env.PROPERTY_SEED;
  if (given) return Number(given);
  return QUICK ? 20261124 : Math.floor(Math.random() * 2 ** 32) | 0;
})();
console.info(`Property 2 (suppression.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const WITHHELD_RUNS = QUICK ? 40 : 100;
const MASK_RUNS = QUICK ? 6 : 20; // the sharp part is capped at 20 runs
const GRAY = Math.round(0.2126 * MASK_RGB.r + 0.7152 * MASK_RGB.g + 0.0722 * MASK_RGB.b);

const req = new Request("https://example.test/api/reader/strip/x");
const params = { ed: ED, file: FILE, g: CURRENT.g, s: CURRENT.s, current: CURRENT };

const lines = fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 0, maxLength: 8 });

function geometry(source: "detected" | "calibrated", top0: number, pitch: number): PageGeometry {
  return {
    v: 1,
    version: GEOMETRY_VERSION,
    source,
    bands: Array.from({ length: 30 }, (_, i) => ({ left: 0.06, right: 0.525, top: top0 + i * pitch, bottom: top0 + i * pitch + 0.9 * pitch })),
  };
}

const black = async (W: number, H: number): Promise<Uint8Array> =>
  new Uint8Array(await sharp({ create: { width: W, height: H, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer());

const pageReq = new Request("https://example.test/api/reader/page/x");
const SIZES = ["thumb", "preview", "full"] as const;
const pageParams = (size: string, over: Record<string, unknown> = {}) => ({ ed: ED, file: FILE, size, g: CURRENT.g, s: CURRENT.s, current: CURRENT, ...over });

describe("Property 2: suppressed lines are masked or the page is withheld (strip)", () => {
  it("answers 410 with no fetch whenever a line is suppressed and the geometry is not detected", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        fc.constantFrom<"none" | "calibrated">("none", "calibrated"),
        fc.boolean(),
        async (suppressed, header, kind, withKey) => {
          const sup = [...suppressed.map(lineKey), ...(header ? [headerKey()] : [])];
          const rig = await makeRig({ image: await black(300, 400), suppress: sup, geometry: kind === "calibrated" ? geometry("calibrated", 0.1, 0.02) : null });
          const res = await handleStrip(req, rig.deps, withKey ? params : { ...params, g: "stale", s: null });
          expect(res.status).toBe(410);
          expect(res.headers.get("cache-control")).toBe("no-store");
          expect(rig.fetchUrls).toHaveLength(0);
        },
      ),
      { seed: SEED, numRuns: WITHHELD_RUNS },
    );
  });

  it("paints the mask colour over every mask rectangle that intersects the strip box", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 400, max: 900 }),
        fc.integer({ min: 600, max: 1500 }),
        fc.double({ min: 0.08, max: 0.2, noNaN: true }),
        fc.double({ min: 0.017, max: 0.022, noNaN: true }),
        lines,
        fc.boolean(),
        async (W, H, top0, pitch, suppressed, header) => {
          const geo = geometry("detected", top0, pitch);
          const sup = new Set([...suppressed.map(lineKey), ...(header ? [headerKey()] : [])]);
          const rig = await makeRig({ image: await black(W, H), suppress: [...sup], geometry: geo });
          const res = await handleStrip(req, rig.deps, params);
          expect(res.status).toBe(200);
          const out = await sharp(new Uint8Array(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
          const { width: ow, height: oh, channels } = out.info;

          const box = pixelBox(W, H, BOX_STRIP);
          const scaleY = oh / (box.bottom - box.top);
          let checked = 0;
          for (const r of maskRects(PAGE, sup, geo, W, H)) {
            const top = Math.max(r.top, box.top);
            const bottom = Math.min(r.bottom, box.bottom);
            const left = Math.max(r.left, box.left);
            const right = Math.min(r.right, box.right);
            if (!(top < bottom && left < right)) continue; // does not intersect the strip box
            const y0 = Math.ceil((top - box.top) * scaleY);
            const y1 = Math.floor((bottom - box.top) * scaleY);
            if (y1 - y0 < 5) continue; // too thin to sample after the resize
            const y = Math.floor((y0 + y1) / 2);
            const x = Math.floor(ow / 2);
            expect(Math.abs(out.data[(y * ow + x) * channels]! - GRAY)).toBeLessThanOrEqual(20);
            checked += 1;
          }
          // A suppressed line inside the box must have been checked, or the test proved nothing about it.
          const inside = suppressed.filter((n) => {
            const b = geo.bands[n - 1]!;
            return b.top * H > box.top + 1 && b.bottom * H < box.bottom - 1 && (b.bottom - b.top) * H * scaleY >= 7;
          });
          expect(checked).toBeGreaterThanOrEqual(inside.length);
        },
      ),
      { seed: SEED, numRuns: MASK_RUNS },
    );
  });
});

describe("Property 2: suppressed lines are masked or the page is withheld (Page_Image route)", () => {
  it("answers 410 no-store with no fetch for every size when a line is suppressed and the geometry is not detected", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        fc.constantFrom<"none" | "calibrated">("none", "calibrated"),
        fc.constantFrom(...SIZES),
        fc.boolean(),
        async (suppressed, header, kind, size, current) => {
          const sup = [...suppressed.map(lineKey), ...(header ? [headerKey()] : [])];
          const rig = await makeRig({ image: await black(300, 400), suppress: sup, geometry: kind === "calibrated" ? geometry("calibrated", 0.1, 0.02) : null });
          const res = await handlePageImage(pageReq, rig.deps, pageParams(size, current ? {} : { g: "stale", s: null }));
          expect(res.status).toBe(410);
          expect(res.headers.get("cache-control")).toBe("no-store");
          expect(rig.fetchUrls).toHaveLength(0);
        },
      ),
      { seed: SEED, numRuns: WITHHELD_RUNS },
    );
  });

  it("answers 404 with no fetch for an unknown size, file or ED, and 503 with no fetch when suppressions fail", async () => {
    const rig = await makeRig({ image: await black(300, 400) });
    for (const p of [pageParams("huge"), pageParams(""), { ...pageParams("full"), size: null }, pageParams("full", { file: "other.jpg" }), pageParams("full", { ed: "99-1" })]) {
      expect((await handlePageImage(pageReq, rig.deps, p)).status).toBe(404);
    }
    const bad = await makeRig({ image: await black(300, 400), suppressionsFail: true });
    expect((await handlePageImage(pageReq, bad.deps, pageParams("thumb"))).status).toBe(503);
    expect(rig.fetchUrls).toHaveLength(0);
    expect(bad.fetchUrls).toHaveLength(0);
  });

  it("paints the mask colour over every line and header rectangle in thumb, preview and full", { timeout: 180_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 400, max: 1800 }),
        fc.integer({ min: 600, max: 2400 }),
        fc.double({ min: 0.08, max: 0.2, noNaN: true }),
        fc.double({ min: 0.017, max: 0.022, noNaN: true }),
        lines,
        fc.boolean(),
        async (W, H, top0, pitch, suppressed, header) => {
          const geo = geometry("detected", top0, pitch);
          const sup = new Set([...suppressed.map(lineKey), ...(header ? [headerKey()] : [])]);
          const rig = await makeRig({ image: await black(W, H), suppress: [...sup], geometry: geo });
          for (const size of SIZES) {
            const res = await handlePageImage(pageReq, rig.deps, pageParams(size));
            expect(res.status).toBe(200);
            expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
            const out = await sharp(new Uint8Array(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
            const { width: ow, height: oh, channels } = out.info;
            if (size === "thumb") expect(oh).toBeLessThanOrEqual(360);
            else expect(Math.max(ow, oh)).toBeLessThanOrEqual(size === "preview" ? 1600 : 4000);

            const box = size === "thumb" ? thumbBox(W, H) : { left: 0, top: 0, right: W, bottom: H };
            const scaleX = ow / (box.right - box.left);
            const scaleY = oh / (box.bottom - box.top);
            let checked = 0;
            for (const r of maskRects(PAGE, sup, geo, W, H)) {
              const top = Math.max(r.top, box.top);
              const bottom = Math.min(r.bottom, box.bottom);
              const left = Math.max(r.left, box.left);
              const right = Math.min(r.right, box.right);
              if (!(top < bottom && left < right)) continue;
              const y0 = Math.ceil((top - box.top) * scaleY);
              const y1 = Math.floor((bottom - box.top) * scaleY);
              const x0 = Math.ceil((left - box.left) * scaleX);
              const x1 = Math.floor((right - box.left) * scaleX);
              if (y1 - y0 < 10 || x1 - x0 < 10) continue; // too small to sample after the resize
              const y = Math.floor((y0 + y1) / 2);
              const x = Math.floor((x0 + x1) / 2);
              expect(Math.abs(out.data[(y * ow + x) * channels]! - GRAY)).toBeLessThanOrEqual(20);
              checked += 1;
            }
            const inside = suppressed.filter((n) => {
              const b = geo.bands[n - 1]!;
              return (b.bottom - b.top) * H * scaleY >= 14;
            });
            expect(checked).toBeGreaterThanOrEqual(inside.length);
          }
          expect(rig.fetchUrls.length).toBe(SIZES.length);
        },
      ),
      { seed: SEED, numRuns: MASK_RUNS },
    );
  });
});
