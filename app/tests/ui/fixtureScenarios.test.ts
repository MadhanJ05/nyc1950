// The Fixture_Scenarios of Fixture_Mode (experience task 7.1; Requirement 24.6), through the real route handlers.
//
// - the committed list covers every scenario Requirement 24.6 names;
// - the five scripted scenarios (`found_unconfirmed`, `incomplete`, `budget_exhausted`, `reader_unavailable`,
//   `source_unavailable`) make the reader routes answer from their `script`; a request that is not theirs still reaches
//   the real reader;
// - the four canned resolve scenarios (`not_placed`, `not_covered`, `needs_disambiguation`, `geocoder_unavailable`) answer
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
import type { LookupResult, LookupStarted, ReadResponse, ScanResponse } from "../../src/lib/reader/types";
import type { ResolveResponse } from "../../src/lib/resolver/types";

/**
 * Requirement 24.6, one entry per scenario it names: the id of the committed scenario and what makes it the one. Update
 * this list together with the requirement.
 */
const REQ_24_6: { name: string; id: string; check: (s: Scenario) => boolean }[] = [
  { name: "found", id: "found", check: (s) => s.world === "main" },
  { name: "found_unconfirmed", id: "found_unconfirmed", check: (s) => s.script !== undefined },
  { name: "incomplete", id: "incomplete", check: (s) => s.script !== undefined },
  { name: "not_found with 2 to 4 Candidates", id: "not_found_candidates", check: (s) => s.eds.length >= 2 && s.eds.length <= 4 },
  { name: "not_found with 1 Candidate", id: "not_found_one_candidate", check: (s) => s.eds.length === 1 },
  { name: "not_placed", id: "not_placed", check: (s) => s.resolve?.status === "not_placed" },
  { name: "not_covered", id: "not_covered", check: (s) => s.resolve?.status === "not_covered" },
  { name: "needs_disambiguation", id: "needs_disambiguation", check: (s) => s.resolve?.status === "needs_disambiguation" },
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
async function drive(s: Scenario, eds: string[]): Promise<Run> {
  const run: Run = { lookupStatus: 0, scanStatuses: [], started: null, scans: [], read: null, result: null };
  const lr = await lookupPost(post("/api/reader/lookup", { house_number: s.house_number, street: s.street, city: "manhattan", eds }));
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
      ["budget_exhausted", "found_unconfirmed", "incomplete", "reader_unavailable", "source_unavailable"],
    );
    const canned = file.scenarios.filter((s) => s.resolve !== undefined && s.script === undefined).map((s) => s.id).sort();
    expect(canned).toEqual(["geocoder_unavailable", "needs_disambiguation", "not_covered", "not_placed"]);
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
    expect(run.read!.remaining).toEqual([]);
  });

  it("incomplete ends in incomplete with the unchecked pages and no match", async () => {
    const run = await drive(await scenario("incomplete"), [ED]);
    expect(run.result!.outcome).toBe("incomplete");
    expect(run.result!.matches).toEqual([]);
    expect(run.result!.unchecked_pages).toHaveLength(2);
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
    const s = await scenario("incomplete");
    const body = { house_number: s.house_number, street: s.street, city: "manhattan", eds: [ED] };
    const first = (await (await lookupPost(post("/api/reader/lookup", body))).json()) as LookupStarted;
    for (let i = 0; i < 3; i++) {
      const r = (await (await scanPost(post("/api/reader/scan", { lookup_id: first.lookup_id, pages: first.next!.pages }))).json()) as ScanResponse;
      expect(r.result?.outcome).toBe("incomplete");
    }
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
    ["needs_disambiguation", "needs_disambiguation"],
    ["geocoder_unavailable", "geocoder_unavailable"],
  ])("%s answers /api/resolve with the canned body (status %s)", async (id, status) => {
    const s = await scenario(id);
    const { body } = await resolve(s);
    expect(body.status).toBe(status);
    expect(body).toEqual(expect.objectContaining({ candidates: s.resolve!.candidates, message: s.resolve!.message }));
    if (status === "needs_disambiguation") {
      expect(body.candidates.length).toBeGreaterThanOrEqual(2);
      expect(body.matches?.length).toBeGreaterThanOrEqual(2);
    } else {
      expect(body.candidates).toEqual([]);
    }
  });

  it("answers geocoder_unavailable with HTTP 503 like the real handler", async () => {
    expect((await resolve(await scenario("geocoder_unavailable"))).status).toBe(503);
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
    ["not_found_candidates", [2, 4]],
    ["not_found_one_candidate", [1, 1]],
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
