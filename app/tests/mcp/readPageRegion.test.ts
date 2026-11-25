// census-mcp task 3.1: read_page_region. Fixture_Mode only: a fetch spy proves there is no network, and the page cache
// directory is a temp directory that must stay empty.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../mcp/paths";
import { buildDeps } from "../../mcp/server";
import { WITHHELD_NOTE, readPageRegion, type McpDeps, type ToolResult } from "../../mcp/tools";
import { calibratedGeometry } from "../../src/lib/reader/lineGeometry";

const ED = "31-533";
const FILE = "43290879-New_York-009353-0008.jpg";
const TMP = path.join(REPO_ROOT, "tests", "results", "tmp", "read-page-region");

let urls: string[] = [];

async function makeDeps(suppressed: string[] = [], opts: { calibrated?: boolean } = {}): Promise<McpDeps> {
  const deps = await buildDeps({ READER_FIXTURES: "1" });
  urls = [];
  if (opts.calibrated) await deps.cache.putGeometry({ ed: ED, file: FILE }, calibratedGeometry());
  return {
    ...deps,
    suppressions: async () => new Set(suppressed.map((s) => `${ED}|${FILE}|${s}`)),
    fetch: async (url) => {
      urls.push(url);
      throw new Error("no network in this test");
    },
    dirs: { ...deps.dirs, pageCache: TMP },
  };
}

const call = (deps: McpDeps, region: unknown, file = FILE): Promise<ToolResult> =>
  readPageRegion(deps, { city: "manhattan", ed: ED, file, region });

async function expectImage(r: ToolResult): Promise<{ text: Record<string, unknown>; width: number; height: number }> {
  expect("isError" in r).toBe(false);
  expect(r.content.map((c) => c.type)).toEqual(["text", "image"]);
  const img = r.content[1] as { type: "image"; data: string; mimeType: string };
  expect(img.mimeType).toBe("image/jpeg");
  const meta = await sharp(Buffer.from(img.data, "base64")).metadata();
  expect(meta.format).toBe("jpeg");
  const text = JSON.parse(r.content[0].text) as Record<string, unknown>;
  expect(text).toMatchObject({ ed: ED, file: FILE, pixel_size: { width: meta.width, height: meta.height } });
  return { text, width: meta.width ?? 0, height: meta.height ?? 0 };
}

beforeAll(() => mkdirSync(TMP, { recursive: true }));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe("read_page_region", () => {
  it("returns a JPEG block and a text block for each of the four Region forms, with no request and no write", async () => {
    const deps = await makeDeps();
    const line = await expectImage(await call(deps, { line: 3 }));
    expect(line.text.region).toEqual({ line: 3 });
    expect(line.text.line).toMatchObject({ n: 3, geometry_source: "detected" });
    expect((line.text.line as { band: object }).band).toHaveProperty("x");
    expect(line.width).toBe(1600);

    await expectImage(await call(deps, { header: true }));

    const box = await expectImage(await call(deps, { box: { x0: 5, y0: 17, x1: 40, y1: 30 } }));
    expect(box.text).not.toHaveProperty("line");

    const page = await expectImage(await call(deps, { page: true }));
    expect(Math.max(page.width, page.height)).toBeLessThanOrEqual(1600);

    expect(urls).toEqual([]);
    expect(readdirSync(TMP)).toEqual([]);
  });

  it("rejects a page that is not in the Fixture_Pages or the cache without any request", async () => {
    const deps = await makeDeps();
    const other = (await deps.pageIndex()).pages("manhattan", ED).find((p) => p.file !== FILE);
    expect(other).toBeDefined();
    const r = await call(deps, { page: true }, other?.file);
    expect("isError" in r && r.isError).toBe(true);
    expect(r.content).toHaveLength(1);
    expect(urls).toEqual([]);
  });

  it("returns only the Withheld_Note for every Region of a Withheld_Page (suppressed line, calibrated geometry)", async () => {
    const deps = await makeDeps(["6"], { calibrated: true });
    for (const region of [{ line: 2 }, { header: true }, { box: { x0: 5, y0: 17, x1: 40, y1: 30 } }, { page: true }]) {
      const r = await call(deps, region);
      expect("isError" in r).toBe(false);
      expect(r.content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
    }
    expect(urls).toEqual([]);
  });

  it("returns only the Withheld_Note for a suppressed line and a suppressed header, and masks the line elsewhere", async () => {
    const deps = await makeDeps(["12", "header"]);
    expect((await call(deps, { line: 12 })).content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
    expect((await call(deps, { header: true })).content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
    await expectImage(await call(deps, { line: 13 }));

    // A box inside line 12 of a detected page is one flat Suppression_Mask colour.
    const band = (await deps.cache.getGeometry({ ed: ED, file: FILE }))?.bands[11];
    expect(band).toBeDefined();
    const b = band as { top: number; bottom: number };
    const r = await call(deps, { box: { x0: 8, y0: b.top * 100 + 0.2, x1: 40, y1: b.bottom * 100 - 0.2 } });
    await expectImage(r);
    const img = r.content[1] as { data: string };
    const ch = (await sharp(Buffer.from(img.data, "base64")).stats()).channels[0];
    expect(ch.min).toBeGreaterThanOrEqual(215);
    expect(ch.max).toBeLessThanOrEqual(235);
    expect(urls).toEqual([]);
  });

  it("returns a Tool_Error and no image when the Suppression_List cannot be loaded", async () => {
    const deps = { ...(await makeDeps()), suppressions: async () => Promise.reject(new Error("unreadable")) };
    const r = await call(deps, { page: true });
    expect("isError" in r && r.isError).toBe(true);
    expect(r.content).toHaveLength(1);
    expect(r.content[0].text).toMatch(/^suppressions: /);
  });
});
