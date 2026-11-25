// census-mcp task 2.2: list_district_pages. Cache reads and one existsSync per page; no network.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../mcp/paths";
import { buildDeps } from "../../mcp/server";
import { listDistrictPages, type McpDeps } from "../../mcp/tools";

const PAGE_FILE = "43290879-New_York-009353-0008.jpg";
const TMP = path.join(REPO_ROOT, "tests", "results", "tmp", "list-district-pages");

interface Listing {
  city: string;
  ed: string;
  pages: { file: string; image_index: number; sheet_number: string | null; cached: boolean; geometry_source: string | null }[];
}

async function fixtureDeps(urls: string[]): Promise<McpDeps> {
  const deps = await buildDeps({ READER_FIXTURES: "1" });
  return { ...deps, fetch: async (url) => { urls.push(url); throw new Error("no network in this test"); } };
}

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe("list_district_pages", () => {
  it("lists the pages of a known ED in index order with sheet, cached and geometry source", async () => {
    mkdirSync(TMP, { recursive: true });
    writeFileSync(path.join(TMP, PAGE_FILE), "x");
    const urls: string[] = [];
    const deps = { ...(await fixtureDeps(urls)), dirs: { ...(await fixtureDeps([])).dirs, pageCache: TMP } };
    const r = await listDistrictPages(deps, { city: "manhattan", ed: "31-533" });
    expect("isError" in r).toBe(false);
    const body = JSON.parse(r.content[0].text) as Listing;
    const indexes = body.pages.map((p) => p.image_index);
    expect(indexes.length).toBeGreaterThan(1);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    const seeded = body.pages.find((p) => p.file === PAGE_FILE);
    expect(seeded).toMatchObject({ cached: true, geometry_source: "detected" });
    expect(seeded?.sheet_number).toBe((await deps.cache.getHeader({ ed: "31-533", file: PAGE_FILE }))?.sheet_number ?? null);
    for (const p of body.pages.filter((q) => q.file !== PAGE_FILE)) {
      expect(p).toMatchObject({ sheet_number: null, cached: false, geometry_source: null });
    }
    expect(urls).toEqual([]);
  });

  it("returns a Tool_Error for an ED that is not in the Page_Index for the city, without any request", async () => {
    const urls: string[] = [];
    const deps = await fixtureDeps(urls);
    const r = await listDistrictPages(deps, { city: "boston", ed: "31-533" });
    expect("isError" in r && r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^ed: /);
    expect(urls).toEqual([]);
  });
});
