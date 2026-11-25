// Feature: page-reader, Property 24: Line_Crop box is the page's Line_Band, rounded outward
// Validates: Requirements 8.4, 8.5, 8.7, 19.1, 19.9
// (This is the property that satisfies the superseded task 3.8.)
//
// Subject: renderLineCrop (evidence.ts) and handleLineCrop (handlers.ts) on generated page images:
//   - the box that was cut is `lineCropPixelBox` (`bandPixelBox` with `right` clamped to floor(W x 0.525)) of the band that `computeGeometry` gives for the same decoded raster,
//     it contains the band and differs from it by less than one pixel on every edge;
//   - the boxes follow the order of the lines (strictly increasing tops and centres);
//   - the output is 1,600 px wide and a pure function of the bytes (two renders are byte-identical);
//   - the route serves the bytes of that render, and answers 404 with 0 S3 requests for an invalid line, an unknown
//     page or a suppressed (ED, file, line).
// Offline: JPEGs are made with sharp from generated rasters, the S3 fetcher is a mock, the store is MemoryKv. No
// network, no Claude call; the money guard stays active.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>, e.g. `PROPERTY_SEED=123456789 npx vitest run tests/reader/lineCropProperty.test.ts`.
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { renderLineCrop, suppressionKey } from "../../src/lib/reader/evidence";
import { decodeGray } from "../../src/lib/reader/geometryOps";
import { handleLineCrop, type ReaderDeps } from "../../src/lib/reader/handlers";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex } from "../../src/lib/reader/pageIndex";
import {
  GEOMETRY_CONSTANTS,
  GEOMETRY_VERSION,
  LINE_COUNT,
  bandPixelBox,
  lineCropPixelBox,
  computeGeometry,
  type LineBand,
} from "../../src/lib/reader/lineGeometry";
import { FakeClock, createMockFetch, createRecordingGuard } from "./helpers/mocks";
import { drawSyntheticPage, type SyntheticOptions } from "./helpers/syntheticPage";

/** PROPERTY_QUICK=1 (the regression self-check): fewer runs and a fixed seed; `npm test` keeps the full runs. */
const QUICK = process.env.PROPERTY_QUICK === "1";

function readSeed(): number {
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

const SEED = readSeed();
console.info(`Property 24 (lineCropProperty.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const SMALL_RUNS = QUICK ? 30 : 120;
const REALISTIC_RUNS = QUICK ? 5 : 25;
const ROUTE_RUNS = QUICK ? 30 : 120;
const TIMEOUT_MS = 120_000;
const OUT_WIDTH = GEOMETRY_CONSTANTS.output.widthPx;

// ---------- fixtures ----------

const ED = "31-1450";
const OTHER_ED = "31-1451";

/** Page_Index with two Manhattan EDs of 3 pages each (the same file naming as handlers.test.ts). */
const INDEX = (() => {
  const manhattan: Record<string, unknown> = {};
  for (const ed of [ED, OTHER_ED]) {
    const files = Array.from({ length: 4 }, (_, i) => `${ed}-${String(i + 1).padStart(4, "0")}.jpg`);
    manhattan[ed] = [{ folder: `1950census/${ed}`, prefix: "", files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
})();
const FILES: Record<string, string[]> = {
  [ED]: INDEX.pages("manhattan", ED).map((p) => p.file),
  [OTHER_ED]: INDEX.pages("manhattan", OTHER_ED).map((p) => p.file),
};

/** Pages the index holds per ED (the Page_Index drops the first entry of each file list). */
const PAGES = FILES[ED].length;
if (PAGES < 2 || FILES[OTHER_ED].length !== PAGES) {
  throw new Error("fixture index must have the same number of pages (at least 2) in both EDs");
}

function makeDeps(image: Uint8Array, suppressed: ReadonlySet<string> = new Set()) {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const fetcher = createMockFetch(clock, image);
  const guard = createRecordingGuard();
  const deps: ReaderDeps = {
    pageIndex: async () => INDEX,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => suppressed,
    cache: createReaderCache(kv, { event: () => undefined }),
    store: kv,
    model: null,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
  };
  return { deps, fetcher };
}

const get = (): Request => new Request(`https://example.test/api/reader/line/x?g=${GEOMETRY_VERSION}`);

// ---------- generators ----------

type PageSpec =
  | { kind: "blank"; width: number; height: number; grey: number }
  | { kind: "drawn"; opts: SyntheticOptions };

async function encodeJpeg(width: number, height: number, data: Uint8Array): Promise<Uint8Array> {
  const buf = await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 1 } })
    .jpeg({ quality: 90 })
    .toBuffer();
  return new Uint8Array(buf);
}

async function encodePage(spec: PageSpec): Promise<Uint8Array> {
  if (spec.kind === "blank") {
    return encodeJpeg(spec.width, spec.height, new Uint8Array(spec.width * spec.height).fill(spec.grey));
  }
  const { image } = drawSyntheticPage(spec.opts);
  return encodeJpeg(image.width, image.height, image.data);
}

const drawnOptions = (minWidth: number, maxWidth: number): fc.Arbitrary<SyntheticOptions> =>
  fc
    .record({
      width: fc.integer({ min: minWidth, max: maxWidth }),
      aspect: fc.double({ min: 1.15, max: 1.3, noNaN: true }),
      line1Pct: fc.double({ min: 24, max: 33, noNaN: true }),
      pitchPct: fc.double({ min: 1.16, max: 1.4, noNaN: true }),
      decoys: fc.integer({ min: 0, max: 4 }),
      heavyFirst: fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }),
      noise: fc.option(
        fc.record({ seed: fc.integer({ min: 1, max: 1_000_000 }), amplitude: fc.integer({ min: 5, max: 25 }) }),
        { nil: undefined },
      ),
    })
    .map(({ width, aspect, heavyFirst, ...rest }) => ({
      ...rest,
      width,
      height: Math.round(width * aspect),
      heavy: heavyFirst === undefined ? [] : Array.from({ length: 31 }, (_, k) => k).filter((k) => k % 5 === heavyFirst),
    }));

/**
 * Small pages: blank pages of random size (at least 100 rows x 20 columns, so every band box is non-empty), which
 * always fall back to the Calibrated_Geometry, and small drawn pages (the detector may or may not accept them).
 */
const smallPageArb: fc.Arbitrary<PageSpec> = fc.oneof(
  fc.record({
    kind: fc.constant("blank" as const),
    width: fc.integer({ min: 20, max: 700 }),
    height: fc.integer({ min: 100, max: 800 }),
    grey: fc.integer({ min: 0, max: 255 }),
  }),
  drawnOptions(300, 900).map((opts): PageSpec => ({ kind: "drawn", opts })),
);

/** Realistic pages (2,000-2,400 px wide), as in geometryProperty.test.ts: the detector usually accepts these. */
const realisticPageArb: fc.Arbitrary<PageSpec> = drawnOptions(2000, 2400).map((opts): PageSpec => ({ kind: "drawn", opts }));

const ALL_LINES = Array.from({ length: LINE_COUNT }, (_, i) => i + 1);
const linesArb = fc.subarray(ALL_LINES, { minLength: 2, maxLength: 3 });

// ---------- the property on one page ----------

/** Checks the box, the order, the width and the determinism of the Line_Crops of `lines` of the page `bytes`. */
async function checkPage(bytes: Uint8Array, lines: number[]): Promise<{ source: string; width: number; height: number }> {
  // The reference: the same decode and the same detector as the render uses.
  const gray = await decodeGray(bytes);
  const W = gray.width;
  const H = gray.height;
  const ref = computeGeometry(gray);
  expect(ref.geometry.bands).toHaveLength(LINE_COUNT);

  // Every band of the page maps to a box that contains it, within one pixel, and the boxes follow the lines.
  const boxes = ref.geometry.bands.map((b: LineBand) => bandPixelBox(b, W, H));
  ref.geometry.bands.forEach((b: LineBand, i: number) => {
    const x = boxes[i];
    expect(x.left).toBeLessThanOrEqual(b.left * W);
    expect(b.left * W - x.left).toBeLessThan(1);
    expect(x.top).toBeLessThanOrEqual(b.top * H);
    expect(b.top * H - x.top).toBeLessThan(1);
    expect(x.right).toBeGreaterThanOrEqual(b.right * W);
    expect(x.right - b.right * W).toBeLessThan(1);
    expect(x.bottom).toBeGreaterThanOrEqual(b.bottom * H);
    expect(x.bottom - b.bottom * H).toBeLessThan(1);
    expect(x.right - x.left).toBeGreaterThan(0);
    expect(x.bottom - x.top).toBeGreaterThan(0);
    if (i > 0) {
      expect(x.top).toBeGreaterThan(boxes[i - 1].top);
      expect(x.top + x.bottom).toBeGreaterThan(boxes[i - 1].top + boxes[i - 1].bottom);
    }
  });

  // The renders: the box is the one computed above, the output is 1,600 px wide.
  const sorted = [...lines].sort((a, b) => a - b);
  const rendered: { line: number; top: number; centre: number }[] = [];
  for (const line of sorted) {
    const r = await renderLineCrop(bytes, line);
    expect(r.box).toEqual({ ...boxes[line - 1], right: Math.min(boxes[line - 1].right, Math.floor(W * 0.525)) });
    expect(r.geometry).toEqual(ref.geometry);
    expect(r.rules).toBe(ref.rules);
    const band = r.geometry.bands[line - 1];
    expect(r.box).toEqual(lineCropPixelBox(band, W, H));
    expect(r.box.right).toBeLessThanOrEqual(Math.floor(W * 0.525)); // strict Name_Side_Limit (Req 23.1)
    const meta = await sharp(Buffer.from(r.jpeg)).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(OUT_WIDTH);
    expect(meta.channels).toBe(1);
    rendered.push({ line, top: r.box.top, centre: r.box.top + r.box.bottom });
  }
  for (let i = 1; i < rendered.length; i++) {
    expect(rendered[i].top).toBeGreaterThan(rendered[i - 1].top);
    expect(rendered[i].centre).toBeGreaterThan(rendered[i - 1].centre);
  }

  // Two renders of the same bytes are byte-identical.
  const first = sorted[0];
  const a = await renderLineCrop(bytes, first);
  const b = await renderLineCrop(bytes, first);
  expect(Buffer.from(a.jpeg).equals(Buffer.from(b.jpeg))).toBe(true);
  expect(b.box).toEqual(a.box);
  return { source: ref.geometry.source, width: W, height: H };
}

describe("Property 24: Line_Crop box is the page's Line_Band, rounded outward", () => {
  it(
    `renderLineCrop and handleLineCrop on small and fallback pages (${SMALL_RUNS} runs)`,
    async () => {
      const sources = { detected: 0, calibrated: 0 };
      await fc.assert(
        fc.asyncProperty(smallPageArb, linesArb, async (spec, lines) => {
          const bytes = await encodePage(spec);
          const { source } = await checkPage(bytes, lines);
          sources[source as "detected" | "calibrated"]++;

          // The route serves the bytes of the render, after exactly one S3 request.
          const { deps, fetcher } = makeDeps(bytes);
          const line = lines[0];
          const res = await handleLineCrop(get(), deps, { ed: ED, file: FILES[ED][0], line: String(line) });
          expect(res.status).toBe(200);
          expect(res.headers.get("content-type")).toBe("image/jpeg");
          expect(fetcher.calls).toBe(1);
          const body = new Uint8Array(await res.arrayBuffer());
          const direct = await renderLineCrop(bytes, line);
          expect(Buffer.from(body).equals(Buffer.from(direct.jpeg))).toBe(true);
        }),
        { numRuns: SMALL_RUNS, seed: SEED },
      );
      console.info(`Property 24 small pages: geometry sources ${JSON.stringify(sources)}`);
      expect(sources.calibrated).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );

  it(
    `renderLineCrop on realistic-size pages (${REALISTIC_RUNS} runs)`,
    async () => {
      const sources = { detected: 0, calibrated: 0 };
      await fc.assert(
        fc.asyncProperty(realisticPageArb, linesArb, async (spec, lines) => {
          const bytes = await encodePage(spec);
          const { source } = await checkPage(bytes, lines);
          sources[source as "detected" | "calibrated"]++;
        }),
        { numRuns: REALISTIC_RUNS, seed: SEED },
      );
      console.info(`Property 24 realistic pages: geometry sources ${JSON.stringify(sources)}`);
    },
    TIMEOUT_MS,
  );

  it(
    `handleLineCrop answers 404 with 0 S3 requests for invalid lines, unknown pages and suppressed triples (${ROUTE_RUNS} runs)`,
    async () => {
      const image = await encodePage({ kind: "blank", width: 120, height: 150, grey: 200 });
      const VALID = /^([1-9]|[12]\d|30)$/;
      const FIXED_INVALID = [
        "0", "31", "-1", "1.5", "abc", "01", "1e1", "", "+1", " 1", "1 ", "0x1", "1\n", "30.0", "100", "NaN", "Infinity",
        "-0", "00", "3 0", "1,5", "\u0661", "٣", "１", "1\u0000",
      ];
      const invalidLineArb: fc.Arbitrary<string> = fc
        .oneof(
          fc.constantFrom(...FIXED_INVALID),
          fc.integer({ min: -1000, max: 1000 }).map(String),
          fc.double({ noNaN: false }).map(String),
          fc.string({ maxLength: 6 }),
        )
        .filter((s) => !VALID.test(s));

      const knownPairArb = fc
        .record({ ed: fc.constantFrom(ED, OTHER_ED), n: fc.integer({ min: 0, max: PAGES - 1 }) })
        .map(({ ed, n }) => ({ ed, file: FILES[ed][n] }));
      /** Unknown: an ED that is not in the index, a file that is not in the ED, or a file of the other ED. */
      const unknownPageArb = fc.oneof(
        fc.record({ ed: fc.string({ maxLength: 10 }), file: fc.constantFrom(...FILES[ED], "nope.jpg") }).filter((p) => p.ed !== ED && p.ed !== OTHER_ED),
        knownPairArb.chain(({ ed, file }) =>
          fc.oneof(
            fc.string({ maxLength: 12 }).filter((f) => !FILES[ed].includes(f)).map((f) => ({ ed, file: f })),
            fc.constant({ ed: ed === ED ? OTHER_ED : ED, file }),
          ),
        ),
      );

      const suppressedArb = fc.uniqueArray(
        fc.record({ ed: fc.constantFrom(ED, OTHER_ED), n: fc.integer({ min: 0, max: PAGES - 1 }), line: fc.integer({ min: 1, max: 30 }) }),
        { minLength: 1, maxLength: 8, selector: (t) => `${t.ed}|${t.n}|${t.line}` },
      );

      const notFoundBodies = new Set<string>();
      const expectNotFound = async (res: Response): Promise<void> => {
        expect(res.status).toBe(404);
        expect(res.headers.get("cache-control")).toBe("no-store");
        notFoundBodies.add(await res.text());
      };

      await fc.assert(
        fc.asyncProperty(
          invalidLineArb,
          unknownPageArb,
          suppressedArb,
          fc.integer({ min: 1, max: 30 }),
          knownPairArb,
          async (badLine, unknown, suppressedTriples, anyLine, known) => {
            const suppressed = new Set(suppressedTriples.map((t) => suppressionKey(t.ed, FILES[t.ed][t.n], t.line)));
            const { deps, fetcher } = makeDeps(image, suppressed);

            // An invalid line on a real page.
            await expectNotFound(await handleLineCrop(get(), deps, { ...known, line: badLine }));
            // An unknown page with a valid line.
            await expectNotFound(await handleLineCrop(get(), deps, { ...unknown, line: String(anyLine) }));
            // An unknown page with an invalid line.
            await expectNotFound(await handleLineCrop(get(), deps, { ...unknown, line: badLine }));
            // Every suppressed triple.
            for (const t of suppressedTriples) {
              await expectNotFound(
                await handleLineCrop(get(), deps, { ed: t.ed, file: FILES[t.ed][t.n], line: String(t.line) }),
              );
            }
            expect(fetcher.calls).toBe(0);

            // A page and line that are not suppressed are served, with one S3 request.
            if (!suppressed.has(suppressionKey(known.ed, known.file, anyLine))) {
              const ok = await handleLineCrop(get(), deps, { ...known, line: String(anyLine) });
              expect(ok.status).toBe(200);
              expect(fetcher.calls).toBe(1);
            }
          },
        ),
        { numRuns: ROUTE_RUNS, seed: SEED },
      );
      // All the 404 answers have the same body (nothing tells a suppressed line from an unknown page).
      expect(notFoundBodies.size).toBe(1);
    },
    TIMEOUT_MS,
  );
});
