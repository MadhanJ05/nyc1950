// census-mcp task 4.1: get_cached_reading. Cache `get` reads only; allowlisted fields; suppression-filtered; no network.
import { describe, expect, it } from "vitest";
import { buildDeps } from "../../mcp/server";
import { getCachedReading, NO_READING_TEXT, type McpDeps } from "../../mcp/tools";
import { headerSuppressionKey, suppressionKey } from "../../src/lib/reader/evidence";
import { FIXTURE_PAGE } from "../../src/lib/fixtures/paths";
import type { HouseholdReading, PageHeader } from "../../src/lib/reader/types";

const INPUT = { city: "manhattan", ed: FIXTURE_PAGE.ed, file: FIXTURE_PAGE.file };
const OTHER_FILE = "43290879-New_York-009353-0009.jpg";

interface Body {
  persons?: Record<string, unknown>[];
  header?: Record<string, unknown> | null;
  message?: string;
}

async function setup(suppressed: string[] = []) {
  const urls: string[] = [];
  const base = await buildDeps({ READER_FIXTURES: "1" });
  const deps: McpDeps = {
    ...base,
    suppressions: async () => new Set(suppressed),
    fetch: async (url) => {
      urls.push(String(url));
      throw new Error("no network in this test");
    },
  };
  return { deps, urls };
}

const body = (r: Awaited<ReturnType<typeof getCachedReading>>): Body => JSON.parse(r.content[0].text) as Body;

describe("get_cached_reading", () => {
  it("returns the seeded fixture reading and header, equal to what the cache holds", async () => {
    const { deps, urls } = await setup();
    const r = await getCachedReading(deps, INPUT);
    expect("isError" in r).toBe(false);
    const stored = (await deps.cache.getReading(FIXTURE_PAGE))!;
    const header = (await deps.cache.getHeader(FIXTURE_PAGE))!;
    const out = body(r);
    expect(out.persons).toEqual(stored.persons);
    expect(Object.keys(out.persons![0]).sort()).toEqual(Object.keys(stored.persons[0]).sort());
    expect(out.header).toEqual({ date_started: header.date_started, sheet_number: header.sheet_number, enumerator_name: header.enumerator_name });
    expect(urls).toEqual([]);
  });

  it("says no reading is cached for a page with neither reading nor header", async () => {
    const { deps, urls } = await setup();
    const r = await getCachedReading(deps, { ...INPUT, file: OTHER_FILE });
    expect("isError" in r).toBe(false);
    expect(body(r)).toEqual({ message: NO_READING_TEXT });
    expect(NO_READING_TEXT).toBe("no reading is cached for this page");
    expect(urls).toEqual([]);
  });

  it("outputs only allowed keys: a stored race key and other extra keys never pass", async () => {
    const { deps } = await setup();
    const real = (await deps.cache.getReading(FIXTURE_PAGE))!;
    const dirty = { v: 1, persons: real.persons.map((p) => ({ ...p, race: "X", extra: 1 })) } as unknown as HouseholdReading;
    const dirtyHeader = { v: 1, date_started: "Apr 3", sheet_number: "7", enumerator_name: "A B", race: "X", other: 2 } as unknown as PageHeader;
    const cache = { ...deps.cache, getReading: async () => dirty, getHeader: async () => dirtyHeader } as McpDeps["cache"];
    const out = body(await getCachedReading({ ...deps, cache }, INPUT));
    expect(out.persons).toEqual(real.persons);
    expect(out.header).toEqual({ date_started: "Apr 3", sheet_number: "7", enumerator_name: "A B" });
    expect(JSON.stringify(out)).not.toMatch(/race|extra|other/);
  });

  it("drops the persons of suppressed lines and keeps the rest unchanged", async () => {
    const { deps } = await setup();
    const real = (await deps.cache.getReading(FIXTURE_PAGE))!;
    const line = real.persons[0].line;
    const { deps: sdeps } = await setup([suppressionKey(FIXTURE_PAGE.ed, FIXTURE_PAGE.file, line)]);
    const out = body(await getCachedReading(sdeps, INPUT));
    expect(out.persons).toEqual(real.persons.filter((p) => p.line !== line));
    expect(out.persons!.length).toBeLessThan(real.persons.length);
    expect(out.header).not.toBeNull();
  });

  it("drops the header when the header is suppressed and keeps the persons", async () => {
    const { deps } = await setup([headerSuppressionKey(FIXTURE_PAGE.ed, FIXTURE_PAGE.file)]);
    const real = (await deps.cache.getReading(FIXTURE_PAGE))!;
    const out = body(await getCachedReading(deps, INPUT));
    expect(out.header).toBeNull();
    expect(out.persons).toEqual(real.persons);
  });

  it("returns a Tool_Error for a file not in the Page_Index", async () => {
    const { deps } = await setup();
    const r = await getCachedReading(deps, { ...INPUT, file: "nope.jpg" });
    expect("isError" in r && r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^file: /);
  });
});
