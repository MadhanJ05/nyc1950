// Feature: census-mcp, Property 4
// Property 4: Withheld or suppressed targets never produce image bytes.
// Validates: Requirements 6.1, 6.2, 6.3, 6.4.
//
// For any Region, any SuppressionSet and any Geometry_Source: when the page is a Withheld_Page (some suppressed line
// and a non-"detected" geometry), or the Region is { line: N } with N suppressed, or the Region is { header: true } with
// the header suppressed, read_page_region returns the Withheld_Note text and no image block. The cache is a stub that
// returns the generated geometry, so the refusing cases never read or decode an image. A smaller second property
// checks the other side (not withheld, not suppressed: an image, never the note), which does decode the fixture page.
//
// Offline: Fixture_Mode, a fetch spy and an empty page-cache directory. PROPERTY_QUICK=1 lowers the runs and fixes the
// seed; otherwise the seed is printed and PROPERTY_SEED replays it.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../mcp/paths";
import { buildDeps } from "../../mcp/server";
import { WITHHELD_NOTE, readPageRegion, type McpDeps } from "../../mcp/tools";
import { headerSuppressionKey, suppressionKey } from "../../src/lib/reader/evidence";
import { calibratedGeometry, type PageGeometry } from "../../src/lib/reader/lineGeometry";
import type { ReaderCache } from "../../src/lib/reader/cache";

const ED = "31-533";
const FILE = "43290879-New_York-009353-0008.jpg";
const TMP = path.join(REPO_ROOT, "tests", "results", "tmp", "read-page-region-property");
const NAME_SIDE_PCT = 52.5;

const QUICK = process.env.PROPERTY_QUICK === "1";
const SEED = ((): number => {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined) {
    const n = Number(given);
    if (Number.isInteger(n)) return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
})();
console.info(`Property 4 (readPageRegion.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);
const RUNS = QUICK ? 100 : 200;
const IMAGE_RUNS = QUICK ? 6 : 15;

type Source = "detected" | "calibrated" | "none";
type Region =
  | { line: number }
  | { header: true }
  | { box: { x0: number; y0: number; x1: number; y1: number } }
  | { page: true };

let base: McpDeps;
let urls: string[] = [];

beforeAll(async () => {
  mkdirSync(TMP, { recursive: true });
  base = await buildDeps({ READER_FIXTURES: "1" });
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** Fixture-mode deps whose Suppression_List and cached geometry are the generated ones. */
function depsFor(lines: number[], header: boolean, source: Source): McpDeps {
  urls = [];
  const keys = lines.map((n) => suppressionKey(ED, FILE, n));
  if (header) keys.push(headerSuppressionKey(ED, FILE));
  const geometry: PageGeometry | null =
    source === "none" ? null : source === "calibrated" ? calibratedGeometry() : { ...calibratedGeometry(), source: "detected" };
  return {
    ...base,
    cache: { getGeometry: async () => geometry } as unknown as ReaderCache,
    suppressions: async () => new Set(keys),
    fetch: async (url) => {
      urls.push(url);
      throw new Error("no network in this test");
    },
    dirs: { ...base.dirs, pageCache: TMP },
  };
}

const arbLines = fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { maxLength: 30 });
const arbSource = fc.constantFrom<Source>("detected", "calibrated", "none");
const arbBox = fc
  .tuple(
    fc.double({ min: 0, max: NAME_SIDE_PCT - 2, noNaN: true }),
    fc.double({ min: 0, max: 98, noNaN: true }),
    fc.double({ min: 1, max: 40, noNaN: true }),
    fc.double({ min: 1, max: 40, noNaN: true }),
  )
  .map(([x0, y0, w, h]) => ({
    box: { x0, y0, x1: Math.min(x0 + w, NAME_SIDE_PCT), y1: Math.min(y0 + h, 100) },
  }));
const arbRegion: fc.Arbitrary<Region> = fc.oneof(
  fc.integer({ min: 1, max: 30 }).map((line) => ({ line })),
  fc.constant({ header: true as const }),
  arbBox,
  fc.constant({ page: true as const }),
);

/** The requirement 6 predicate: a Withheld_Page, a suppressed line target, or a suppressed header target. */
function mustWithhold(region: Region, lines: number[], header: boolean, source: Source): boolean {
  // "none" (nothing cached) computes the fixture page's geometry, which is "detected": only a cached calibrated one withholds.
  if (source === "calibrated" && lines.length > 0) return true;
  if ("line" in region && lines.includes(region.line)) return true;
  return "header" in region && header;
}

describe("Property 4: Withheld or suppressed targets never produce image bytes", () => {
  it("returns only the Withheld_Note for a Withheld_Page, a suppressed line or a suppressed header", async () => {
    await fc.assert(
      fc.asyncProperty(arbRegion, arbLines, fc.boolean(), arbSource, async (region, lines, header, source) => {
        fc.pre(mustWithhold(region, lines, header, source));
        const deps = depsFor(lines, header, source);
        const r = await readPageRegion(deps, { city: "manhattan", ed: ED, file: FILE, region });
        expect("isError" in r).toBe(false);
        expect(r.content.some((c) => c.type === "image")).toBe(false);
        expect(r.content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
        expect(urls).toEqual([]);
      }),
      { numRuns: RUNS, seed: SEED, endOnFailure: false },
    );
    expect(readdirSync(TMP)).toEqual([]);
  });

  it("returns an image and never the Withheld_Note when the page is not withheld and the target is not suppressed", async () => {
    // Suppressed lines exist only on a detected or uncached page (a calibrated page with one is withheld); the
    // target line and the header are left unsuppressed.
    const arbCase = fc
      .tuple(arbRegion, arbLines, fc.boolean(), arbSource)
      .map(([region, lines, header, source]): [Region, number[], boolean, Source] => [
        region,
        source === "calibrated" ? [] : "line" in region ? lines.filter((n) => n !== region.line) : lines,
        "header" in region ? false : header,
        source,
      ]);
    await fc.assert(
      fc.asyncProperty(arbCase, async ([region, lines, header, source]) => {
        fc.pre(!mustWithhold(region, lines, header, source));
        const deps = depsFor(lines, header, source);
        const r = await readPageRegion(deps, { city: "manhattan", ed: ED, file: FILE, region });
        expect("isError" in r ? r.content[0].text : "ok").toBe("ok");
        expect(r.content.map((c) => c.type)).toEqual(["text", "image"]);
        expect(r.content[0].text).not.toBe(WITHHELD_NOTE);
        expect(urls).toEqual([]);
      }),
      { numRuns: IMAGE_RUNS, seed: SEED, endOnFailure: false },
    );
  });
});
