// The Fixture_Scenarios of Fixture_Mode (experience task 7.1; Requirement 24.6), through the real route handlers.
//
// - the committed list covers every scenario Requirement 24.6 names;
// - the five scripted scenarios (`found_unconfirmed`, `partial`, `budget_exhausted`, `reader_unavailable`,
//   `source_unavailable`) make the reader routes answer from their `script`; a request that is not theirs still reaches
//   the real reader;
// - the four canned resolve scenarios (`not_placed`, `not_covered`, `geocoder_unavailable`) answer
//   `/api/resolve` without a geocode lookup;
// - the scenarios that use the real resolver and the real reader (`not_found` with 2 to 4 and with 1 Candidate, the address
//   that no longer exists) end in `not_found`.
//
// No network request and no model call: `fetch` and the socket are spies that must stay unused.
//
// Validates: Requirements 24.1, 24.6
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as lookupPost } from "../../src/app/api/reader/lookup/route";
import { POST as readPost } from "../../src/app/api/reader/read/route";
import { POST as scanPost } from "../../src/app/api/reader/scan/route";
import { POST as resolvePost } from "../../src/app/api/resolve/route";
import { resetFixtureStore } from "../../src/lib/fixtures/bind";
import { loadScenarios, parseScenarioFile, type Scenario, type ScenarioFile } from "../../src/lib/fixtures/scenarios";
import { resetScriptCursors, scriptedReaderResponse } from "../../src/lib/fixtures/script";
import { resetSharedMemoryKv } from "../../src/lib/reader/bind";
import { GEOMETRY_VERSION } from "../../src/lib/reader/lineGeometry";
import { loadPageIndex } from "../../src/lib/reader/pageIndex";
import { parseSearchReport } from "../../src/lib/reader/searchReport";
import type { LookupResult, LookupStarted, ReadResponse, ScanResponse } from "../../src/lib/reader/types";
import type { ResolveResponse } from "../../src/lib/resolver/types";

/**
 * Requirement 24.6, one entry per scenario it names: the id of the committed scenario and what makes it the one. Update
 * this list together with the requirement.
 */
const REQ_24_6: { name: string; id: string; check: (s: Scenario) => boolean }[] = [
  { name: "found", id: "found", check: (s) => s.world === "main" },
  { name: "found_unconfirmed", id: "found_unconfirmed", check: (s) => s.script !== undefined },
  // Zero-choice lookup (Req 42.1): these five replace `incomplete`, `not_found_candidates`, `not_found_one_candidate`, `needs_disambiguation`.
  { name: "partial", id: "partial", check: (s) => s.script !== undefined },
  { name: "not_found_kenwood", id: "not_found_kenwood", check: (s) => s.eds.length === 2 && s.address === "15 Kenwood St" },
  { name: "not_found_nearby", id: "not_found_nearby", check: (s) => s.eds.length === 1 && s.street === "E 7th St" },
  { name: "multi_place_washington", id: "multi_place_washington", check: (s) => s.resolve?.status === "multi_place" && (s.resolve.places?.length ?? 0) >= 2 },
  { name: "erased_w63", id: "erased_w63", check: (s) => s.resolve?.status === "street_position" },
  { name: "not_placed", id: "not_placed", check: (s) => s.resolve?.status === "not_placed" },
  { name: "not_covered", id: "not_covered", check: (s) => s.resolve?.status === "not_covered" },
  { name: "budget_exhausted", id: "budget_exhausted", check: (s) => s.script !== undefined },
  { name: "rate_limited", id: "rate_limited", check: (s) => s.script === undefined && s.resolve === undefined && s.eds.length === 0 },
  { name: "reader_unavailable", id: "reader_unavailable", check: (s) => s.script?.lookup?.status === 503 },
  { name: "source_unavailable", id: "source_unavailable", check: (s) => s.script?.scan?.[0]?.status === 502 },
  { name: "geocoder_unavailable", id: "geocoder_unavailable", check: (s) => s.resolve?.status === "geocoder_unavailable" },
  { name: "address_exists_today false", id: "address_not_on_map", check: (s) => s.world === "main" },
  { name: "Page with Geometry_Source calibrated", id: "calibrated", check: (s) => s.world === "calibrated" },
  { name: "suppressed line on a detected Page", id: "suppressed", check: (s) => s.world === "main" && typeof s.suppressed_line === "number" },
  { name: "Withheld_Page", id: "withheld", check: (s) => s.world === "withheld" },
];

const ED = "31-533";
const ENV_KEYS = ["READER_FIXTURES", "READER_FIXTURE_WORLD"] as const;
const saved: Record<string, string | undefined> = {};
let fetchSpy: ReturnType<typeof vi.fn>;
let connectSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.READER_FIXTURES = "1";
  delete process.env.READER_FIXTURE_WORLD;
  resetFixtureStore();
  resetSharedMemoryKv();
  resetScriptCursors();
  fetchSpy = vi.fn(async () => new Response("network", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  connectSpy = vi.spyOn(net.Socket.prototype, "connect");
  for (const m of ["info", "log", "warn"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});

afterEach(() => {
  // In every test: no network request and no model call.
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(connectSpy).not.toHaveBeenCalled();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetFixtureStore();
  resetSharedMemoryKv();
  resetScriptCursors();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const post = (path: string, body: unknown): Request =>
  new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function scenario(id: string): Promise<Scenario> {
  const s = (await loadScenarios()).scenarios.find((x) => x.id === id);
  if (s === undefined) throw new Error(`no scenario ${id}`);
  return s;
}

async function resolve(s: Scenario): Promise<{ status: number; body: ResolveResponse }> {
  const res = await resolvePost(post("/api/resolve", { address: s.address, city: s.city }));
  return { status: res.status, body: (await res.json()) as ResolveResponse };
}

interface Run {
  lookupStatus: number;
  scanStatuses: number[];
  started: LookupStarted | null;
  scans: ScanResponse[];
  read: ReadResponse | null;
  result: LookupResult | null;
}

/** The three reader calls the orchestrator makes, one request at a time. */
async function drive(s: Scenario, eds: string[], city: "manhattan" | "boston" = s.city.toLowerCase().startsWith("boston") ? "boston" : "manhattan", places?: (string | null)[]): Promise<Run> {
  const run: Run = { lookupStatus: 0, scanStatuses: [], started: null, scans: [], read: null, result: null };
  const lr = await lookupPost(post("/api/reader/lookup", { house_number: s.house_number, street: s.street, city, eds, ...(places ? { places } : {}) }));
  run.lookupStatus = lr.status;
  if (lr.status !== 200) return run;
  run.started = (await lr.json()) as LookupStarted;
  let next = run.started.next;
  while (next !== null) {
    const sr = await scanPost(post("/api/reader/scan", { lookup_id: run.started.lookup_id, pages: next.pages }));
    run.scanStatuses.push(sr.status);
    if (sr.status !== 200) return run;
    const body = (await sr.json()) as ScanResponse;
    run.scans.push(body);
    run.result = body.result ?? run.result;
    if (body.result !== undefined) {
      if ((body.read_plan ?? []).length > 0) {
        const rd = await readPost(post("/api/reader/read", { lookup_id: run.started.lookup_id, pages: body.read_plan!.slice(0, 4) }));
        run.read = (await rd.json()) as ReadResponse;
        run.result = run.read.result;
      }
      return run;
    }
    next = body.next;
  }
  return run;
}

describe("the committed list covers Requirement 24.6", () => {
  it("has a scenario for each item of the requirement, and the file is valid", async () => {
    const file = await loadScenarios();
    expect(parseScenarioFile(JSON.parse(JSON.stringify(file)))).not.toBeNull();
    const missing = REQ_24_6.filter((r) => {
      const s = file.scenarios.find((x) => x.id === r.id);
      return s === undefined || !r.check(s);
    }).map((r) => r.name);
    expect(missing).toEqual([]);
    expect(new Set(file.scenarios.map((s) => s.id)).size).toBe(file.scenarios.length);
  });

  it("scripts only the five scenarios the design names, and cans only the four canned ones", async () => {
    const file: ScenarioFile = await loadScenarios();
    expect(file.scenarios.filter((s) => s.script !== undefined).map((s) => s.id).sort()).toEqual(
      ["budget_exhausted", "found_unconfirmed", "partial", "reader_unavailable", "source_unavailable"],
    );
    const canned = file.scenarios.filter((s) => s.resolve !== undefined && s.script === undefined).map((s) => s.id).sort();
    for (const id of ["geocoder_unavailable", "not_covered", "not_placed"]) expect(canned).toContain(id);
    // The zero-choice scenarios carry a canned resolve answer made by the real resolver code, and run the real reader.
    for (const id of ["not_found_kenwood", "not_found_nearby", "multi_place_washington", "erased_w63"]) expect(canned).toContain(id);
    expect(canned.some((id) => ["incomplete", "needs_disambiguation", "not_found_candidates", "not_found_one_candidate"].includes(id))).toBe(false);
  });
});

describe("scripted evidence", () => {
  it("carries the current Geometry_Version in every Line_Crop URL, so a new version fails here and not on screen", async () => {
    const steps = (await scenario("found_unconfirmed")).script!.read!;
    const urls = JSON.stringify(steps).match(/\/api\/reader\/line\/[^"]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toContain(`g=${GEOMETRY_VERSION}`);
  });
});

describe("scripted scenarios answer the reader routes from their script", () => {
  it("found_unconfirmed ends in found_unconfirmed with the unconfirmed street, and reads the persons", async () => {
    const s = await scenario("found_unconfirmed");
    const run = await drive(s, [ED]);
    expect(run.started!.lookup_id).toBe("scripted-found_unconfirmed");
    expect(run.result!.outcome).toBe("found_unconfirmed");
    const match = run.result!.matches[0]!;
    expect(match).toMatchObject({ match_strength: "street_unconfirmed", house_number: "74", street_note: "street not legible on the page" });
    expect(match.segments.flatMap((g) => g.persons)).toHaveLength(10);
    // The scripted segment states the coverage of the Household_Fixture it copies: lines 1 to 10 (nyc-map Req 1.2).
    expect(match.segments.map((g) => g.covered_lines)).toEqual([[1, 10]]);
    expect(run.read!.remaining).toEqual([]);
  });

  it("partial ends in partial with a valid Search_Report, counts per cause and retry same_search", async () => {
    const sc = await scenario("partial");
    const run = await drive(sc, sc.eds);
    expect(run.result!.outcome).toBe("partial");
    expect(run.result!.matches).toEqual([]);
    const report = parseSearchReport(JSON.parse(JSON.stringify(run.result!.search_report)));
    expect(report).not.toBeNull();
    expect(report).toMatchObject({ stop: "daily_budget", retry: "same_search", reasons: [] });
    expect(report!.unread_by_cause.fetch_failed).toBe(2);
    expect(report!.unread_by_cause.daily_budget).toBeGreaterThan(0);
    expect(run.scans.at(-1)!.progress.finished).toBe(true);
  });

  it("budget_exhausted ends with the budget_exhausted notice and outcome, and no match", async () => {
    const run = await drive(await scenario("budget_exhausted"), [ED]);
    expect(run.scans.at(-1)!.notices).toContain("budget_exhausted");
    expect(run.result).toMatchObject({ outcome: "budget_exhausted", matches: [] });
  });

  it("reader_unavailable answers the lookup with HTTP 503 and the fixed code", async () => {
    const res = await lookupPost(post("/api/reader/lookup", { house_number: "69", street: "E 7th St", city: "manhattan", eds: [ED] }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "reader_unavailable" });
  });

  it("source_unavailable starts the lookup and answers the first scan with HTTP 502", async () => {
    const run = await drive(await scenario("source_unavailable"), [ED]);
    expect(run.lookupStatus).toBe(200);
    expect(run.scanStatuses).toEqual([502]);
  });

  it("answers a repeated lookup from the first step again, and the last step to every later request", async () => {
    const s = await scenario("partial");
    const body = { house_number: s.house_number, street: s.street, city: "boston", eds: s.eds };
    const first = (await (await lookupPost(post("/api/reader/lookup", body))).json()) as LookupStarted;
    const outcomes: (string | undefined)[] = [];
    for (let i = 0; i < 6; i++) {
      const r = (await (await scanPost(post("/api/reader/scan", { lookup_id: first.lookup_id, pages: first.next!.pages }))).json()) as ScanResponse;
      outcomes.push(r.result?.outcome);
    }
    // Four scripted steps, the last one (the result) answers every later request.
    expect(outcomes).toEqual([undefined, undefined, undefined, "partial", "partial", "partial"]);
  });

  it("leaves every other request to the real reader: an unscripted house, a real Lookup_Id, and the `found` scenario", async () => {
    expect(await scriptedReaderResponse("lookup", post("/api/reader/lookup", { house_number: "74", street: "E 7th St", city: "manhattan", eds: [ED] }))).toBeNull();
    expect(await scriptedReaderResponse("scan", post("/api/reader/scan", { lookup_id: "pronZkoSmrLqz-FYKJj5ug", pages: ["x.jpg"] }))).toBeNull();
    expect(await scriptedReaderResponse("scan", new Request("http://localhost/api/reader/scan", { method: "POST", body: "{not json" }))).toBeNull();
    const run = await drive(await scenario("found"), [ED]);
    expect(run.result!.outcome).toBe("found");
    expect(run.started!.lookup_id).not.toMatch(/^scripted-/);
  });
});

describe("canned resolve scenarios", () => {
  it.each([
    ["not_placed", "not_placed"],
    ["not_covered", "not_covered"],
    ["geocoder_unavailable", "geocoder_unavailable"],
  ])("%s answers /api/resolve with the canned body (status %s)", async (id, status) => {
    const s = await scenario(id);
    const { body } = await resolve(s);
    expect(body.status).toBe(status);
    expect(body).toEqual(expect.objectContaining({ candidates: s.resolve!.candidates, message: s.resolve!.message }));
    expect(body.candidates).toEqual([]);
  });

  it("answers geocoder_unavailable with HTTP 503 like the real handler", async () => {
    expect((await resolve(await scenario("geocoder_unavailable"))).status).toBe(503);
  });
});

describe("zero-choice scenarios (task 12.18)", () => {
  it.each(["not_found_kenwood", "multi_place_washington", "erased_w63", "not_found_nearby"])(
    "%s answers with its canned resolve body and ends in not_found with a valid Search_Report",
    async (id) => {
      const s = await scenario(id);
      const { body } = await resolve(s);
      expect(body.status).toBe(s.resolve!.status);
      const eds = body.candidates.map((c) => c.ed);
      expect([...eds].sort()).toEqual([...s.eds].sort());
      const places = body.places ? eds.map((ed) => body.places!.find((p) => p.eds.includes(ed))?.id ?? null) : undefined;
      const run = await drive(s, eds, undefined, places);
      expect(run.result!.outcome).toBe("not_found");
      const report = parseSearchReport(JSON.parse(JSON.stringify(run.result!.search_report)));
      expect(report).not.toBeNull();
      // Every candidate ED's pages are counted from the Page_Index, never from this file.
      const index = await loadPageIndex();
      const city = body.city!;
      expect(report!.total_pages).toBe(eds.reduce((n, ed) => n + index.pages(city, ed).length, 0));
      expect(report!.pages_read).toBe(report!.total_pages);
      if (id === "not_found_kenwood") expect(report!.reasons.map((r) => r.code)).toEqual(["street_not_on_pages"]);
      if (id === "multi_place_washington") expect(report!.message).toContain("neighbourhoods");
    },
  );

  it("not_found_nearby shows the households at 74 and 76 E 7th St, every person with ED, sheet and line", async () => {
    const s = await scenario("not_found_nearby");
    const run = await drive(s, s.eds);
    const report = run.result!.search_report!;
    expect(report.nearby.map((n) => n.house_number_as_written).sort()).toEqual(["74", "76"]);
    const persons = report.nearby.flatMap((n) => n.persons);
    expect(persons.length).toBeGreaterThan(0);
    for (const p of persons) {
      expect(p.evidence.ed).toBe(ED);
      expect(p.evidence.file).toMatch(/\.jpg$/);
      expect(p.evidence.line).toBeGreaterThan(0);
    }
    for (const n of report.nearby) expect(n.line_evidence.length).toBeGreaterThan(0);
  });
});

describe("rate_limited", () => {
  it("resolves for real to an ED with no fixture scans, and the real limiter answers 429 with no network", async () => {
    const s = await scenario("rate_limited");
    const { body } = await resolve(s);
    const eds = body.candidates.map((c) => c.ed);
    expect(eds).toEqual(["31-52"]);
    const all = (await loadScenarios()).scenarios.flatMap((x) => x.eds);
    expect(all).not.toContain("31-52");
    const run = await drive(s, eds);
    expect(run.lookupStatus).toBe(429);
    const res = await lookupPost(post("/api/reader/lookup", { house_number: s.house_number, street: s.street, city: "manhattan", eds }));
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
  });
});

describe("real resolver and real reader scenarios", () => {
  it.each([
    ["address_not_on_map", [2, 4]],
  ] as const)("%s resolves from the committed geocode cache and ends in not_found", async (id, [min, max]) => {
    const s = await scenario(id);
    const { body } = await resolve(s);
    const eds = body.candidates.map((c) => c.ed);
    expect(eds.length).toBeGreaterThanOrEqual(min);
    expect(eds.length).toBeLessThanOrEqual(max);
    expect([...eds].sort()).toEqual([...s.eds].sort()); // every candidate ED is seeded
    if (id === "address_not_on_map") expect(body.address_exists_today).toBe(false);
    const run = await drive(s, eds);
    expect(run.result!.outcome).toBe("not_found");
    expect(run.result!.unchecked_pages).toEqual([]);
  });

});
