// The seeded fixture cache, the fixture fetch, the scenario list and the resolver side of Fixture_Mode
// (experience task 3.4). No network: `globalThis.fetch` and `net.Socket#connect` are spies that must stay unused.
//
// Validates: Requirements 24.1, 24.3, 24.4, 24.10.
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as resolvePost } from "../../src/app/api/resolve/route";
import { FIXTURE_PAGE, fixtureGeometry, fixtureSuppressions, seedFixtureCache } from "../../src/lib/fixtures/bind";
import { createFixtureFetch, FIXTURE_PAGES, fixturePageBytes } from "../../src/lib/fixtures/fetch";
import { fixtureResolveResponse } from "../../src/lib/fixtures/resolve";
import {
  cannedScenarioFor,
  loadScenarios,
  parseScenarioFile,
  scenarioEds,
  type ScenarioFile,
} from "../../src/lib/fixtures/scenarios";
import { createReaderCache } from "../../src/lib/reader/cache";
import { suppressionKey } from "../../src/lib/reader/evidence";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { silentLogger } from "../../src/lib/reader/log";
import { pageUrl } from "../../src/lib/reader/images";
import { loadPageIndex } from "../../src/lib/reader/pageIndex";
// @ts-expect-error plain .mjs script without type declarations
import { DATA_FILES } from "../../scripts/copy-data.mjs";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..");
const ED = "31-533";
const SHEET7 = FIXTURE_PAGES[0].file;

let fetchSpy: ReturnType<typeof vi.fn>;
let connectSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response("network", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  connectSpy = vi.spyOn(net.Socket.prototype, "connect");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("scenarios.json", () => {
  it("has the committed shape and the `found` and `suppressed` scenarios of the main world", async () => {
    const file = await loadScenarios();
    const ids = file.scenarios.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(["found", "suppressed"]));
    const found = file.scenarios.find((s) => s.id === "found")!;
    expect(found).toMatchObject({ world: "main", address: "74 E 7th St", eds: [ED] });
    expect(file.scenarios.find((s) => s.id === "suppressed")).toMatchObject({ world: "main", house_number: "74", suppressed_line: 12 });
    // Every scenario ED is seeded (task 7.1 added the other EDs): the sheet-7 ED is among them, with no repeat.
    expect(scenarioEds(file)).toContain(ED);
    expect(new Set(scenarioEds(file)).size).toBe(scenarioEds(file).length);
  });

  it("suppresses a line of house 74 outside lines 1 to 10 in main, a line inside 1 to 10 in withheld, none in calibrated", async () => {
    const file = await loadScenarios();
    expect(file.worlds.main.suppress).toEqual([{ ed: ED, file: SHEET7, line: 12 }]);
    expect(file.worlds.calibrated.suppress).toEqual([]);
    const w = file.worlds.withheld.suppress;
    expect(w).toHaveLength(1);
    expect(w[0]!.line).toBeGreaterThanOrEqual(1);
    expect(w[0]!.line).toBeLessThanOrEqual(10);
  });

  it("chooses a line that the recording reads as house 74 with high confidence", () => {
    // Read only: the recording is the one the cache is seeded from.
    const rec = JSON.parse(readFileSync(join(REPO, "tests", "baselines", "pages_haiku_nyc_boston.json"), "utf8")) as {
      pages: Record<string, { ed: string; file: string; response_text: string }>;
    };
    const page = Object.values(rec.pages).find((p) => p.ed === ED && p.file === SHEET7)!;
    const entry = (JSON.parse(page.response_text) as { entries: { line: number; house_number: string; confidence: string }[] }).entries.find(
      (e) => e.line === 12,
    )!;
    expect(entry).toMatchObject({ house_number: "74", confidence: "high" });
  });

  it("rejects a file of the wrong shape", () => {
    expect(parseScenarioFile(null)).toBeNull();
    expect(parseScenarioFile({ v: 2 })).toBeNull();
    const ok = JSON.parse(readFileSync(join(APP, "tests", "fixtures", "ui", "scenarios.json"), "utf8")) as ScenarioFile;
    expect(parseScenarioFile(ok)).not.toBeNull();
    expect(parseScenarioFile({ ...ok, scenarios: [ok.scenarios[0], ok.scenarios[0]] })).toBeNull(); // duplicate id
    expect(parseScenarioFile({ ...ok, worlds: { ...ok.worlds, main: { suppress: [{ ed: ED, file: SHEET7, line: 31 }] } } })).toBeNull();
  });
});

describe("canned resolve responses", () => {
  const file: ScenarioFile = {
    v: 1,
    pages: [],
    worlds: { main: { suppress: [] }, calibrated: { suppress: [] }, withheld: { suppress: [] } },
    scenarios: [
      { id: "plain", world: "main", address: "1 A St", city: "New York, NY", eds: [] },
      {
        id: "canned",
        world: "main",
        address: "9 Gone Ave",
        city: "New York, NY",
        eds: [],
        resolve: { status: "not_placed", city: "manhattan", candidates: [], candidate_total: 0, side_point: null, tie_break: "none", address_exists_today: null, map_position: null, message: "m" },
      },
    ],
  };

  it("matches the address and city text without case or extra spaces, and only for a scenario with a canned response", () => {
    expect(cannedScenarioFor(file, { address: "  9  gone AVE ", city: "new york, ny" })?.id).toBe("canned");
    expect(cannedScenarioFor(file, { address: "1 A St", city: "New York, NY" })).toBeNull();
    expect(cannedScenarioFor(file, { address: "9 Gone Ave" })).toBeNull();
    expect(cannedScenarioFor(file, "x")).toBeNull();
  });

  it("is not used for the committed scenarios: no canned response, so the real resolver answers", async () => {
    const req = new Request("http://localhost/api/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "74 E 7th St", city: "New York, NY" }),
    });
    expect(await fixtureResolveResponse(req)).toBeNull();
    expect(await req.json()).toMatchObject({ address: "74 E 7th St" }); // the body was cloned, not consumed
  });
});

describe("seedFixtureCache", () => {
  async function seeded(world: "main" | "calibrated" | "withheld") {
    const cache = createReaderCache(new MemoryKv(), silentLogger);
    await seedFixtureCache(cache, world);
    return cache;
  }

  it("puts the recorded scans, empty scans for every other page of the scenario ED, the household and the header", async () => {
    const cache = await seeded("main");
    const index = await loadPageIndex();
    const pages = index.pages("manhattan", ED);
    expect(pages.length).toBeGreaterThan(8);
    const scans = await cache.getScans(pages.map((p) => ({ ed: ED, file: p.file })));
    expect(scans.every((s) => s !== null)).toBe(true);
    for (const [i, p] of pages.entries()) {
      if (p.file === SHEET7) expect(scans[i]!.entries.length).toBeGreaterThan(10);
      else expect(scans[i]!.entries).toEqual([]);
    }
    const recorded = await cache.getScan({ ed: "15-1029", file: FIXTURE_PAGES[1].file });
    expect(recorded?.entries.length).toBeGreaterThan(0);
    // Boston's ED is not a scenario ED: its other pages are not seeded.
    const bos = index.pages("boston", "15-1029").find((p) => p.file !== FIXTURE_PAGES[1].file)!;
    expect(await cache.getScan({ ed: "15-1029", file: bos.file })).toBeNull();

    expect((await cache.getReading(FIXTURE_PAGE))?.persons.map((p) => p.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await cache.getHeader(FIXTURE_PAGE)).toEqual({ v: 1, date_started: "April 27", sheet_number: "7", enumerator_name: "Sidney Kluger" });
  });

  it("seeds detected geometry in main (computed from the fixture image) and calibrated geometry in the other worlds", async () => {
    expect((await (await seeded("main")).getGeometry(FIXTURE_PAGE))?.source).toBe("detected");
    expect((await (await seeded("calibrated")).getGeometry(FIXTURE_PAGE))?.source).toBe("calibrated");
    expect((await (await seeded("withheld")).getGeometry(FIXTURE_PAGE))?.source).toBe("calibrated");
    expect((await fixtureGeometry("main", fixturePageBytes)).bands).toHaveLength(30);
  });

  it("rejects when a fixture file is missing, so no half-seeded store is served silently", async () => {
    const cache = createReaderCache(new MemoryKv(), silentLogger);
    const io = {
      readApp: async () => {
        throw new Error("missing");
      },
      readRepo: async () => "{}",
      pageIndex: loadPageIndex,
      scenarios: loadScenarios,
      pageBytes: fixturePageBytes,
    };
    await expect(seedFixtureCache(cache, "main", io)).rejects.toThrow();
  });

  it("gives the Suppression_List of each world", async () => {
    expect([...(await fixtureSuppressions("main"))]).toEqual([suppressionKey(ED, SHEET7, 12)]);
    expect([...(await fixtureSuppressions("calibrated"))]).toEqual([]);
    expect([...(await fixtureSuppressions("withheld"))]).toEqual([suppressionKey(ED, SHEET7, 6)]);
  });
});

describe("fixture fetch", () => {
  const abort = { signal: new AbortController().signal };

  it("maps the S3 URL of each Fixture_Page_Image to the committed bytes", async () => {
    const index = await loadPageIndex();
    const f = createFixtureFetch();
    for (const fp of FIXTURE_PAGES) {
      const page = index.page(fp.ed, fp.file)!;
      const res = await f(pageUrl(page.folder, page.file), abort);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(readFileSync(join(APP, "tests", "fixtures", "ui", "pages", fp.file))));
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
  }, 30_000); // the first test of the file loads the Page_Index; under the full parallel run it can exceed 5 s

  it("answers 503 for the URL of any other page and for any other URL, without a network call", async () => {
    const index = await loadPageIndex();
    const other = index.pages("manhattan", ED).find((p) => p.file !== SHEET7)!;
    const f = createFixtureFetch();
    for (const url of [pageUrl(other.folder, other.file), "https://example.com/x.jpg", "http://127.0.0.1:9/x", "not a url"]) {
      const res = await f(url, abort);
      expect(res.status, url).toBe(503);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("answers 503 when the image file or the Page_Index cannot be read", async () => {
    const index = await loadPageIndex();
    const page = index.page(ED, SHEET7)!;
    const url = pageUrl(page.folder, page.file);
    const noFile = createFixtureFetch({ readBytes: async () => Promise.reject(new Error("gone")) });
    expect((await noFile(url, abort)).status).toBe(503);
    const noIndex = createFixtureFetch({ pageIndex: async () => Promise.reject(new Error("gone")) });
    expect((await noIndex(url, abort)).status).toBe(503);
  });
});

describe("the resolver route in Fixture_Mode", () => {
  const VARS = ["READER_FIXTURES", "VERCEL_ENV"] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of VARS) saved[k] = process.env[k];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const body = (address: string): Request =>
    new Request("http://localhost/api/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address, city: "New York, NY" }),
    });

  it("refuses in production: 503 with a fixed code, fixture_refused logged, no resolver run", async () => {
    process.env.READER_FIXTURES = "1";
    process.env.VERCEL_ENV = "production";
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await resolvePost(body("74 E 7th St"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "reader_unavailable", message: "This service is not available." } });
    expect(info).toHaveBeenCalledWith('{"code":"fixture_refused"}');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("with READER_FIXTURES off, the real resolver still runs on its own geocoder (the cache is not the fixture one)", async () => {
    delete process.env.READER_FIXTURES;
    // The real geocoder is the global fetch, here a spy that fails: the address is not in the in-memory cache.
    fetchSpy.mockImplementation(async () => {
      throw new Error("offline");
    });
    const res = await resolvePost(body("74 E 7th St"));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { fixture_miss?: boolean }).fixture_miss).toBeUndefined(); // live path unchanged
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("with READER_FIXTURES on, a cache hit is served and a miss is geocoder_unavailable, never a geocoder request", async () => {
    process.env.READER_FIXTURES = "1";
    delete process.env.VERCEL_ENV;
    expect((await resolvePost(body("74 E 7th St"))).status).toBe(200);
    const miss = await resolvePost(body("12 Unknown Pl"));
    expect(miss.status).toBe(503);
    expect(((await miss.json()) as { fixture_miss?: boolean }).fixture_miss).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
  });
});

describe("data and screenshot wiring", () => {
  it("copy-data copies the committed geocode cache into app/data (optional file)", () => {
    const entry = (DATA_FILES as { src: string; required: boolean }[]).find((f) => f.src === "tests/fixtures/geocode_cache.json");
    expect(entry).toEqual({ src: "tests/fixtures/geocode_cache.json", required: false });
  });

  it("every screens.json entry names its fixture world", () => {
    const entries = JSON.parse(readFileSync(join(APP, "e2e", "screens.json"), "utf8")) as { world?: string }[];
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) expect(["main", "calibrated", "withheld"]).toContain(e.world);
  });

  it("scripts/screens.sh starts the server in Fixture_Mode, once per world, from one build", () => {
    const sh = readFileSync(join(REPO, "scripts", "screens.sh"), "utf8");
    expect(sh).toMatch(/READER_FIXTURES=1/);
    expect(sh).toMatch(/READER_FIXTURE_WORLD="\$world"/);
    expect(sh.match(/npm --prefix app run build/g)).toHaveLength(1);
    expect(sh).toMatch(/for world in \$WORLDS/);
  });
});
