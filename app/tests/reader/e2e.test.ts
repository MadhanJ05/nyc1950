// End-to-end lookup test (page-reader task 5.14).
//
// **Property 13: Everything parsed is cached, and a repeat lookup is free**
// **Validates: Requirements 1.4, 1.5, 4.4, 6.3, 6.6, 7.2, 7.11, 8.1, 8.3, 9.2, 10.2, 10.3**
// Task 5.15 extends the flow with the page header (Requirement 18): both matched Pages carry a `header` and a
// working `header_crop_url`, and a repeat of the lookup makes 0 header calls.
//
// Starts from a Resolve_Response fixture with 2 candidate EDs and runs the whole client flow:
//   splitAddress -> handleLookup -> loop of handleScan -> loop of handleRead -> handleLineCrop (one per person)
// with MemoryKv, a mock model, a mock S3 fetcher and a fake clock. Nothing here touches the network or the
// Claude API; the money guard (tests/setup/noAnthropic.ts) stays active.
//
// Fixture world (all synthetic):
//   ED 31-1450 has 18 sheets. Sheet 3 holds the original line of 145 W 61 St (lines 5-7). Sheet 18 is a
//   callback sheet that holds the same address again (line 2). Sheets 1-2 and 4-17 hold other addresses.
//   ED 31-1452 has 3 sheets. Sheet 1 also holds 145 W 61 St, so scanning that ED would be visible as a
//   third Line_Match: it must never be scanned once 31-1450 has matched.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { validEvidence } from "../../src/lib/reader/evidence";
import { GEOMETRY_VERSION } from "../../src/lib/reader/lineGeometry";
import {
  handleHeaderCrop,
  handleLineCrop,
  handleLookup,
  handleRead,
  handleScan,
  type ReaderDeps,
} from "../../src/lib/reader/handlers";
import { BOX_HEADER, BOX_STRIP, BOX_TOP, S3_PREFIX, cropBox } from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { HEADER_PROMPT, READ_MODEL, SCAN_MODEL } from "../../src/lib/reader/prompts";
import type { ResolveResponse } from "../../src/lib/resolver/types";
import type {
  LookupResult,
  LookupStarted,
  PersonRecord,
  ReadResponse,
  ScanEntry,
  ScanResponse,
} from "../../src/lib/reader/types";
import {
  FakeClock,
  PAGE_H,
  createMockFetch,
  createMockModel,
  createRecordingGuard,
  entry,
  headerText,
  readText,
  scanText,
  smallPageJpeg,
  type ModelStep,
} from "./helpers/mocks";

// ---------- the Resolve_Response fixture and splitAddress ----------

const ED1 = "31-1450";
const ED2 = "31-1452";
const TYPED_ADDRESS = "145 West 61st Street";
const SHEETS: Record<string, number> = { [ED1]: 18, [ED2]: 3 };
const NOT_FOUND_PHRASE = "read all";

const candidate = (ed: string) => ({
  ed,
  quality: "exact" as const,
  reason: null,
  basis: "contains" as const,
  confidence: "high" as const,
  distance_m: 0,
  sides: [],
  geometry: null,
  notes: [] as "range_conflict"[],
});

/** What POST /api/resolve returns for the typed address: 2 candidate EDs, in resolver order. */
const RESOLVE_RESPONSE = {
  status: "candidates",
  city: "manhattan",
  candidates: [candidate(ED1), candidate(ED2)],
  candidate_total: 2,
  side_point: null,
  tie_break: "none",
  address_exists_today: true,
  map_position: null,
  message: "Two districts could hold this address.",
} satisfies ResolveResponse;

/**
 * A small local stand-in for the shared `splitAddress` helper of the design: the leading number token (1-6
 * digits, optionally followed by one letter or `1/2`) is the house number, the rest is the street.
 */
function splitAddress(address: string): { house_number: string; street: string } | null {
  const m = /^\s*(\d{1,6}(?:[A-Za-z](?=\s)|\s?1\/2)?)\s+(\S.*?)\s*$/.exec(address);
  return m === null ? null : { house_number: m[1], street: m[2] };
}

// ---------- the synthetic world ----------

const fileOf = (ed: string, n: number): string => `${ed}-${String(n).padStart(4, "0")}.jpg`;
const folderOf = (ed: string): string => `1950census/${ed}`;

function makeIndex(): PageIndex {
  const manhattan: Record<string, unknown> = {};
  for (const [ed, sheets] of Object.entries(SHEETS)) {
    // File 0 is the cover sheet; sheets are image index 1..n.
    const files = Array.from({ length: sheets + 1 }, (_, i) => fileOf(ed, i));
    manhattan[ed] = [{ folder: folderOf(ed), prefix: "", files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
}

/** Page width by sheet, so a mock model can tell which sheet a crop came from (heights are all PAGE_H). */
const widthOf = (ed: string, n: number): number => (ed === ED1 ? 300 + 25 * n : 800 + 25 * n);

const CALLBACK_SHEET = 18;
const ORIGINAL_SHEET = 3;

/** The Header_Model answer for one sheet: what the enumerator wrote at the top right. */
const headerOf = (ed: string, n: number) => ({
  date_started: `April ${n}`,
  sheet_number: String(n),
  enumerator_name: ed === ED1 ? "Evelyn Quinn" : "Ameila Ross",
});

/** The Scan_Model answer for one sheet. */
function scanEntriesOf(ed: string, n: number): ScanEntry[] {
  if (ed === ED1 && n === ORIGINAL_SHEET) return [entry(5, "145"), entry(8, "147")];
  if (ed === ED1 && n === CALLBACK_SHEET) return [entry(1, "300"), entry(2, "145"), entry(3, "147")];
  if (ed === ED2 && n === 1) return [entry(1, "145"), entry(4, "147")];
  return [entry(1, ed === ED1 ? "200" : "500")];
}

/** The Read_Model answer for one sheet. Lines outside the matched lines are there on purpose. */
function personsOf(ed: string, n: number): Partial<PersonRecord>[] {
  if (ed === ED1 && n === ORIGINAL_SHEET) {
    return [
      { line: 5, surname: "Quigley", given_name: "Richard", relationship: "Head" },
      { line: 6, surname: "", surname_from_ditto: true, given_name: "Mary", relationship: "Wife", sex: "F", age_as_written: "39" },
      { line: 9, surname: "Bianchi", given_name: "Luigi" }, // another house: never returned
    ];
  }
  if (ed === ED1 && n === CALLBACK_SHEET) {
    return [
      { line: 2, surname: "Dolan", given_name: "Agnes", relationship: "Head", sex: "F", age_as_written: "62", legibility: "unclear" },
      { line: 4, surname: "Okafor", given_name: "Samuel" }, // another house: never returned
    ];
  }
  return [];
}

// ---------- the rig ----------

interface Rig {
  clock: FakeClock;
  kv: MemoryKv;
  index: PageIndex;
  deps: ReaderDeps;
  fetcher: ReturnType<typeof createMockFetch>;
  model: ReturnType<typeof createMockModel>;
  guard: ReturnType<typeof createRecordingGuard>;
  /** Sheets the mock model was asked about, as `scan:<ed>:<n>`, `read:<ed>:<n>` or `header:<ed>:<n>`. */
  asked: string[];
  /** Crops whose size matched no known sheet. Must stay empty. */
  unknown: string[];
}

async function makeRig(): Promise<Rig> {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const index = makeIndex();

  // Per-sheet page images and the size tables that identify a sheet from the crop the model receives.
  const images = new Map<string, Uint8Array>();
  const scanBySize = new Map<string, { ed: string; n: number }>();
  const readBySize = new Map<string, { ed: string; n: number }>();
  const headerBySize = new Map<string, { ed: string; n: number }>();
  for (const [ed, sheets] of Object.entries(SHEETS)) {
    for (let n = 1; n <= sheets; n++) {
      const w = widthOf(ed, n);
      images.set(fileOf(ed, n), await smallPageJpeg(w, PAGE_H));
      const strip = cropBox(w, PAGE_H, BOX_STRIP);
      const top = cropBox(w, PAGE_H, BOX_TOP);
      scanBySize.set(`${strip.width}x${strip.height}`, { ed, n });
      readBySize.set(`${top.width}x${top.height}`, { ed, n });
      const head = cropBox(w, PAGE_H, BOX_HEADER);
      headerBySize.set(`${head.width}x${head.height}`, { ed, n });
    }
  }
  const total = Object.values(SHEETS).reduce((a, b) => a + b, 0);
  expect(scanBySize.size).toBe(total); // the fixture itself must identify every sheet
  expect(readBySize.size).toBe(total);
  expect(headerBySize.size).toBe(total);

  const asked: string[] = [];
  const unknown: string[] = [];
  const fetcher = createMockFetch(clock, new Uint8Array(), (_i, url) => {
    const file = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return { latencyMs: 40, body: images.get(file) ?? new Uint8Array([1, 2, 3]) };
  });
  const model = createMockModel(clock, (_i, req, img): ModelStep => {
    if (req.prompt === HEADER_PROMPT) {
      const head = headerBySize.get(`${img.width}x${img.height}`);
      if (head === undefined) {
        unknown.push(`header ${img.width}x${img.height}`);
        return { error: "api" };
      }
      asked.push(`header:${head.ed}:${head.n}`);
      return { latencyMs: 200, text: headerText(headerOf(head.ed, head.n)), usage: { input: 1600, output: 80 } };
    }
    const isScan = req.model === SCAN_MODEL;
    const sheet = (isScan ? scanBySize : readBySize).get(`${img.width}x${img.height}`);
    if (sheet === undefined) {
      unknown.push(`${req.model} ${img.width}x${img.height}`);
      return { error: "api" };
    }
    asked.push(`${isScan ? "scan" : "read"}:${sheet.ed}:${sheet.n}`);
    return isScan
      ? { latencyMs: 300, text: scanText(scanEntriesOf(sheet.ed, sheet.n)), usage: { input: 2700, output: 900 } }
      : { latencyMs: 900, text: readText(personsOf(sheet.ed, sheet.n)), usage: { input: 5550, output: 2000 } };
  });
  const guard = createRecordingGuard();
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => new Set<string>(),
    cache: createReaderCache(kv, { event: () => undefined }),
    store: kv,
    model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
  };
  return { clock, kv, index, deps, fetcher, model, guard, asked, unknown };
}

// ---------- the client ----------

const post = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const get = (): Request => new Request("https://example.test/api/reader/line/x");

interface ClientRun {
  started: LookupStarted;
  scans: ScanResponse[];
  reads: ReadResponse[];
  result: LookupResult;
  /** The requests the client sent, in order: `lookup`, `scan(<n pages>)`, `read(<n pages>)`. */
  trace: string[];
}

/**
 * The client of the design: split the typed address, take the ED list of the Resolve_Response in order, start
 * the Lookup, send scan batches until the scan is finished, then read the Pages of the read plan, 4 at a time.
 */
async function runClient(r: Rig, address: string, resolve: ResolveResponse = RESOLVE_RESPONSE): Promise<ClientRun> {
  const split = splitAddress(address);
  if (split === null || resolve.city === null) throw new Error("fixture: address cannot be split");
  const trace: string[] = [];

  const startRes = await handleLookup(
    post({ ...split, city: resolve.city, eds: resolve.candidates.map((c) => c.ed) }),
    r.deps,
  );
  expect(startRes.status).toBe(200);
  trace.push("lookup");
  const started = (await startRes.json()) as LookupStarted;

  const scans: ScanResponse[] = [];
  let next = started.next;
  for (let guard = 0; next !== null; guard++) {
    expect(guard).toBeLessThan(10);
    const res = await handleScan(post({ lookup_id: started.lookup_id, pages: next.pages }), r.deps);
    expect(res.status).toBe(200);
    trace.push(`scan(${next.pages.length})`);
    const body = (await res.json()) as ScanResponse;
    scans.push(body);
    next = body.next;
  }
  const last = scans[scans.length - 1];
  expect(last.progress.finished).toBe(true);
  expect(last.result).toBeDefined();

  const reads: ReadResponse[] = [];
  let result = last.result as LookupResult;
  let remaining = last.read_plan ?? [];
  for (let guard = 0; remaining.length > 0; guard++) {
    expect(guard).toBeLessThan(10);
    const batch = remaining.slice(0, 4);
    const res = await handleRead(post({ lookup_id: started.lookup_id, pages: batch }), r.deps);
    expect(res.status).toBe(200);
    trace.push(`read(${batch.length})`);
    const body = (await res.json()) as ReadResponse;
    reads.push(body);
    result = body.result;
    remaining = body.remaining;
  }
  return { started, scans, reads, result, trace };
}

/** Requests a Header_Crop the way the browser would: from the `header_crop_url` of a segment. */
async function fetchHeaderUrl(r: Rig, url: string): Promise<Response> {
  const m = /^\/api\/reader\/header\/([^/]+)\/([^/]+)$/.exec(url);
  if (m === null) throw new Error(`not a header crop URL: ${url}`);
  return handleHeaderCrop(get(), r.deps, { ed: m[1], file: decodeURIComponent(m[2]) });
}

/** Requests a Line_Crop the way the browser would: from the `line_crop_url` of the Evidence. */
async function fetchCropUrl(r: Rig, url: string): Promise<Response> {
  const m = /^\/api\/reader\/line\/([^/]+)\/([^/]+)\/(\d+)\?g=([^&]+)$/.exec(url);
  if (m === null) throw new Error(`not a line crop URL: ${url}`);
  // The route file passes the `g` query parameter of the URL through to the handler.
  return handleLineCrop(get(), r.deps, { ed: m[1], file: decodeURIComponent(m[2]), line: m[3], g: decodeURIComponent(m[4]) });
}

// ---------- tests ----------

describe("splitAddress and the Resolve_Response fixture", () => {
  it("splits the leading number token from the street", () => {
    expect(splitAddress(TYPED_ADDRESS)).toEqual({ house_number: "145", street: "West 61st Street" });
    expect(splitAddress("12A Elm St")).toEqual({ house_number: "12A", street: "Elm St" });
    expect(splitAddress("12 1/2 Elm St")).toEqual({ house_number: "12 1/2", street: "Elm St" });
    expect(splitAddress("West 61st Street")).toBeNull();
  });

  it("starts from 2 candidate EDs in resolver order", () => {
    expect(RESOLVE_RESPONSE.candidates.map((c) => c.ed)).toEqual([ED1, ED2]);
  });
});

describe("end-to-end lookup: found on the first ED (Property 13)", () => {
  it("finds the original line and its callback-sheet line, and never scans the second ED", async () => {
    const r = await makeRig();
    const run = await runClient(r, TYPED_ADDRESS);

    // The order of the client's requests: ED 31-1450 has 18 sheets, so 2 scan batches (16 + 2).
    expect(run.trace).toEqual(["lookup", "scan(16)", "scan(2)", "read(2)"]);
    expect(run.started.eds.map((e) => [e.ed, e.page_count])).toEqual([
      [ED1, 18],
      [ED2, 3],
    ]);
    expect(run.scans[0].progress.finished).toBe(false);
    expect(run.scans[0].next).toEqual({ ed: ED1, pages: [fileOf(ED1, 17), fileOf(ED1, 18)] });
    expect(run.scans[0].result).toBeUndefined();
    expect(run.scans[1].progress.finished).toBe(true);
    expect(run.scans[1].next).toBeNull();
    expect(run.scans[1].read_plan).toEqual([fileOf(ED1, ORIGINAL_SHEET), fileOf(ED1, CALLBACK_SHEET)]);

    // Both lines are found: the original and the callback sheet.
    const result = run.result;
    expect(result.outcome).toBe("found");
    expect(result.candidate_eds).toEqual([ED1, ED2]);
    expect(result.report_link).toBeDefined();
    expect(result.matches.map((m) => [m.ed, m.match_strength, m.segments.map((s) => [s.file, s.first_line, s.last_line])])).toEqual([
      [ED1, "exact", [[fileOf(ED1, ORIGINAL_SHEET), 5, 7]]],
      [ED1, "exact", [[fileOf(ED1, CALLBACK_SHEET), 2, 2]]],
    ]);
    expect(result.matches.flatMap((m) => m.segments).map((s) => s.status)).toEqual(["read", "read"]);
    // The street fields: the first run wrote its street on line 5, and lines 6 and 7 (same house, no street written)
    // inherit it from line 5, so the run is `inherited`; the second run is one line that wrote it (requirement 21.7).
    expect(result.matches.map((m) => [m.written_streets, m.street_basis, m.street_snapped_to])).toEqual([
      [["W 61 St"], "inherited", ""],
      [["W 61 St"], "written", ""],
    ]);

    // Only the persons on the matched lines come back, in line order, with the ditto surname written out.
    const people = result.matches.flatMap((m) => m.segments.flatMap((s) => s.persons));
    expect(people.map((p) => [p.person.line, p.person.surname, p.person.given_name, p.person.legibility])).toEqual([
      [5, "Quigley", "Richard", "clear"],
      [6, "Quigley", "Mary", "clear"],
      [2, "Dolan", "Agnes", "unclear"],
    ]);
    expect(people[1].person.surname_from_ditto).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Bianchi|Okafor/);

    // The second ED is never scanned: no fetch, no model call, nothing cached, and its pages are refused.
    expect(r.fetcher.urls.some((u) => u.includes(ED2))).toBe(false);
    expect(r.asked.some((a) => a.includes(`:${ED2}:`))).toBe(false);
    for (let n = 1; n <= SHEETS[ED2]; n++) {
      expect(await r.deps.cache.getScan({ ed: ED2, file: fileOf(ED2, n) })).toBeNull();
    }
    expect(run.scans[1].progress.eds[1]).toMatchObject({ ed: ED2, scanned: 0, complete: false });
    const callsBefore = r.model.calls.length;
    const fetchesBefore = r.fetcher.calls;
    const refused = await handleScan(post({ lookup_id: run.started.lookup_id, pages: [fileOf(ED2, 1)] }), r.deps);
    expect(refused.status).toBe(400);
    expect(r.model.calls.length).toBe(callsBefore);
    expect(r.fetcher.calls).toBe(fetchesBefore);

    // The mock model was called exactly once per scanned sheet (18), once per read sheet (2) and once per
    // header of a matched sheet (2). The header model is the scan model, so the calls are told apart by prompt.
    expect(r.unknown).toEqual([]);
    const headerCalls = r.model.calls.filter((c) => c.prompt === HEADER_PROMPT);
    expect(r.model.calls.filter((c) => c.model === SCAN_MODEL && c.prompt !== HEADER_PROMPT)).toHaveLength(18);
    expect(r.model.calls.filter((c) => c.model === READ_MODEL)).toHaveLength(2);
    expect(headerCalls).toHaveLength(2);
    expect(r.asked.filter((a) => a.startsWith("header:")).sort()).toEqual(
      [`header:${ED1}:${ORIGINAL_SHEET}`, `header:${ED1}:${CALLBACK_SHEET}`].sort(),
    );
    // 18 sheets scanned, then the 2 matched sheets fetched once each for the read and the header together.
    expect(r.fetcher.calls).toBe(18 + 2);
    expect(r.asked.filter((a) => a.startsWith("read:")).sort()).toEqual(
      [`read:${ED1}:${ORIGINAL_SHEET}`, `read:${ED1}:${CALLBACK_SHEET}`].sort(),
    );
  });

  it("gives every person valid Evidence and a working Line_Crop URL", async () => {
    const r = await makeRig();
    const run = await runClient(r, TYPED_ADDRESS);
    const people = run.result.matches.flatMap((m) => m.segments.flatMap((s) => s.persons));
    expect(people).toHaveLength(3);

    for (const { person, evidence } of people) {
      expect(validEvidence(evidence)).toBe(true);
      expect(evidence.ed).toBe(ED1);
      expect(evidence.line).toBe(person.line);
      expect(evidence.image_url.startsWith(S3_PREFIX)).toBe(true);
      expect(evidence.image_url).toBe(`${S3_PREFIX}${folderOf(ED1)}/${encodeURIComponent(evidence.file)}`);
      expect(evidence.image_index).toBe(r.index.page(ED1, evidence.file)?.image_index);
      expect(evidence.line_crop_url).toBe(
        `/api/reader/line/${ED1}/${encodeURIComponent(evidence.file)}/${person.line}?g=${GEOMETRY_VERSION}`,
      );
      expect(["detected", "calibrated"]).toContain(evidence.geometry_source);

      const res = await fetchCropUrl(r, evidence.line_crop_url);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(res.headers.get("cache-control")).toMatch(/max-age=2592000/);
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      const meta = await sharp(bytes).metadata();
      expect(meta.width).toBe(1600);
      expect(meta.channels).toBe(1);
    }
    // The line route calls no model: the only model calls are the 18 scans, 2 reads and 2 headers.
    expect(r.model.calls).toHaveLength(22);
  });

  it("gives both matched Pages their header and a working header_crop_url, and the header route calls no model", async () => {
    const r = await makeRig();
    const run = await runClient(r, TYPED_ADDRESS);
    const segments = run.result.matches.flatMap((m) => m.segments);
    expect(segments.map((s) => [s.file, s.header])).toEqual([
      [fileOf(ED1, ORIGINAL_SHEET), { v: 1, ...headerOf(ED1, ORIGINAL_SHEET) }],
      [fileOf(ED1, CALLBACK_SHEET), { v: 1, ...headerOf(ED1, CALLBACK_SHEET) }],
    ]);
    const modelCalls = r.model.calls.length;
    for (const s of segments) {
      expect(s.header_crop_url).toBe(`/api/reader/header/${ED1}/${encodeURIComponent(s.file)}`);
      const res = await fetchHeaderUrl(r, s.header_crop_url);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(res.headers.get("cache-control")).toMatch(/max-age=2592000/);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const meta = await sharp(bytes).metadata();
      const want = cropBox(widthOf(ED1, r.index.page(ED1, s.file)!.image_index), PAGE_H, BOX_HEADER);
      expect([meta.width, meta.height, meta.channels]).toEqual([want.width, want.height, 1]);
    }
    expect(r.model.calls).toHaveLength(modelCalls);
  });

  it("caches everything parsed, so a repeat of the same Lookup_Request makes 0 model calls and 0 scan fetches and returns an equal result", async () => {
    const r = await makeRig();
    const first = await runClient(r, TYPED_ADDRESS);

    // Everything parsed is in the Reader_Cache: 18 scans of ED 31-1450, 2 readings, nothing of ED 31-1452.
    for (let n = 1; n <= SHEETS[ED1]; n++) {
      expect(await r.deps.cache.getScan({ ed: ED1, file: fileOf(ED1, n) })).not.toBeNull();
    }
    for (const n of [ORIGINAL_SHEET, CALLBACK_SHEET]) {
      expect(await r.deps.cache.getReading({ ed: ED1, file: fileOf(ED1, n) })).not.toBeNull();
    }
    expect(await r.deps.cache.getReading({ ed: ED1, file: fileOf(ED1, 1) })).toBeNull();

    for (const n of [ORIGINAL_SHEET, CALLBACK_SHEET]) {
      expect(await r.deps.cache.getHeader({ ed: ED1, file: fileOf(ED1, n) })).toEqual({ v: 1, ...headerOf(ED1, n) });
    }
    expect(await r.deps.cache.getHeader({ ed: ED1, file: fileOf(ED1, 1) })).toBeNull();

    const modelCalls = r.model.calls.length;
    const headerCallsBefore = r.model.calls.filter((c) => c.prompt === HEADER_PROMPT).length;
    const fetches = r.fetcher.calls;
    const admitted = r.guard.admitted.length;
    const settled = r.guard.settled.length;
    const pagesAdmitted = r.guard.pages.length;

    const second = await runClient(r, TYPED_ADDRESS);

    // The repeat is a new Lookup. `LookupStarted.next` is computed before the cache is read, so the client sends
    // the first 16 Pages of ED 31-1450; the response, recomputed from the cache, already says the scan is
    // finished (ED 31-1450 is complete with a match), so the second scan batch is never sent.
    expect(second.started.lookup_id).not.toBe(first.started.lookup_id);
    expect(second.trace).toEqual(["lookup", "scan(16)", "read(2)"]);
    expect(second.scans).toHaveLength(1);
    expect(second.scans[0].progress.finished).toBe(true);
    expect(r.model.calls).toHaveLength(modelCalls);
    expect(r.model.calls.filter((c) => c.prompt === HEADER_PROMPT)).toHaveLength(headerCallsBefore); // 0 new header calls
    expect(r.fetcher.calls).toBe(fetches);
    expect(r.guard.admitted).toHaveLength(admitted); // nothing is reserved, so $0 reaches the Spend_Ledger
    expect(r.guard.settled).toHaveLength(settled);
    expect(r.guard.pages).toHaveLength(pagesAdmitted);
    expect(second.result).toEqual(first.result);
    expect(second.scans[0].read_plan).toEqual(first.scans[1].read_plan);
    expect(second.scans[0].progress.eds).toEqual(first.scans[1].progress.eds);
  });
});

describe("end-to-end lookup: an address on no page", () => {
  const ABSENT = "999 West 61st Street";

  it("gives not_found after scanning every page of both EDs, and offers no family", async () => {
    const r = await makeRig();
    const run = await runClient(r, ABSENT);

    // Both EDs are scanned in full, in request order: 18 + 3 sheets, and nothing is read.
    // Since the zero-choice lookup the nearby numbers are read after the scan (Req 25.6): at most 4 Pages.
    expect(run.trace.slice(0, 4)).toEqual(["lookup", "scan(16)", "scan(2)", "scan(3)"]);
    expect(run.trace.slice(4).every((t) => t.startsWith("read("))).toBe(true);
    expect(run.scans[1].progress.finished).toBe(false);
    expect(run.scans[1].next).toEqual({ ed: ED2, pages: [1, 2, 3].map((n) => fileOf(ED2, n)) });
    const scanAsks = r.asked.filter((a) => a.startsWith("scan:"));
    expect(scanAsks).toHaveLength(21);
    expect(scanAsks.slice(0, 18).every((a) => a.includes(`:${ED1}:`))).toBe(true);
    expect(scanAsks.slice(18).every((a) => a.includes(`:${ED2}:`))).toBe(true);
    expect(r.model.calls.filter((c) => c.model === READ_MODEL).length).toBeLessThanOrEqual(4);

    const last = run.scans[run.scans.length - 1];
    expect(last.progress.finished).toBe(true);
    expect((last.read_plan ?? []).length).toBeLessThanOrEqual(4);
    expect(run.result.outcome).toBe("not_found");
    expect(run.result.message).toContain(NOT_FOUND_PHRASE);
    expect(run.result.candidate_eds).toEqual([ED1, ED2]);
    expect(run.result.matches).toEqual([]);
    expect(run.result.unchecked_pages).toEqual([]);
    expect(run.result.report_link).toBeUndefined();
    expect(JSON.stringify(last)).not.toMatch(/Quigley|Dolan|Bianchi|Okafor|persons":\[\{/);

    // A read request for a Page outside the nearby plan is refused and calls no model.
    const before = r.model.calls.filter((c) => c.model === READ_MODEL).length;
    const read = await handleRead(post({ lookup_id: run.started.lookup_id, pages: ["not-in-the-plan.jpg"] }), r.deps);
    expect(read.status).toBe(400);
    expect(r.model.calls.filter((c) => c.model === READ_MODEL)).toHaveLength(before);
  });

  it("repeats for free with an equal result", async () => {
    const r = await makeRig();
    const first = await runClient(r, ABSENT);
    const modelCalls = r.model.calls.length;
    const fetches = r.fetcher.calls;
    const second = await runClient(r, ABSENT);
    expect(r.model.calls).toHaveLength(modelCalls);
    expect(r.fetcher.calls).toBe(fetches);
    expect(second.result).toEqual(first.result);
  });
});
