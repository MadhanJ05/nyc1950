// Feature: experience, Properties 1 and 2 extended to the Share_Card crop (task 8.2)
// Property 1: No page-derived image outside the viewer crosses the Name_Side_Limit (the share crop: Share_Crop_Limit, 0.36)
// Property 2: Suppressed lines are masked or the page is withheld
// **Validates: Requirements 17.4, 17.5, 17.6, 23.1**
//
// Property 1 subject: `shareCropBox` on every page size (odd and tiny widths included), `renderShareCrop` (it must
// refuse a box past the limit) and `shareCrop` end to end on synthetic pages that are black left of floor(W x 0.36)
// (the Share_Crop_Limit) and pure white (the sentinel) right of it: no sentinel pixel may reach the output, and the output is exactly the
// box wide.
// Property 2 subject: random suppression sets over the lines in range, the lines overlapping the crop and the header:
// any suppressed line in range gives `null` and zero page fetches; any overlap gives `null`; the Withheld_Page and
// a calibrated-only page give `null` whatever the set. A model spy and a global fetch spy see no call at all.
//
// Offline: sharp on generated rasters and the Fixture_Mode bindings, no network, no model. PROPERTY_QUICK=1 lowers the
// runs and fixes the seed; otherwise the seed is printed and PROPERTY_SEED replays it.
import fc from "fast-check";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SHARE_CROP_LIMIT, SHARE_MAX_LINES, cropBlocked, renderShareCrop, shareCrop, shareCropBox, type ShareCropDeps } from "../../src/lib/images/shareCard";
import { bindShareDeps } from "../../src/lib/images/shareDeps";
import { headerSuppressionKey, suppressionKey } from "../../src/lib/reader/evidence";
import { BOX_HEADER } from "../../src/lib/reader/images";
import { NAME_SIDE_LIMIT, bandPixelBox, gridBands, type PageGeometry, type PixelBox } from "../../src/lib/reader/lineGeometry";
import { pixelBox } from "../../src/lib/images/pageImage";
import { splitPage } from "./helpers";

const hoisted = vi.hoisted(() => ({ makeClient: vi.fn() }));
vi.mock("../../src/lib/reader/model", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/reader/model")>()),
  anthropicClient: (key: string) => hoisted.makeClient(key),
}));

const QUICK = process.env.PROPERTY_QUICK === "1";
const SEED = ((): number => {
  const given = process.env.PROPERTY_SEED;
  if (given) return Number(given);
  return QUICK ? 20261124 : Math.floor(Math.random() * 2 ** 32) | 0;
})();
console.info(`Properties 1 and 2 (shareCard.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const BOX_RUNS = QUICK ? 100 : 500;
const SHARP_RUNS = QUICK ? 8 : 20; // the sharp part is capped at 20 runs
const DEPS_RUNS = QUICK ? 25 : 100; // full shareCrop runs on the fixture world
const edge = (W: number): number => Math.floor(W * SHARE_CROP_LIMIT); // the Share_Crop_Limit (0.36), inside the Name_Side_Limit

const PAGE = { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" };
const ADDRESS = "74 E 7th St";
// A key in the environment must not reach a model call: the share bindings strip it.
const ENV = (world: "main" | "calibrated" | "withheld") => ({ READER_FIXTURES: "1", READER_FIXTURE_WORLD: world, ANTHROPIC_API_KEY: "sk-ant-test-spy" });

const globalFetchSpy = vi.fn(async () => new Response("network", { status: 200 }));
vi.stubGlobal("fetch", globalFetchSpy);
beforeEach(() => {
  hoisted.makeClient.mockClear();
  globalFetchSpy.mockClear();
});
afterAll(() => {
  // Over the whole file: no model client was ever made and nothing went to the network.
  expect(hoisted.makeClient).not.toHaveBeenCalled();
  expect(globalFetchSpy).not.toHaveBeenCalled();
});

interface Counted {
  deps: ShareCropDeps;
  fetches: () => number;
  /** Size of the last page image served. */
  size: () => { W: number; H: number } | null;
}

/** The fixture deps with suppressions replaced, a fetch counter, and optionally a synthetic page in place of the fixture image. */
function counted(world: "main" | "calibrated" | "withheld", sup: ReadonlySet<string>, image?: Uint8Array): Counted {
  const deps = bindShareDeps(ENV(world));
  if (deps === null) throw new Error("fixture deps");
  let n = 0;
  let last: { W: number; H: number } | null = null;
  const fetch: ShareCropDeps["fetch"] = async (url, init) => {
    n += 1;
    const res = image ? new Response(image as BodyInit, { status: 200 }) : await deps.fetch(url, init);
    if (res.ok) {
      const meta = await sharp(new Uint8Array(await res.clone().arrayBuffer())).metadata();
      last = { W: meta.width ?? 0, H: meta.height ?? 0 };
    }
    return res;
  };
  return { deps: { ...deps, fetch, suppressions: async () => new Set(sup) }, fetches: () => n, size: () => last };
}

// ---------------------------------------------------------------------------------------------- Property 1

const size = fc.integer({ min: 1, max: 8000 });
const detected = (): PageGeometry => ({ v: 1, version: "t", source: "detected", bands: gridBands(0.2, 0.03, 0.013) });

describe("Property 1: Name_Side_Limit (share crop)", () => {
  it("the share crop box ends at or before floor(W x 0.36), and so inside the Name_Side_Limit for every size, odd and tiny widths included", () => {
    fc.assert(
      fc.property(
        fc.oneof(size, fc.constantFrom(1, 2, 3, 7, 15, 16, 17, 19, 21, 39, 41, 199, 201, 999, 1001, 2001)),
        size,
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: SHARE_MAX_LINES - 1 }),
        (W, H, first, extra) => {
          const last = Math.min(30, first + extra);
          const box = shareCropBox(detected(), first, last, W, H);
          if (box === null) return; // no box means no crop
          expect(box.right).toBeLessThanOrEqual(edge(W));
          expect(box.right).toBeLessThanOrEqual(Math.floor(W * NAME_SIDE_LIMIT));
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeGreaterThan(box.left);
          expect(box.bottom).toBeLessThanOrEqual(H);
        },
      ),
      { seed: SEED, numRuns: BOX_RUNS },
    );
  });

  it("renderShareCrop refuses any box that reaches past floor(W x 0.36)", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 50, max: 400 }), fc.integer({ min: 50, max: 400 }), fc.integer({ min: 1, max: 40 }), async (W, H, over) => {
        const bytes = await splitPage(W, H, SHARE_CROP_LIMIT);
        const past: PixelBox = { left: 0, top: 0, right: Math.min(W, edge(W) + over), bottom: H };
        if (past.right > edge(W)) await expect(renderShareCrop(bytes, past)).rejects.toThrow(RangeError);
        const ok = await renderShareCrop(bytes, { ...past, right: edge(W) });
        expect(ok.width).toBeLessThanOrEqual(edge(W));
      }),
      { seed: SEED, numRuns: SHARP_RUNS },
    );
  });

  it("renderShareCrop of a page that is white right of the limit has no white pixel and is exactly the box wide", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.integer({ min: 200, max: 1400 }), fc.constantFrom(201, 999, 1001, 1199, 1201)),
        fc.integer({ min: 200, max: 1800 }),
        fc.integer({ min: 1, max: 25 }),
        async (W, H, first) => {
          const box = shareCropBox(detected(), first, first + SHARE_MAX_LINES - 1, W, H);
          if (box === null) return;
          const out = await renderShareCrop(await splitPage(W, H, SHARE_CROP_LIMIT), box);
          expect(out.width).toBe(Math.min(1200, box.right - box.left)); // a leaked column would widen it
          const { data } = await sharp(out.jpeg).raw().toBuffer({ resolveWithObject: true });
          let max = 0;
          for (const v of data) if (v > max) max = v;
          expect(max).toBeLessThan(255);
        },
      ),
      { seed: SEED, numRuns: SHARP_RUNS },
    );
  });

  it("shareCrop end to end on a synthetic sentinel page: no white pixel, fetch at most once", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.integer({ min: 200, max: 1400 }), fc.constantFrom(201, 999, 1001)),
        fc.integer({ min: 400, max: 1800 }),
        async (W, H) => {
          const c = counted("main", new Set(), await splitPage(W, H, SHARE_CROP_LIMIT));
          const crop = await shareCrop("manhattan", ADDRESS, c.deps);
          expect(crop).not.toBeNull();
          expect(c.fetches()).toBe(1);
          expect(crop!.width).toBeLessThanOrEqual(edge(W) - Math.floor(W * 0.06));
          const { data } = await sharp(crop!.jpeg).raw().toBuffer({ resolveWithObject: true });
          let max = 0;
          for (const v of data) if (v > max) max = v;
          expect(max).toBeLessThan(255);
        },
      ),
      { seed: SEED, numRuns: SHARP_RUNS },
    );
  });
});

// ---------------------------------------------------------------------------------------------- Property 2

const lineKey = (n: number): string => suppressionKey(PAGE.ed, PAGE.file, n);
const headerKey = (): string => headerSuppressionKey(PAGE.ed, PAGE.file);

const overlaps = (a: PixelBox, b: PixelBox): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** A random suppression set: some lines of 1..30, maybe the header, maybe keys of other pages. */
const suppressionSet = fc
  .record({
    lines: fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { maxLength: 30 }),
    header: fc.boolean(),
    foreign: fc.boolean(),
  })
  .map(({ lines, header, foreign }) => ({
    lines,
    set: new Set<string>([
      ...lines.map(lineKey),
      ...(header ? [headerKey()] : []),
      ...(foreign ? [suppressionKey("31-534", PAGE.file, 1), suppressionKey(PAGE.ed, "other.jpg", 2), headerSuppressionKey("31-534", PAGE.file)] : []),
    ]),
    header,
  }));

describe("Property 2: Suppressed lines are masked or the page is withheld (share crop)", () => {
  let base: { first: number; last: number; W: number; H: number; geo: PageGeometry };

  beforeAll(async () => {
    const c = counted("main", new Set());
    const crop = await shareCrop("manhattan", ADDRESS, c.deps);
    const geo = await c.deps.cache.getGeometry(PAGE);
    const sz = c.size();
    if (crop === null || geo === null || sz === null) throw new Error("the fixture world must give a crop with no suppression");
    expect({ ed: crop.ed, file: crop.file }).toEqual(PAGE);
    base = { first: crop.firstLine, last: crop.lastLine, ...sz, geo };
  });

  it("any suppressed line in range gives null and no page fetch; any overlap gives null; otherwise a crop", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(suppressionSet, async ({ lines, set, header }) => {
        const c = counted("main", set);
        const crop = await shareCrop("manhattan", ADDRESS, c.deps);
        const inRange = lines.some((n) => n >= base.first && n <= base.last);
        const box = shareCropBox(base.geo, base.first, base.last, base.W, base.H)!;
        const bandOverlap = lines.some((n) => overlaps(bandPixelBox(base.geo.bands[n - 1], base.W, base.H), box));
        const headerOverlap = header && overlaps(pixelBox(base.W, base.H, BOX_HEADER), box);
        if (inRange) {
          expect(crop).toBeNull();
          expect(c.fetches()).toBe(0); // before any S3 request
        } else if (bandOverlap || headerOverlap) {
          expect(crop).toBeNull();
          expect(c.fetches()).toBeLessThanOrEqual(1);
        } else {
          expect(crop).not.toBeNull();
          expect(c.fetches()).toBe(1);
        }
      }),
      { seed: SEED, numRuns: DEPS_RUNS },
    );
  });

  it("the Withheld_Page and a calibrated-only page give null with no page fetch, whatever the suppression set", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(suppressionSet, fc.constantFrom("withheld", "calibrated"), async ({ set }, world) => {
        const c = counted(world, set);
        expect(await shareCrop("manhattan", ADDRESS, c.deps)).toBeNull();
        expect(c.fetches()).toBe(0);
      }),
      { seed: SEED, numRuns: DEPS_RUNS },
    );
  });

  it("cropBlocked: a suppressed line in range, an overlapping band or an overlapping header always blocks", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 400, max: 7000 }),
        fc.integer({ min: 400, max: 7000 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: SHARE_MAX_LINES - 1 }),
        suppressionSet,
        fc.boolean(),
        (W, H, first, extra, { lines, set, header }, wide) => {
          const last = Math.min(30, first + extra);
          const geo = detected();
          const narrow = shareCropBox(geo, first, last, W, H);
          if (narrow === null) return;
          // `wide` stretches the box to the whole page, so that the header box can overlap it.
          const box: PixelBox = wide ? { left: 0, top: 0, right: W, bottom: H } : narrow;
          const blocked = cropBlocked(PAGE, set, geo, first, last, box, W, H);
          const inRange = lines.some((n) => n >= first && n <= last);
          const bandOverlap = lines.some((n) => overlaps(bandPixelBox(geo.bands[n - 1], W, H), box));
          const headerOverlap = header && overlaps(pixelBox(W, H, BOX_HEADER), box);
          expect(blocked).toBe(inRange || bandOverlap || headerOverlap);
        },
      ),
      { seed: SEED, numRuns: BOX_RUNS },
    );
  });

  it("the model spy saw no call (checked per test and over the whole file)", () => {
    expect(hoisted.makeClient).not.toHaveBeenCalled();
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });
});
