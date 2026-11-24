// Page header reading (page-reader task 5.15, Requirement 18, design section 17).
//
// **Property 40: Header fields are as written or null, one call per matched page, cached repeat is free**
// **Validates: Requirements 18.1, 18.2, 18.3, 18.5, 18.6, 18.7, 18.8, 18.9, 18.16**
//
// Mocks only: a mock model, a mock S3 fetcher, MemoryKv and a fake clock. No network and no Claude call; the
// money guard (tests/setup/noAnthropic.ts) stays active.
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createReaderCache, headerKey, serializeHeader } from "../../src/lib/reader/cache";
import { handleHeaderCrop, handleLookup, handleRead, handleScan, type ReaderDeps } from "../../src/lib/reader/handlers";
import { isCanonicalHeader, parseHeader, parseHeaderValue, readHeader } from "../../src/lib/reader/header";
import { BOX_HEADER, S3_PREFIX, cropBox } from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { createDeadline } from "../../src/lib/reader/pageOps";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import {
  HEADER_MODEL,
  HEADER_PROMPT,
  HEADER_PROMPT_VERSION,
  HEADER_REQUEST,
  READ_MODEL,
} from "../../src/lib/reader/prompts";
import type { LookupResult, LookupStarted, PageHeader, ReadResponse, ScanResponse } from "../../src/lib/reader/types";
import {
  FakeClock,
  PAGE_H,
  PAGE_W,
  SAMPLE_HEADER,
  createMockFetch,
  createMockModel,
  createRecordingGuard,
  createRig,
  entry,
  headerText,
  readText,
  scanText,
  smallPageJpeg,
  testPage,
  type FetchStep,
  type ModelStep,
} from "./helpers/mocks";

const NULL_HEADER: PageHeader = { v: 1, date_started: null, sheet_number: null, enumerator_name: null };
const header = (over: Partial<PageHeader> = {}): PageHeader => ({
  v: 1,
  date_started: "April 27",
  sheet_number: "3",
  enumerator_name: "Evelyn Quinn",
  ...over,
});

// =====================================================================================================
// parsing and cache validity (Req 18.6, 18.7)
// =====================================================================================================

describe("parseHeader (Req 18.6)", () => {
  it("keeps strings exactly as returned, untrimmed", () => {
    const h = parseHeader(
      headerText({ date_started: " Apr 4 ", sheet_number: "21", enumerator_name: "Ameila (as written)" }),
    );
    expect(h).toEqual({ v: 1, date_started: " Apr 4 ", sheet_number: "21", enumerator_name: "Ameila (as written)" });
  });

  it("turns a whitespace-only, empty, wrong-typed or missing field into null and leaves the others unchanged", () => {
    expect(parseHeader(headerText({ date_started: "  \t\n", sheet_number: 21, enumerator_name: "Quinn" }))).toEqual(
      header({ date_started: null, sheet_number: null, enumerator_name: "Quinn" }),
    );
    expect(parseHeader(headerText({ date_started: "", sheet_number: true, enumerator_name: { a: 1 } }))).toEqual(NULL_HEADER);
    expect(parseHeader(headerText({ sheet_number: "4" }))).toEqual({ ...NULL_HEADER, sheet_number: "4" });
    expect(parseHeader(headerText({ date_started: null, sheet_number: null, enumerator_name: null }))).toEqual(NULL_HEADER);
  });

  it("discards every other field", () => {
    const h = parseHeader(headerText({ ...SAMPLE_HEADER, other: "x", persons: [] }));
    expect(Object.keys(h as object).sort()).toEqual(["date_started", "enumerator_name", "sheet_number", "v"]);
  });

  it("is a failed attempt for text that is not JSON, a value that is not an object, or a max_tokens stop", () => {
    expect(parseHeader(null)).toBeNull();
    expect(parseHeader("not json")).toBeNull();
    expect(parseHeader("[1,2]")).toBeNull();
    expect(parseHeader("null")).toBeNull();
    expect(parseHeader('"text"')).toBeNull();
    expect(parseHeader(headerText(SAMPLE_HEADER), "max_tokens")).toBeNull();
    expect(parseHeader(headerText(SAMPLE_HEADER), "end_turn")).toEqual(header());
    expect(parseHeaderValue([])).toBeNull();
  });
});

describe("isCanonicalHeader, headerKey and the header cache (Req 18.7, 10.9)", () => {
  const stored = (over: Record<string, unknown> = {}) => ({ kind: "header", v: 1, ...SAMPLE_HEADER, ...over });

  it("accepts exactly the canonical stored form, three null fields included", () => {
    expect(isCanonicalHeader(stored())).toEqual(header());
    expect(isCanonicalHeader(stored({ date_started: null, sheet_number: null, enumerator_name: null }))).toEqual(NULL_HEADER);
  });

  it("rejects an extra key, a missing key, a wrong type, a whitespace-only string, a wrong kind or version", () => {
    for (const bad of [
      stored({ other: 1 }),
      stored({ sheet_number: 3 }),
      stored({ date_started: "   " }),
      stored({ enumerator_name: "" }),
      stored({ kind: "reading" }),
      stored({ v: 2 }),
      { kind: "header", v: 1, date_started: "a", sheet_number: "b" },
      [],
      null,
      "x",
    ]) {
      expect(isCanonicalHeader(bad)).toBeNull();
    }
  });

  it("keys on the header model, the prompt version, the ED and the percent-encoded file", () => {
    const page = { ed: "31-1450", file: "a b:c.jpg" };
    expect(headerKey(page)).toBe(`rd:v1:hd:${HEADER_MODEL}:${HEADER_PROMPT_VERSION}:31-1450:a%20b%3Ac.jpg`);
    const keys = new Set([
      headerKey(page),
      headerKey(page, "other-model"),
      headerKey(page, HEADER_MODEL, "other-version"),
      headerKey({ ...page, ed: "31-1451" }),
      headerKey({ ...page, file: "other.jpg" }),
    ]);
    expect(keys.size).toBe(5);
  });

  it("round-trips a header, treats an invalid stored value as a miss, and a later put replaces it", async () => {
    const clock = new FakeClock();
    const kv = new MemoryKv(clock.now);
    const cache = createReaderCache(kv, { event: () => undefined });
    const page = { ed: "31-1450", file: "p.jpg" };
    expect(await cache.getHeader(page)).toBeNull();
    await cache.putHeader(page, header());
    expect(await cache.getHeader(page)).toEqual(header());
    expect(await kv.get(headerKey(page))).toBe(serializeHeader(header()));
    await cache.putHeader(page, NULL_HEADER);
    expect(await cache.getHeader(page)).toEqual(NULL_HEADER);

    for (const bad of ["not json", JSON.stringify({ ...stored(), other: 1 }), JSON.stringify(stored({ date_started: " " }))]) {
      await kv.set(headerKey(page), bad);
      expect(await cache.getHeader(page)).toBeNull();
    }
    await cache.putHeader(page, header({ sheet_number: "9" }));
    expect(await cache.getHeader(page)).toEqual(header({ sheet_number: "9" }));
  });

  it("a store that cannot be read is a miss, and a put that cannot be written never throws and logs the key only", async () => {
    const clock = new FakeClock();
    const kv = new MemoryKv(clock.now);
    const events: object[] = [];
    const broken = {
      ...kv,
      get: async () => {
        throw new Error("down: SECRET-VALUE");
      },
      set: async () => {
        throw new Error("down: SECRET-VALUE");
      },
    };
    const cache = createReaderCache(broken as unknown as MemoryKv, { event: (e) => events.push(e) });
    const page = { ed: "31-1450", file: "p.jpg" };
    expect(await cache.getHeader(page)).toBeNull();
    await expect(cache.putHeader(page, header())).resolves.toBeUndefined();
    expect(events).toEqual([{ code: "cache_write_failed", key: headerKey(page) }]);
    expect(JSON.stringify(events)).not.toMatch(/Quinn|SECRET/);
  });
});

// =====================================================================================================
// readHeader on its own (Req 18.1, 18.3, 18.8-18.11)
// =====================================================================================================

describe("readHeader", () => {
  const page = testPage(1);
  const headerSize = () => {
    const g = cropBox(PAGE_W, PAGE_H, BOX_HEADER);
    return [g.width, g.height];
  };

  it("reads a page once: sends only the BOX_HEADER crop, guards it as a `header` call and caches the header", async () => {
    const r = await createRig({ modelScript: [{ text: headerText(SAMPLE_HEADER), usage: { input: 1600, output: 80 } }] });
    const out = await readHeader(page, r.deps, createDeadline(r.clock.now));
    expect(out).toEqual({ state: "read", header: header(), cached: false });
    expect(r.model.calls).toHaveLength(1);
    expect(r.model.calls[0]).toMatchObject({ model: HEADER_MODEL, maxTokens: 500, prompt: HEADER_PROMPT });
    expect([r.model.calls[0].imageWidth, r.model.calls[0].imageHeight]).toEqual(headerSize());
    expect(r.fetcher.calls).toBe(1);
    // The guard sees a header call and never a page (header calls do not count against READER_MAX_PAGES).
    expect(r.guard.pages).toEqual([]);
    expect(r.guard.admitted).toEqual([
      { kind: "header", model: HEADER_MODEL, maxTokens: 500, imageWidth: headerSize()[0], imageHeight: headerSize()[1] },
    ]);
    expect(r.guard.settled).toEqual([
      { kind: "header", model: HEADER_MODEL, usage: { input: 1600, output: 80 }, outcome: "ok" },
    ]);
    expect(await r.cache.getHeader(page)).toEqual(header());
  });

  it("a cached header makes 0 fetches, 0 calls and 0 reservations", async () => {
    const r = await createRig({ modelScript: [{ text: headerText(SAMPLE_HEADER) }] });
    await r.cache.putHeader(page, header({ enumerator_name: "Ameila" }));
    const out = await readHeader(page, r.deps, createDeadline(r.clock.now));
    expect(out).toEqual({ state: "read", header: header({ enumerator_name: "Ameila" }), cached: true });
    expect(r.model.calls).toHaveLength(0);
    expect(r.fetcher.calls).toBe(0);
    expect(r.guard.admitted).toHaveLength(0);
  });

  it("an illegible header (3 null fields) is valid and cached", async () => {
    const r = await createRig({ modelScript: [{ text: headerText({ date_started: null, sheet_number: null, enumerator_name: null }) }] });
    const out = await readHeader(page, r.deps, createDeadline(r.clock.now));
    expect(out).toEqual({ state: "read", header: NULL_HEADER, cached: false });
    expect(await r.cache.getHeader(page)).toEqual(NULL_HEADER);
    expect((await readHeader(page, r.deps, createDeadline(r.clock.now))).state).toBe("read");
    expect(r.model.calls).toHaveLength(1);
  });

  it("retries once: a second attempt that parses is accepted and both calls are settled", async () => {
    const r = await createRig({ modelScript: [{ error: "timeout", usage: null }, { text: headerText(SAMPLE_HEADER) }] });
    const out = await readHeader(page, r.deps, createDeadline(r.clock.now));
    expect(out.state).toBe("read");
    expect(r.model.calls).toHaveLength(2);
    expect(r.guard.settled.map((s) => s.outcome)).toEqual(["timeout", "ok"]);
    expect(await r.cache.getHeader(page)).toEqual(header());
  });

  it("fails after two failed attempts, writes nothing and calls the model exactly twice", async () => {
    const r = await createRig({ modelScript: [{ text: headerText(SAMPLE_HEADER), stopReason: "max_tokens" }, { text: "not json" }] });
    const out = await readHeader(page, r.deps, createDeadline(r.clock.now));
    expect(out).toEqual({ state: "failed" });
    expect(r.model.calls).toHaveLength(2);
    expect(r.guard.settled.map((s) => s.outcome)).toEqual(["max_tokens", "invalid_output"]);
    expect(await r.cache.getHeader(page)).toBeNull();
    expect(await r.kv.get(headerKey(page))).toBeNull();
  });

  it("a refusal by the guard is `unread` with its stop, makes no call and writes nothing", async () => {
    for (const stop of ["budget", "cap_calls", "unavailable"] as const) {
      const r = await createRig({ modelScript: [{ text: headerText(SAMPLE_HEADER) }] });
      r.guard.refuseCall = stop;
      const out = await readHeader(page, r.deps, createDeadline(r.clock.now));
      expect(out).toEqual({ state: "unread", stop });
      expect(r.model.calls).toHaveLength(0);
      expect(await r.cache.getHeader(page)).toBeNull();
    }
  });

  it("with no model client it is `unread` (unavailable) with no fetch", async () => {
    const r = await createRig({ noModel: true });
    expect(await readHeader(page, r.deps, createDeadline(r.clock.now))).toEqual({ state: "unread", stop: "unavailable" });
    expect(r.fetcher.calls).toBe(0);
  });

  it("a page that cannot be fetched or decoded gives a failed header with no model call", async () => {
    const down = await createRig({ fetchScript: [{ fail: 503 }] });
    expect(await readHeader(page, down.deps, createDeadline(down.clock.now))).toEqual({ state: "failed" });
    expect(down.fetcher.calls).toBe(2); // one retry (Req 3.2, 18.9)
    expect(down.model.calls).toHaveLength(0);

    const garbage = await createRig({ fetchScript: [{ body: new Uint8Array([1, 2, 3]) }] });
    expect(await readHeader(page, garbage.deps, createDeadline(garbage.clock.now))).toEqual({ state: "failed" });
    expect(garbage.model.calls).toHaveLength(0);
  });

  it("makes no new call after 35 s, and a deadline that stops the retry is a failed header", async () => {
    const late = await createRig({ modelScript: [{ text: headerText(SAMPLE_HEADER) }] });
    const deadline = createDeadline(late.clock.now);
    late.clock.advance(35_000);
    expect(await readHeader(page, late.deps, deadline)).toEqual({ state: "unread", stop: "deadline" });
    expect(late.model.calls).toHaveLength(0);

    const slow = await createRig({ modelScript: [{ error: "timeout", usage: null, latencyMs: 36_000 }] });
    expect(await readHeader(page, slow.deps, createDeadline(slow.clock.now))).toEqual({ state: "failed" });
    expect(slow.model.calls).toHaveLength(1);
  });
});

// =====================================================================================================
// the lookup flow: handleRead with headers
// =====================================================================================================

const ED1 = "31-1450";
const ED2 = "31-1451";
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED1] };

const fileOf = (ed: string, n: number): string => `${ed}-${String(n).padStart(4, "0")}.jpg`;
/** Page width by sheet, so the header crop size tells a mock model which sheet it was sent. */
const widthOf = (n: number): number => 300 + 25 * n;

const imageCache = new Map<number, Uint8Array>();
async function pageImage(width: number): Promise<Uint8Array> {
  let img = imageCache.get(width);
  if (img === undefined) {
    img = await smallPageJpeg(width, PAGE_H);
    imageCache.set(width, img);
  }
  return img;
}

interface WorldOptions {
  sheets?: number;
  /** Sheets that hold the address on lines 1-2. Default: sheet 1. */
  hits?: number[];
  /** The Header_Model answer for the `attempt`-th (0-based) header call about `sheet`. Default: SAMPLE_HEADER. */
  header?: (info: { sheet: number; attempt: number }) => ModelStep;
  noModel?: boolean;
  fetchScript?: FetchStep[] | ((i: number, url: string) => FetchStep);
}

async function makeWorld(opts: WorldOptions = {}) {
  const sheets = opts.sheets ?? 4;
  const hits = opts.hits ?? [1];
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const files = Array.from({ length: sheets + 1 }, (_, i) => fileOf(ED1, i));
  const index: PageIndex = parsePageIndex(
    JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan: { [ED1]: [{ folder: `1950census/${ED1}`, prefix: "", files }] } } }),
  );

  const images = new Map<string, Uint8Array>();
  const sheetOfHeaderSize = new Map<string, number>();
  for (let n = 1; n <= sheets; n++) {
    images.set(fileOf(ED1, n), await pageImage(widthOf(n)));
    const g = cropBox(widthOf(n), PAGE_H, BOX_HEADER);
    sheetOfHeaderSize.set(`${g.width}x${g.height}`, n);
    await cache.putScan({ ed: ED1, file: fileOf(ED1, n) }, {
      v: 1,
      entries: hits.includes(n) ? [entry(1, "145"), entry(3, "147")] : [entry(1, "200")],
    });
  }
  expect(sheetOfHeaderSize.size).toBe(sheets);

  const headerCalls: { sheet: number; width: number; height: number }[] = [];
  const attempts = new Map<number, number>();
  const model = createMockModel(clock, (_i, req, img): ModelStep => {
    if (req.prompt === HEADER_PROMPT) {
      const sheet = sheetOfHeaderSize.get(`${img.width}x${img.height}`) ?? -1;
      headerCalls.push({ sheet, width: img.width, height: img.height });
      const attempt = attempts.get(sheet) ?? 0;
      attempts.set(sheet, attempt + 1);
      return (opts.header ?? (() => ({ text: headerText(SAMPLE_HEADER), usage: { input: 1600, output: 80 } })))({ sheet, attempt });
    }
    if (req.model === READ_MODEL) {
      return {
        text: readText([
          { line: 1 },
          { line: 2, surname: "", surname_from_ditto: true, given_name: "Mary", relationship: "Wife", sex: "F" },
          { line: 5, surname: "Other", given_name: "Pat" },
        ]),
        usage: { input: 5550, output: 2000 },
      };
    }
    return { text: scanText([entry(1, "200")]), usage: { input: 2700, output: 900 } };
  });
  const fetcher = createMockFetch(clock, new Uint8Array(), (i, url) => {
    if (opts.fetchScript !== undefined) {
      const step = typeof opts.fetchScript === "function" ? opts.fetchScript(i, url) : (opts.fetchScript[Math.min(i, opts.fetchScript.length - 1)] ?? {});
      if (step.fail !== undefined || step.body !== undefined) return step;
    }
    const file = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return { body: images.get(file) ?? new Uint8Array([1, 2, 3]) };
  });
  const guard = createRecordingGuard();
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => new Set<string>(),
    cache,
    store: kv,
    model: opts.noModel ? null : model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
  };
  return { clock, kv, cache, index, model, fetcher, guard, deps, headerCalls, sheets, fileOf: (n: number) => fileOf(ED1, n) };
}
type World = Awaited<ReturnType<typeof makeWorld>>;

const post = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const get = (): Request => new Request("https://example.test/api/reader/header/x");

interface Run {
  started: LookupStarted;
  scans: ScanResponse[];
  reads: ReadResponse[];
  result: LookupResult;
  /** Every notice of every response, in order. */
  notices: string[];
}

/** The client loop of the design with the scans already in the cache: lookup, scan, then read 4 Pages at a time. */
async function runLookup(w: World): Promise<Run> {
  const startRes = await handleLookup(post(REQUEST), w.deps);
  expect(startRes.status).toBe(200);
  const started = (await startRes.json()) as LookupStarted;
  const scans: ScanResponse[] = [];
  const reads: ReadResponse[] = [];
  const notices: string[] = [];
  let next = started.next;
  for (let g = 0; next !== null; g++) {
    expect(g).toBeLessThan(10);
    const res = await handleScan(post({ lookup_id: started.lookup_id, pages: next.pages }), w.deps);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ScanResponse;
    scans.push(body);
    notices.push(...body.notices);
    next = body.next;
  }
  const last = scans[scans.length - 1];
  let result = last.result as LookupResult;
  let remaining = last.read_plan ?? [];
  for (let g = 0; remaining.length > 0; g++) {
    expect(g).toBeLessThan(10);
    const res = await handleRead(post({ lookup_id: started.lookup_id, pages: remaining.slice(0, 4) }), w.deps);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReadResponse;
    reads.push(body);
    notices.push(...body.notices);
    result = body.result;
    remaining = body.remaining;
  }
  return { started, scans, reads, result, notices };
}

const segmentsOf = (result: LookupResult) => result.matches.flatMap((m) => m.segments);
const stripHeaders = (result: LookupResult): unknown =>
  JSON.parse(JSON.stringify(result, (k, v) => (k === "header" ? undefined : v)));

describe("handleRead reads one header per matched Page (Req 18.1, 18.2, 18.11, 18.12)", () => {
  it("makes one header call per matched Page and attaches the header and a header_crop_url to its segment", async () => {
    const w = await makeWorld({ hits: [1, 3] });
    const run = await runLookup(w);
    expect(w.headerCalls.map((c) => c.sheet).sort()).toEqual([1, 3]);
    expect(run.notices).toEqual([]);
    const segs = segmentsOf(run.result);
    expect(segs.map((s) => s.file)).toEqual([w.fileOf(1), w.fileOf(3)]);
    for (const s of segs) {
      expect(s.status).toBe("read");
      expect(s.header).toEqual(header());
      expect(s.header_crop_url).toBe(`/api/reader/header/${ED1}/${encodeURIComponent(s.file)}`);
    }
    // The header is never part of a person.
    expect(JSON.stringify(segs.flatMap((s) => s.persons))).not.toContain("Evelyn");
  });

  it("the image sent to the model is the BOX_HEADER crop, and each Page is fetched once for the household and the header", async () => {
    const w = await makeWorld({ hits: [1, 3] });
    await runLookup(w);
    for (const c of w.headerCalls) {
      const g = cropBox(widthOf(c.sheet), PAGE_H, BOX_HEADER);
      expect([c.width, c.height]).toEqual([g.width, g.height]);
    }
    const urls = w.fetcher.urls;
    expect(urls).toHaveLength(2); // scans were cached: 2 matched Pages, one S3 fetch each
    expect(new Set(urls).size).toBe(2);
    expect(urls.every((u) => u.startsWith(S3_PREFIX))).toBe(true);
    // The household read of the same Pages used the Household_Crop, not the header crop.
    expect(w.model.calls.filter((c) => c.model === READ_MODEL)).toHaveLength(2);
  });

  it("starts the household read and the header read together: the reading is returned even when the header fails", async () => {
    const w = await makeWorld({ hits: [1], header: () => ({ error: "api" }) });
    const run = await runLookup(w);
    expect(segmentsOf(run.result)[0].status).toBe("read");
    expect(segmentsOf(run.result)[0].persons).toHaveLength(2);
  });

  it("makes no header call for unmatched Pages, none in a scan request, and none for a `not_read` Page (9 matches, plan of 8)", async () => {
    const w = await makeWorld({ sheets: 10, hits: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
    const started = (await (await handleLookup(post(REQUEST), w.deps)).json()) as LookupStarted;
    const scan = (await (await handleScan(post({ lookup_id: started.lookup_id, pages: started.next!.pages }), w.deps)).json()) as ScanResponse;
    expect(w.headerCalls).toHaveLength(0); // a scan request makes no header call (Req 18.2)
    expect(scan.read_plan).toHaveLength(8);

    const run = await runLookup(w);
    expect(w.headerCalls.map((c) => c.sheet).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const byFile = new Map(segmentsOf(run.result).map((s) => [s.file, s]));
    const ninth = byFile.get(w.fileOf(9))!;
    expect(ninth.status).toBe("not_read");
    expect(ninth.header).toBeNull();
    expect(ninth.header_crop_url).toBe(`/api/reader/header/${ED1}/${w.fileOf(9)}`); // the URL is on every segment
    expect(await w.cache.getHeader({ ed: ED1, file: w.fileOf(9) })).toBeNull();
    expect(await w.cache.getHeader({ ed: ED1, file: w.fileOf(10) })).toBeNull();
    for (let n = 1; n <= 8; n++) expect(byFile.get(w.fileOf(n))!.header).toEqual(header());
  });

  it("a cached repeat makes 0 header calls and 0 header fetches, adds $0 and returns equal headers", async () => {
    const w = await makeWorld({ hits: [1, 3] });
    const first = await runLookup(w);
    const calls = w.model.calls.length;
    const fetches = w.fetcher.calls;
    const admitted = w.guard.admitted.length;
    const settled = w.guard.settled.length;
    const second = await runLookup(w);
    expect(w.model.calls).toHaveLength(calls);
    expect(w.fetcher.calls).toBe(fetches);
    expect(w.guard.admitted).toHaveLength(admitted);
    expect(w.guard.settled).toHaveLength(settled);
    expect(second.result).toEqual(first.result);
    expect(segmentsOf(second.result).map((s) => s.header)).toEqual([header(), header()]);
  });

  it("an illegible header gives 3 null fields and is cached, so it is not read again", async () => {
    const w = await makeWorld({ header: () => ({ text: headerText({ date_started: null, sheet_number: null, enumerator_name: null }) }) });
    const run = await runLookup(w);
    expect(segmentsOf(run.result)[0].header).toEqual(NULL_HEADER);
    expect(run.notices).toEqual([]);
    expect(await w.cache.getHeader({ ed: ED1, file: w.fileOf(1) })).toEqual(NULL_HEADER);
    const calls = w.headerCalls.length;
    await runLookup(w);
    expect(w.headerCalls).toHaveLength(calls);
  });

  it("a whitespace-only, wrong-typed or missing field becomes null and every other string is unchanged", async () => {
    const w = await makeWorld({
      header: () => ({ text: headerText({ date_started: "   ", sheet_number: 21, extra: "x" }) }),
    });
    const run = await runLookup(w);
    expect(segmentsOf(run.result)[0].header).toEqual(NULL_HEADER);

    const w2 = await makeWorld({
      header: () => ({ text: headerText({ date_started: " 4-3- ", sheet_number: "21", enumerator_name: "Ameila (spelling as written)" }) }),
    });
    const run2 = await runLookup(w2);
    expect(segmentsOf(run2.result)[0].header).toEqual({
      v: 1,
      date_started: " 4-3- ",
      sheet_number: "21",
      enumerator_name: "Ameila (spelling as written)",
    });
  });

  it("a failing model (two failures) gives header: null with the header_failed notice, caches nothing and changes nothing else", async () => {
    const ok = await makeWorld({ hits: [1, 3] });
    const okRun = await runLookup(ok);

    const bad = await makeWorld({ hits: [1, 3], header: ({ sheet }) => (sheet === 1 ? { error: "timeout", usage: null } : { text: headerText(SAMPLE_HEADER) }) });
    const run = await runLookup(bad);
    expect(run.notices).toContain("header_failed");
    expect(run.notices.filter((n) => n === "header_failed").length).toBeGreaterThan(0);
    const segs = segmentsOf(run.result);
    expect(segs[0].header).toBeNull();
    expect(segs[1].header).toEqual(header());
    expect(bad.headerCalls.filter((c) => c.sheet === 1)).toHaveLength(2); // one try and one retry
    expect(await bad.cache.getHeader({ ed: ED1, file: bad.fileOf(1) })).toBeNull();
    expect(await bad.kv.get(headerKey({ ed: ED1, file: bad.fileOf(1) }))).toBeNull();
    // Persons, matches, statuses and outcome equal those of the lookup whose headers all worked.
    expect(stripHeaders(run.result)).toEqual(stripHeaders(okRun.result));
    expect(run.result.outcome).toBe(okRun.result.outcome);
    expect(run.reads.every((r) => r.remaining.length === 0)).toBe(true);
  });

  it("a header the guard refuses adds the refusal's notice and leaves the persons as they would be without it", async () => {
    const ok = await makeWorld({ hits: [1] });
    const okRun = await runLookup(ok);
    const w = await makeWorld({ hits: [1] });
    // Refuse header calls only: the read call is admitted.
    const real = w.guard.admitCall;
    w.guard.admitCall = async (info) => (info.kind === "header" ? { ok: false, stop: "budget" } : real(info));
    const run = await runLookup(w);
    expect(run.notices).toContain("budget_exhausted");
    expect(segmentsOf(run.result)[0].header).toBeNull();
    expect(w.headerCalls).toHaveLength(0);
    expect(stripHeaders(run.result)).toEqual(stripHeaders(okRun.result));
    expect(await w.cache.getHeader({ ed: ED1, file: w.fileOf(1) })).toBeNull();
  });

  it("with no model client no header is read and the lookup still returns", async () => {
    const w = await makeWorld({ noModel: true });
    const startRes = await handleLookup(post(REQUEST), w.deps);
    const started = (await startRes.json()) as LookupStarted;
    const scan = (await (await handleScan(post({ lookup_id: started.lookup_id, pages: started.next!.pages }), w.deps)).json()) as ScanResponse;
    const read = (await (await handleRead(post({ lookup_id: started.lookup_id, pages: scan.read_plan!.slice(0, 1) }), w.deps)).json()) as ReadResponse;
    expect(read.notices).toEqual(["reader_unavailable"]);
    expect(segmentsOf(read.result)[0].header).toBeNull();
    expect(w.headerCalls).toHaveLength(0);
    expect(w.fetcher.calls).toBe(0);
  });
});

// =====================================================================================================
// handleHeaderCrop (Req 18.13-18.15)
// =====================================================================================================

describe("handleHeaderCrop", () => {
  const PARAMS = (w: World, n = 1) => ({ ed: ED1, file: w.fileOf(n) });

  it("returns a JPEG of the BOX_HEADER crop with 30-day headers, identical bytes on a repeat, and no model call", async () => {
    const w = await makeWorld();
    const res = await handleHeaderCrop(get(), w.deps, PARAMS(w));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    const cc = res.headers.get("cache-control") ?? "";
    expect(cc).toContain("public");
    expect(cc).toContain("max-age=2592000");
    expect(cc).toContain("s-maxage=2592000");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const meta = await sharp(bytes).metadata();
    const g = cropBox(widthOf(1), PAGE_H, BOX_HEADER);
    expect([meta.width, meta.height, meta.channels]).toEqual([g.width, g.height, 1]);

    const again = new Uint8Array(await (await handleHeaderCrop(get(), w.deps, PARAMS(w))).arrayBuffer());
    expect(Buffer.from(again).equals(Buffer.from(bytes))).toBe(true);
    expect(w.model.calls).toHaveLength(0);
    expect(w.fetcher.urls[0]).toBe(`${S3_PREFIX}1950census/${ED1}/${encodeURIComponent(w.fileOf(1))}`);
  });

  it("returns 404 for an unknown page or ED with no S3 request", async () => {
    const w = await makeWorld();
    for (const p of [
      { ed: ED1, file: "nope.jpg" },
      { ed: ED2, file: w.fileOf(1) },
      { ed: ED1, file: fileOf(ED1, 0) }, // the cover sheet is not a Page
      { ed: "", file: "" },
      { ed: "../x", file: "../../etc/passwd" },
    ]) {
      const res = await handleHeaderCrop(get(), w.deps, p);
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe("not_found");
    }
    expect(w.fetcher.calls).toBe(0);
    expect(w.model.calls).toHaveLength(0);
  });

  it("returns 502 with no-store after an S3 failure or timeout, and the next request can succeed", async () => {
    for (const step of [{ fail: "network" }, { fail: "timeout" }, { fail: 503 }, { fail: 404 }, { body: new Uint8Array([1, 2, 3]) }] as FetchStep[]) {
      let n = 0;
      const w = await makeWorld({ fetchScript: (_i, _url) => (n++ === 0 ? step : {}) });
      const res = await handleHeaderCrop(get(), w.deps, PARAMS(w));
      expect(res.status).toBe(502);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect((await res.json()).error).toBe("source_unavailable");
      expect(w.fetcher.calls).toBe(1); // no retry
      expect(w.model.calls).toHaveLength(0);
      expect((await handleHeaderCrop(get(), w.deps, PARAMS(w))).status).toBe(200);
    }
  });

  it("works with no model client at all", async () => {
    const w = await makeWorld({ noModel: true });
    expect((await handleHeaderCrop(get(), w.deps, PARAMS(w))).status).toBe(200);
  });
});

// =====================================================================================================
// Property 40
// =====================================================================================================

describe("Property 40: header fields are as written or null, one call per matched page, cached repeat is free", () => {
  const TEXTS = ["April 27", "4/6/50", " 4-3- ", "21", "Evelyn Quinn", "Ameila (spelling as written)", "", "   ", "\t\n", "x"];
  const fieldArb: fc.Arbitrary<unknown> = fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom(...TEXTS) },
    { weight: 2, arbitrary: fc.string({ maxLength: 12 }) },
    { weight: 2, arbitrary: fc.constant(null) },
    { weight: 1, arbitrary: fc.constant(undefined) }, // the field is missing
    { weight: 1, arbitrary: fc.constantFrom(21, true, { a: 1 }, ["x"]) }, // the wrong type
  );
  const objectArb = fc
    .record({ d: fieldArb, s: fieldArb, e: fieldArb, extra: fc.boolean() })
    .map(({ d, s, e, extra }) => {
      const o: Record<string, unknown> = {};
      if (d !== undefined) o.date_started = d;
      if (s !== undefined) o.sheet_number = s;
      if (e !== undefined) o.enumerator_name = e;
      if (extra) o.other_field = "ignored";
      return o;
    });

  type Attempt =
    | { t: "obj"; obj: Record<string, unknown> }
    | { t: "text" }
    | { t: "array" }
    | { t: "max"; obj: Record<string, unknown> }
    | { t: "error"; error: "timeout" | "network" | "api" };
  const attemptArb: fc.Arbitrary<Attempt> = fc.oneof(
    { weight: 5, arbitrary: objectArb.map((obj): Attempt => ({ t: "obj", obj })) },
    { weight: 1, arbitrary: fc.constant<Attempt>({ t: "text" }) },
    { weight: 1, arbitrary: fc.constant<Attempt>({ t: "array" }) },
    { weight: 1, arbitrary: objectArb.map((obj): Attempt => ({ t: "max", obj })) },
    {
      weight: 1,
      arbitrary: fc.constantFrom<Attempt>(
        { t: "error", error: "timeout" },
        { t: "error", error: "network" },
        { t: "error", error: "api" },
      ),
    },
  );

  const step = (a: Attempt): ModelStep => {
    switch (a.t) {
      case "obj":
        return { text: headerText(a.obj), usage: { input: 1600, output: 80 } };
      case "text":
        return { text: "I could not read this header", usage: { input: 1600, output: 20 } };
      case "array":
        return { text: "[1, 2, 3]", usage: { input: 1600, output: 20 } };
      case "max":
        return { text: headerText(a.obj), stopReason: "max_tokens", usage: { input: 1600, output: 500 } };
      case "error":
        return { error: a.error, usage: null };
    }
  };
  /** The header the contract promises for a valid object, written independently of the implementation. */
  const clean = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
  const expectedOf = (a: Attempt): PageHeader | null =>
    a.t === "obj"
      ? { v: 1, date_started: clean(a.obj.date_started), sheet_number: clean(a.obj.sheet_number), enumerator_name: clean(a.obj.enumerator_name) }
      : null;
  /** What a page ends with after its two attempts: the first valid one, else a failure. */
  const outcomeOf = (pair: Attempt[]): { header: PageHeader | null; calls: number } => {
    const first = expectedOf(pair[0]);
    if (first !== null) return { header: first, calls: 1 };
    return { header: expectedOf(pair[1]), calls: 2 };
  };

  const scenarioArb = fc.record({
    /** 9 matched Pages leave the 9th outside the read plan of 8 (`not_read`). */
    matched: fc.integer({ min: 1, max: 9 }),
    unmatched: fc.integer({ min: 0, max: 3 }),
    attempts: fc.array(fc.tuple(attemptArb, attemptArb), { minLength: 12, maxLength: 12 }),
  });

  it("holds for any generated header outputs and cache state", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const hits = Array.from({ length: sc.matched }, (_, i) => i + 1);
        const sheets = hits.length + sc.unmatched;
        const w = await makeWorld({
          sheets,
          hits,
          header: ({ sheet, attempt }) => {
            const pair = sc.attempts[sheet - 1];
            return attempt < 2 ? step(pair[attempt]) : { error: "api", usage: null }; // beyond 2 tries: always fails
          },
        });
        // Baseline: the same lookup with every header valid, for the "nothing else changes" check.
        const base = await makeWorld({ sheets, hits });
        const baseRun = await runLookup(base);

        const run = await runLookup(w);
        const planSheets = hits.slice(0, 8);
        const segs = segmentsOf(run.result);

        // One call per matched read-plan Page plus one retry per failed attempt; none for unmatched or not_read Pages.
        const expected = new Map(planSheets.map((n) => [n, outcomeOf(sc.attempts[n - 1])]));
        const callsBySheet = new Map<number, number>();
        for (const c of w.headerCalls) callsBySheet.set(c.sheet, (callsBySheet.get(c.sheet) ?? 0) + 1);
        expect([...callsBySheet.keys()].sort((a, b) => a - b)).toEqual(planSheets);
        for (const n of planSheets) expect(callsBySheet.get(n)).toBe(expected.get(n)!.calls);

        // The image sent has the BOX_HEADER output size, and the Page is fetched once per request (here: once).
        for (const c of w.headerCalls) {
          const g = cropBox(widthOf(c.sheet), PAGE_H, BOX_HEADER);
          expect([c.width, c.height]).toEqual([g.width, g.height]);
        }
        expect(w.fetcher.calls).toBe(planSheets.length);
        // The header call is guarded as a call, never as a page.
        expect(w.guard.pages.every((p) => p.kind === "read")).toBe(true);

        // Every returned header has exactly the three fields, as written or null.
        let failed = 0;
        for (const s of segs) {
          const n = Number(/-(\d{4})\.jpg$/.exec(s.file)![1]);
          if (!planSheets.includes(n)) {
            expect(s.status).toBe("not_read");
            expect(s.header).toBeNull();
            continue;
          }
          const want = expected.get(n)!.header;
          expect(s.header).toEqual(want);
          if (s.header !== null) expect(Object.keys(s.header).sort()).toEqual(["date_started", "enumerator_name", "sheet_number", "v"]);
          expect(s.header_crop_url).toBe(`/api/reader/header/${ED1}/${encodeURIComponent(s.file)}`);
          const inCache = await w.cache.getHeader({ ed: ED1, file: s.file });
          expect(inCache).toEqual(want); // a valid header (all-null included) is cached; a failed one is absent
          if (want === null) failed += 1;
        }
        expect(run.notices.includes("header_failed")).toBe(failed > 0);

        // A failed header changes nothing else: persons, matches and outcome equal the all-valid lookup's.
        expect(stripHeaders(run.result)).toEqual(stripHeaders(baseRun.result));

        // Repeating the lookup: no new call for a cached header, $0 for them, equal headers.
        const callsBefore = w.headerCalls.length;
        const admittedBefore = w.guard.admitted.filter((a) => a.kind === "header").length;
        const again = await runLookup(w);
        const newCalls = w.headerCalls.slice(callsBefore);
        for (const c of newCalls) expect(expected.get(c.sheet)!.header).toBeNull(); // only failed pages are tried again
        if (failed === 0) {
          expect(newCalls).toHaveLength(0);
          expect(w.guard.admitted.filter((a) => a.kind === "header")).toHaveLength(admittedBefore);
          expect(again.result).toEqual(run.result);
        }
      }),
      { numRuns: 30 },
    );
  }, 120_000);
});
