// census-mcp task 6.1: the consolidated tool tests with a Fetch_Spy (requirements 9.4, 9.6). The spy wraps
// `createFixtureFetch()`, so a request the tools should not make would be answered (or refused) like the real
// sources, and every request is recorded with its URL and method. The per-tool files hold the detailed cases; this
// file asserts the recorded requests of each branch and the validation errors of requirement 2.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixtureFetch } from "../../src/lib/fixtures/fetch";
import { FIXTURE_PAGE } from "../../src/lib/fixtures/paths";
import { calibratedGeometry } from "../../src/lib/reader/lineGeometry";
import { S3_PREFIX, type FetchLike } from "../../src/lib/reader/images";
import type { HouseholdReading, PageHeader } from "../../src/lib/reader/types";
import { REPO_ROOT } from "../../mcp/paths";
import { buildDeps } from "../../mcp/server";
import {
  INTERNAL_ERROR_TEXT,
  NO_READING_TEXT,
  WITHHELD_NOTE,
  getCachedReading,
  listDistrictPages,
  readPageRegion,
  resolveAddress,
  type McpDeps,
  type ToolResult,
} from "../../mcp/tools";

const ED = FIXTURE_PAGE.ed;
const FILE = FIXTURE_PAGE.file;
const OTHER_FILE = "43290879-New_York-009353-0009.jpg";
const NARA_HOST = new URL(S3_PREFIX).hostname;
const CENSUS_HOST = "geocoding.geo.census.gov";
const TMP_ROOT = path.join(REPO_ROOT, "tests", "results", "tmp");

interface Call {
  url: string;
  method: string;
}

/** The Fetch_Spy: records URL and method, then answers like `createFixtureFetch()`. */
function makeSpy(): { fetch: FetchLike; calls: Call[] } {
  const inner = createFixtureFetch();
  const calls: Call[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url: String(url), method: (init as { method?: string } | undefined)?.method ?? "GET" });
      return inner(url, init);
    },
  };
}

const hosts = (calls: Call[]): string[] => calls.map((c) => new URL(c.url).hostname);

const temps: string[] = [];
function tempDir(): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(path.join(TMP_ROOT, "mcp-tools-"));
  temps.push(dir);
  return dir;
}
// buildDeps in Fixture_Mode decodes the fixture page to seed its geometry: do it once. No test writes to this cache.
let base: McpDeps;
beforeAll(async () => {
  mkdirSync(TMP_ROOT, { recursive: true });
  base = await buildDeps({ READER_FIXTURES: "1" });
});
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

interface Setup {
  deps: McpDeps;
  spy: ReturnType<typeof makeSpy>;
  pageCache: string;
}

/** Fixture deps (seeded reading, header, geometry) with the spy as `fetch` and a temp, empty Local_Page_Cache. */
async function fixtureSetup(suppressed: string[] = []): Promise<Setup> {
  const spy = makeSpy();
  const pageCache = path.join(tempDir(), "pages");
  return {
    spy,
    pageCache,
    deps: {
      ...base,
      fetch: spy.fetch,
      suppressions: async () => new Set(suppressed.map((s) => `${ED}|${FILE}|${s}`)),
      dirs: { ...base.dirs, pageCache },
    },
  };
}

/** Non-fixture deps over the same cache: the page comes through the spy from the NARA host and is written to disk. */
async function liveSetup(): Promise<Setup> {
  const s = await fixtureSetup();
  return { ...s, deps: { ...s.deps, fixtureMode: false } };
}

const isError = (r: ToolResult): boolean => "isError" in r && r.isError === true;
const text = (r: ToolResult): string => r.content[0].text;
const json = <T = Record<string, unknown>>(r: ToolResult): T => JSON.parse(text(r)) as T;

function expectImage(r: ToolResult): { text: Record<string, unknown>; image: string } {
  expect(isError(r)).toBe(false);
  expect(r.content.map((c) => c.type)).toEqual(["text", "image"]);
  return { text: json(r), image: (r.content[1] as { data: string }).data };
}

const REGIONS = [{ line: 3 }, { header: true }, { box: { x0: 5, y0: 17, x1: 40, y1: 30 } }, { page: true }] as const;
const readArgs = (region: unknown, file: string = FILE) => ({ city: "manhattan", ed: ED, file, region });

describe("resolve_address with the Fetch_Spy", () => {
  it("online: a geocode cache miss requests only the Census geocoder", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await resolveAddress({ ...deps, fixtureMode: false }, { address: "99997 Nowhere Pl", city: "manhattan" });
    expect(isError(r)).toBe(false);
    expect(spy.calls.length).toBeGreaterThan(0);
    expect(new Set(hosts(spy.calls))).toEqual(new Set([CENSUS_HOST]));
    expect(json<{ status: string }>(r).status).toBe("geocoder_unavailable"); // the fixture fetch answers 503
  });

  it("offline: no request; a cache miss returns the resolver's own response with no new status", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await resolveAddress(deps, { address: "99996 Nowhere Pl", city: "manhattan", offline: true });
    expect(isError(r)).toBe(false);
    expect(spy.calls).toEqual([]);
    expect(json<{ status: string }>(r).status).toBe("geocoder_unavailable");
  });
});

describe("list_district_pages with the Fetch_Spy", () => {
  it("known ED: pages listed, no request", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await listDistrictPages(deps, { city: "manhattan", ed: ED });
    expect(isError(r)).toBe(false);
    const pages = json<{ pages: { file: string; geometry_source: string | null }[] }>(r).pages;
    expect(pages.find((p) => p.file === FILE)?.geometry_source).toBe("detected");
    expect(spy.calls).toEqual([]);
  });

  it("unknown ED: a Tool_Error naming ed, no request", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await listDistrictPages(deps, { city: "manhattan", ed: "0-0" });
    expect(isError(r)).toBe(true);
    expect(text(r)).toMatch(/^ed: /);
    expect(spy.calls).toEqual([]);
  });
});

describe("read_page_region with the Fetch_Spy", () => {
  it("Fixture_Mode: all four Region forms, no request at all and nothing written", async () => {
    const { deps, spy, pageCache } = await fixtureSetup();
    for (const region of REGIONS) expectImage(await readPageRegion(deps, readArgs(region)));
    expect(spy.calls).toEqual([]);
    expect(existsSync(pageCache) ? readdirSync(pageCache) : []).toEqual([]);
  });

  it.each(REGIONS.map((r) => [Object.keys(r)[0], r] as const))(
    "cold local cache, %s: one GET to the NARA bucket only, the file is written, a second call is warm",
    async (_name, region) => {
      const { deps, spy, pageCache } = await liveSetup();
      expectImage(await readPageRegion(deps, readArgs(region)));
      expect(spy.calls).toHaveLength(1);
      expect(spy.calls[0].method).toBe("GET");
      expect(hosts(spy.calls)).toEqual([NARA_HOST]);
      expect(spy.calls[0].url.endsWith(FILE)).toBe(true);
      expect(readdirSync(pageCache)).toEqual([FILE]);

      expectImage(await readPageRegion(deps, readArgs(region)));
      expect(spy.calls).toHaveLength(1);
    },
  );

  it("a fetch failure on a cold cache is a Tool_Error and writes nothing", async () => {
    const { deps, spy, pageCache } = await liveSetup();
    // OTHER_FILE is in the Page_Index but not served by the fixture fetch (HTTP 503).
    const r = await readPageRegion(deps, readArgs({ page: true }, OTHER_FILE));
    expect(isError(r)).toBe(true);
    expect(r.content).toHaveLength(1);
    expect(text(r)).toMatch(/^file: /);
    expect(new Set(hosts(spy.calls))).toEqual(new Set([NARA_HOST]));
    expect(existsSync(pageCache) ? readdirSync(pageCache) : []).toEqual([]);
  });

  it("a Withheld_Page returns only the Withheld_Note for every Region, with no request", async () => {
    const s = await fixtureSetup(["6"]);
    const { spy } = s;
    const deps = { ...s.deps, cache: { ...s.deps.cache, getGeometry: async () => calibratedGeometry() } as McpDeps["cache"] };
    for (const region of REGIONS) {
      const r = await readPageRegion(deps, readArgs(region));
      expect(isError(r)).toBe(false);
      expect(r.content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
    }
    expect(spy.calls).toEqual([]);
  });

  it("a header-suppressed page: the header Region is the Withheld_Note, a line Region is still an image", async () => {
    const { deps, spy } = await fixtureSetup(["header"]);
    expect((await readPageRegion(deps, readArgs({ header: true }))).content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
    expectImage(await readPageRegion(deps, readArgs({ line: 3 })));
    expect(spy.calls).toEqual([]);
  });

  it("a suppressed line on a detected page: that line is the Withheld_Note and a box over it is one mask colour", async () => {
    const { deps, spy } = await fixtureSetup(["12"]);
    expect((await readPageRegion(deps, readArgs({ line: 12 }))).content).toEqual([{ type: "text", text: WITHHELD_NOTE }]);
    const band = (await deps.cache.getGeometry({ ed: ED, file: FILE }))?.bands[11];
    expect(band).toBeDefined();
    const b = band as { top: number; bottom: number };
    const { image } = expectImage(
      await readPageRegion(deps, readArgs({ box: { x0: 8, y0: b.top * 100 + 0.2, x1: 40, y1: b.bottom * 100 - 0.2 } })),
    );
    const ch = (await sharp(Buffer.from(image, "base64")).stats()).channels[0];
    expect(ch.min).toBeGreaterThanOrEqual(215);
    expect(ch.max).toBeLessThanOrEqual(235);
    expect(spy.calls).toEqual([]);
  });

  it("a Suppression_List load failure is a Tool_Error with no image, before any page access", async () => {
    const { deps, spy } = await liveSetup();
    const failing = { ...deps, suppressions: () => Promise.reject(new Error("unreadable")) };
    const r = await readPageRegion(failing, readArgs({ page: true }));
    expect(isError(r)).toBe(true);
    expect(r.content).toHaveLength(1);
    expect(text(r)).toMatch(/^suppressions: /);
    expect(spy.calls).toEqual([]);
  });
});

describe("get_cached_reading with the Fetch_Spy", () => {
  const INPUT = { city: "manhattan", ed: ED, file: FILE };

  it("hit: the seeded persons and header, no request", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await getCachedReading(deps, INPUT);
    const out = json<{ persons: { line: number }[]; header: Record<string, unknown> }>(r);
    expect(out.persons.length).toBeGreaterThan(0);
    expect(Object.keys(out.header).sort()).toEqual(["date_started", "enumerator_name", "sheet_number"]);
    expect(spy.calls).toEqual([]);
  });

  it("miss: the fixed text, no request", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await getCachedReading(deps, { ...INPUT, file: OTHER_FILE });
    expect(isError(r)).toBe(false);
    expect(json(r)).toEqual({ message: NO_READING_TEXT });
    expect(spy.calls).toEqual([]);
  });

  it("no race key or other stored extra key appears anywhere in the output", async () => {
    const { deps } = await fixtureSetup();
    const real = (await deps.cache.getReading(FIXTURE_PAGE))!;
    const dirty = { v: 1, persons: real.persons.map((p) => ({ ...p, race: "X", extra: 1 })) } as unknown as HouseholdReading;
    const dirtyHeader = { v: 1, date_started: "d", sheet_number: "7", enumerator_name: "e", race: "X" } as unknown as PageHeader;
    const cache = { ...deps.cache, getReading: async () => dirty, getHeader: async () => dirtyHeader } as McpDeps["cache"];
    const r = await getCachedReading({ ...deps, cache }, INPUT);
    expect(text(r)).not.toMatch(/race|extra/);
    expect(json<{ persons: object[] }>(r).persons).toEqual(real.persons);
  });

  it("a Suppression_List load failure is a Tool_Error with no reading", async () => {
    const { deps, spy } = await fixtureSetup();
    const r = await getCachedReading({ ...deps, suppressions: () => Promise.reject(new Error("unreadable")) }, INPUT);
    expect(isError(r)).toBe(true);
    expect(text(r)).toMatch(/^suppressions: /);
    expect(text(r)).not.toMatch(/surname/);
    expect(spy.calls).toEqual([]);
  });
});

describe("input validation (requirement 2): a Tool_Error naming the field, before any file or network access", () => {
  const box = (b: Record<string, number>) => readArgs({ box: b });
  // [tool, input, text the error must start with or contain]
  const cases: [string, "resolve_address" | "list_district_pages" | "read_page_region" | "get_cached_reading", unknown, RegExp][] = [
    ["missing address", "resolve_address", {}, /^address/],
    ["wrong type of address", "resolve_address", { address: 5 }, /^address/],
    ["unknown city value", "list_district_pages", { city: "chicago", ed: ED }, /^city/],
    ["missing ed", "list_district_pages", { city: "manhattan" }, /^ed/],
    ["unknown ed", "get_cached_reading", { city: "manhattan", ed: "0-0", file: FILE }, /^ed/],
    ["file not in the Page_Index", "get_cached_reading", { city: "manhattan", ed: ED, file: "nope.jpg" }, /^file/],
    ["unknown input key", "list_district_pages", { city: "manhattan", ed: ED, extra: 1 }, /extra/],
    ["region with two forms", "read_page_region", readArgs({ line: 3, page: true }), /^region/],
    ["region of no form", "read_page_region", readArgs({}), /^region/],
    ["region missing", "read_page_region", { city: "manhattan", ed: ED, file: FILE }, /^region/],
    ["line 0", "read_page_region", readArgs({ line: 0 }), /^region\.line/],
    ["line 31", "read_page_region", readArgs({ line: 31 }), /^region\.line/],
    ["line 2.5", "read_page_region", readArgs({ line: 2.5 }), /^region\.line/],
    ["box x0 >= x1", "read_page_region", box({ x0: 40, y0: 10, x1: 40, y1: 20 }), /^region\.box/],
    ["box y0 >= y1", "read_page_region", box({ x0: 5, y0: 20, x1: 40, y1: 20 }), /^region\.box/],
    ["box x0 < 0", "read_page_region", box({ x0: -1, y0: 10, x1: 40, y1: 20 }), /^region\.box/],
    ["box y1 > 100", "read_page_region", box({ x0: 5, y0: 10, x1: 40, y1: 101 }), /^region\.box/],
    ["box x1 > 52.5 names the Name_Side_Limit", "read_page_region", box({ x0: 5, y0: 10, x1: 52.6, y1: 20 }), /Name_Side_Limit/],
    ["box x1 = 100 names the Name_Side_Limit", "read_page_region", box({ x0: 5, y0: 10, x1: 100, y1: 20 }), /^region\.box\.x1.*Name_Side_Limit/],
  ];

  it.each(cases)("%s", async (_name, tool, input, expected) => {
    const { deps, spy, pageCache } = await liveSetup(); // non-fixture: a request or a write would be possible
    const run = { resolve_address: resolveAddress, list_district_pages: listDistrictPages, read_page_region: readPageRegion, get_cached_reading: getCachedReading }[tool];
    const r = await run(deps, input);
    expect(isError(r)).toBe(true);
    expect(r.content).toHaveLength(1);
    expect(text(r)).toMatch(expected);
    expect(text(r)).not.toMatch(/\n\s+at |\/Users\//); // no stack trace, no path
    expect(spy.calls).toEqual([]);
    expect(existsSync(pageCache)).toBe(false);
  });

  it("box x1 exactly 52.5 is accepted", async () => {
    const { deps } = await fixtureSetup();
    expectImage(await readPageRegion(deps, box({ x0: 5, y0: 17, x1: 52.5, y1: 30 })));
  });

  it("an unexpected exception returns the fixed generic text only", async () => {
    const { deps } = await fixtureSetup();
    const r = await getCachedReading({ ...deps, cache: { ...deps.cache, getReading: () => Promise.reject(new Error("secret detail")) } as McpDeps["cache"] }, { city: "manhattan", ed: ED, file: FILE });
    expect(isError(r)).toBe(true);
    expect(text(r)).toBe(INTERNAL_ERROR_TEXT);
  });
});
