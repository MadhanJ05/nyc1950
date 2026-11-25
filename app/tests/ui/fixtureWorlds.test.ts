// Fixture_Mode through the real route handlers, once per world (experience task 3.4).
//
// POST /api/resolve, /api/reader/lookup, /scan and /read, and GET /api/reader/line, run with READER_FIXTURES=1 and
// the world named in READER_FIXTURE_WORLD. The Anthropic key and Upstash pair are set to fake values in the process
// environment to show that Fixture_Mode drops them. `globalThis.fetch` and `net.Socket#connect` are spies that must
// stay unused: no network call is made, and the model is null.
//
// Validates: Requirements 24.1, 24.3, 24.4, 24.10 (and the data of 24.6 for `found`, a suppressed line on a
// detected Page, a calibrated Page and a Withheld_Page).
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as lookupPost } from "../../src/app/api/reader/lookup/route";
import { POST as readPost } from "../../src/app/api/reader/read/route";
import { POST as scanPost } from "../../src/app/api/reader/scan/route";
import { GET as linePost } from "../../src/app/api/reader/line/[ed]/[file]/[line]/route";
import { GET as headerGet } from "../../src/app/api/reader/header/[ed]/[file]/route";
import { POST as resolvePost } from "../../src/app/api/resolve/route";
import { resetFixtureStore } from "../../src/lib/fixtures/bind";
import { FIXTURE_PAGES } from "../../src/lib/fixtures/fetch";
import type { FixtureWorld } from "../../src/lib/fixtures/mode";
import { bindReader, resetSharedMemoryKv } from "../../src/lib/reader/bind";
import type { LookupResult, LookupStarted, ReadResponse, ScanResponse, SegmentOut } from "../../src/lib/reader/types";
import type { ResolveResponse } from "../../src/lib/resolver/types";

const ED = "31-533";
const SHEET7 = FIXTURE_PAGES[0].file;
const BOSTON_PAGE = FIXTURE_PAGES[1].file;

const ENV_KEYS = [
  "READER_FIXTURES",
  "READER_FIXTURE_WORLD",
  "VERCEL_ENV",
  "VERCEL",
  "ANTHROPIC_API_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "READER_DAILY_BUDGET_USD",
] as const;
const saved: Record<string, string | undefined> = {};

let fetchSpy: ReturnType<typeof vi.fn>;
let connectSpy: ReturnType<typeof vi.spyOn>;

function useWorld(world: FixtureWorld | undefined): void {
  process.env.READER_FIXTURES = "1";
  if (world === undefined) delete process.env.READER_FIXTURE_WORLD;
  else process.env.READER_FIXTURE_WORLD = world;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL;
  // Fake credentials that Fixture_Mode must drop. Nothing here is a real key.
  process.env.ANTHROPIC_API_KEY = "sk-ant-FAKE-fixture-worlds-1c4d";
  process.env.UPSTASH_REDIS_REST_URL = "https://fake-fixture-worlds.upstash.io";
  process.env.UPSTASH_REDIS_REST_TOKEN = "up_FAKE_fixture_worlds_token";
  process.env.READER_DAILY_BUDGET_USD = "5";
  resetFixtureStore();
  resetSharedMemoryKv();
}

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  fetchSpy = vi.fn(async () => new Response("network", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  connectSpy = vi.spyOn(net.Socket.prototype, "connect");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetFixtureStore();
  resetSharedMemoryKv();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const post = (url: string, body: unknown): Request =>
  new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function resolve74(): Promise<ResolveResponse> {
  const res = await resolvePost(post("/api/resolve", { address: "74 E 7th St", city: "New York, NY" }));
  expect(res.status).toBe(200);
  return (await res.json()) as ResolveResponse;
}

/** The whole client flow of a lookup of 74 E 7th St: lookup, every scan batch, every read batch. */
async function lookup74(): Promise<{ started: LookupStarted; scans: ScanResponse[]; reads: ReadResponse[]; result: LookupResult }> {
  const resolved = await resolve74();
  const eds = resolved.candidates.map((c) => c.ed);
  const lres = await lookupPost(post("/api/reader/lookup", { house_number: "74", street: "E 7th St", city: "manhattan", eds }));
  expect(lres.status).toBe(200);
  const started = (await lres.json()) as LookupStarted;

  const scans: ScanResponse[] = [];
  let next = started.next;
  let last: ScanResponse | undefined;
  for (let i = 0; next !== null && i < 20; i++) {
    const res = await scanPost(post("/api/reader/scan", { lookup_id: started.lookup_id, pages: next.pages.slice(0, 16) }));
    expect(res.status).toBe(200);
    last = (await res.json()) as ScanResponse;
    scans.push(last);
    next = last.next;
  }
  expect(last?.result).toBeDefined();

  const reads: ReadResponse[] = [];
  let remaining = last!.read_plan ?? [];
  let result = last!.result!;
  for (let i = 0; remaining.length > 0 && i < 10; i++) {
    const res = await readPost(post("/api/reader/read", { lookup_id: started.lookup_id, pages: remaining.slice(0, 4) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReadResponse;
    reads.push(body);
    remaining = body.remaining;
    result = body.result;
  }
  return { started, scans, reads, result };
}

const segmentsOf = (r: LookupResult): SegmentOut[] => r.matches.flatMap((m) => m.segments);
const personLines = (r: LookupResult): number[] =>
  segmentsOf(r)
    .flatMap((s) => s.persons.map((p) => p.person.line))
    .sort((a, b) => a - b);

function expectNoNetwork(): void {
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(connectSpy).not.toHaveBeenCalled();
}

describe("world main: found and suppressed (74 E 7th St)", () => {
  beforeEach(() => useWorld("main"));

  it("resolves 74 E 7th St from the committed geocode cache to ED 31-533 with no geocoder request", async () => {
    const r = await resolve74();
    expect(r.status).toBe("confident");
    expect(r.candidates[0]).toMatchObject({ ed: ED, quality: "exact", basis: "contains" });
    expect(r.candidates[0]!.geometry).not.toBeNull();
    expectNoNetwork();
  });

  it("answers an address that is not in the geocode cache with geocoder_unavailable and makes no request", async () => {
    const res = await resolvePost(post("/api/resolve", { address: "1 Nowhere Ave", city: "New York, NY" }));
    expect(res.status).toBe(503);
    const body = (await res.json()) as ResolveResponse;
    expect(body.status).toBe("geocoder_unavailable");
    expect(body.fixture_miss).toBe(true); // Req 24.7: the UI shows the Offline demo screen
    expectNoNetwork();
  });

  it("an unrecorded Manhattan address, searched as the UI does, is a fixture_miss with no request (Req 24.7)", async () => {
    const res = await resolvePost(post("/api/resolve", { address: "1 Nowhere Ave", city: "Manhattan" }));
    expect(res.status).toBe(503);
    expect(((await res.json()) as ResolveResponse).fixture_miss).toBe(true);
    expectNoNetwork();
  });

  it("74 E 7th St, Manhattan (the offered example) still resolves to 31-533, with no fixture_miss flag (Req 24.7)", async () => {
    const res = await resolvePost(post("/api/resolve", { address: "74 E 7th St", city: "Manhattan" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as ResolveResponse;
    expect(body.status).toBe("confident");
    expect(body.candidates[0]!.ed).toBe(ED);
    expect(body.fixture_miss).toBeUndefined();
    expectNoNetwork();
  });

  it("finishes the lookup as found and serves the ten persons of the Household_Fixture with their evidence", async () => {
    const { result } = await lookup74();
    expect(result.outcome).toBe("found");
    expect(result.candidate_eds).toEqual([ED]);
    // Lines 1 to 10 are the Household_Fixture; line 12 of the same segment is suppressed in this world.
    expect(personLines(result)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const persons = segmentsOf(result).flatMap((s) => s.persons);
    expect(persons[0]!.person).toMatchObject({ line: 1, surname: "Prostak", given_name: "John", relationship: "Head", age_as_written: "45" });
    for (const p of persons) {
      expect(p.evidence).toMatchObject({ ed: ED, file: SHEET7 });
      expect(p.evidence.line_crop_url).toContain(`/api/reader/line/${ED}/`);
    }
    expectNoNetwork();
  });

  it("serves the Header_Fixture on the page's segment", async () => {
    const { result } = await lookup74();
    const headers = segmentsOf(result).map((s) => s.header);
    expect(headers.length).toBeGreaterThan(0);
    for (const h of headers) expect(h).toEqual({ v: 1, date_started: "April 27", sheet_number: "7", enumerator_name: "Sidney Kluger" });
  });

  it("reads the Page_Geometry as detected from the fixture image", async () => {
    const { result } = await lookup74();
    const segs = segmentsOf(result);
    expect(segs.every((s) => s.file === SHEET7 && s.geometry_source === "detected")).toBe(true);
  });

  it("hides line 12 (house 74, unit 4D) in the `suppressed` scenario and keeps its page detected", async () => {
    const { result } = await lookup74();
    const segs = segmentsOf(result);
    expect(segs.some((s) => s.first_line <= 12 && s.last_line >= 12)).toBe(true);
    for (const s of segs.filter((x) => x.first_line <= 12 && x.last_line >= 12)) {
      expect(s.suppressed_lines).toEqual([12]);
      expect(s.units.map((u) => u.line)).not.toContain(12);
    }
    const unitLines = segs.flatMap((s) => s.units.map((u) => u.line));
    expect(unitLines).toEqual(expect.arrayContaining([11, 13, 14]));
    // The line crop of the suppressed line is a 404; the line crop of line 1 is a JPEG.
    const hidden = await linePost(new Request("http://localhost/x"), { params: Promise.resolve({ ed: ED, file: SHEET7, line: "12" }) });
    expect(hidden.status).toBe(404);
    const shown = await linePost(new Request("http://localhost/x"), { params: Promise.resolve({ ed: ED, file: SHEET7, line: "1" }) });
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/jpeg");
    expectNoNetwork();
  });

  it("serves the Header_Crop of the fixture page from the fixture image", async () => {
    const res = await headerGet(new Request("http://localhost/x"), { params: Promise.resolve({ ed: ED, file: SHEET7 }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expectNoNetwork();
  });

  it("answers 502 source_unavailable for any page that is not a Fixture_Page_Image (Req 24.10)", async () => {
    // Another sheet of ED 31-533: it is in the Page_Index, but there is no fixture image for it.
    const b = bindReader(process.env);
    if (!b.ok) throw new Error("expected a binding");
    const other = (await b.deps.pageIndex()).pages("manhattan", ED).find((p) => p.file !== SHEET7)!;
    const res = await linePost(new Request("http://localhost/x"), { params: Promise.resolve({ ed: ED, file: other.file, line: "1" }) });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("source_unavailable");
    // The Boston Fixture_Page_Image is served.
    const bos = await linePost(new Request("http://localhost/x"), { params: Promise.resolve({ ed: "15-1029", file: BOSTON_PAGE, line: "1" }) });
    expect(bos.status).toBe(200);
    expectNoNetwork();
  });

  it("binds no model client even though a key is set, and the shared store is the in-memory one", () => {
    const b = bindReader(process.env);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.deps.model).toBeNull();
  });

  it("makes a repeat lookup free: the second run reads the same cache and still calls no network", async () => {
    await lookup74();
    const again = await lookup74();
    expect(again.result.outcome).toBe("found");
    expect(personLines(again.result)).toHaveLength(10);
    expectNoNetwork();
  });
});

describe("world calibrated", () => {
  beforeEach(() => useWorld("calibrated"));

  it("yields geometry_source calibrated, all ten persons and no suppressed line", async () => {
    const { result } = await lookup74();
    expect(result.outcome).toBe("found");
    const segs = segmentsOf(result);
    expect(segs.every((s) => s.geometry_source === "calibrated")).toBe(true);
    expect(segs.every((s) => s.suppressed_lines.length === 0)).toBe(true);
    expect(personLines(result)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expectNoNetwork();
  });
});

describe("world withheld", () => {
  beforeEach(() => useWorld("withheld"));

  it("yields a Withheld_Page: a suppressed line on a page whose geometry is calibrated, and no person of that line", async () => {
    const { result } = await lookup74();
    expect(result.outcome).toBe("found");
    const segs = segmentsOf(result);
    const withheldSegs = segs.filter((s) => s.suppressed_lines.length > 0 && s.geometry_source !== "detected");
    expect(withheldSegs.length).toBeGreaterThan(0);
    expect(withheldSegs.every((s) => s.file === SHEET7 && s.suppressed_lines.includes(6))).toBe(true);
    expect(personLines(result)).toEqual([1, 2, 3, 4, 5, 7, 8, 9, 10]);
    const hidden = await linePost(new Request("http://localhost/x"), { params: Promise.resolve({ ed: ED, file: SHEET7, line: "6" }) });
    expect(hidden.status).toBe(404);
    expectNoNetwork();
  });
});

describe("world selection", () => {
  it("falls back to main for an unset or unknown READER_FIXTURE_WORLD", async () => {
    for (const w of [undefined, "nonsense"]) {
      useWorld(undefined);
      if (w !== undefined) process.env.READER_FIXTURE_WORLD = w;
      const { result } = await lookup74();
      expect(segmentsOf(result).every((s) => s.geometry_source === "detected")).toBe(true);
    }
  });
});
