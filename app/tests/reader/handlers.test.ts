// Tests for the request handlers (page-reader task 5.11): lookup, scan, read and the line route.
// Mocks and fixtures only: no network, no model call. The money guard stays active.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReaderCache, type PageRef } from "../../src/lib/reader/cache";
import { validEvidence, suppressionKey } from "../../src/lib/reader/evidence";
import { decodeSemaphore } from "../../src/lib/reader/images";
import { GEOMETRY_VERSION } from "../../src/lib/reader/lineGeometry";
import {
  LINE_CROP_CACHE_CONTROL,
  MAX_BODY_BYTES,
  handleLineCrop,
  handleLookup,
  handleRead,
  handleScan,
  type ReaderDeps,
} from "../../src/lib/reader/handlers";
import { BOX_TOP, S3_PREFIX, cropBox } from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { formatLogEvent, type LogEvent } from "../../src/lib/reader/log";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { ReaderUnavailableError, parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { HEADER_PROMPT, READ_MODEL } from "../../src/lib/reader/prompts";
import type { LookupResult, LookupStarted, PageScan, ScanEntry, ScanResponse, ReadResponse } from "../../src/lib/reader/types";
import {
  FakeClock,
  PAGE_H,
  PAGE_W,
  SAMPLE_HEADER,
  createMockFetch,
  createMockModel,
  createRecordingGuard,
  entry,
  headerText,
  readText,
  scanText,
  smallPageJpeg,
  type FetchStep,
  type MockModel,
  type ModelStep,
} from "./helpers/mocks";

// ---------- fixtures ----------

const ED1 = "31-1450";
const ED2 = "31-1451";
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED1, ED2] };
const NOT_FOUND_PHRASE = "read all";

function makeIndex(spec: Record<string, number>): PageIndex {
  const manhattan: Record<string, unknown> = {};
  for (const [ed, n] of Object.entries(spec)) {
    const files = Array.from({ length: n + 1 }, (_, i) => `${ed}-${String(i + 1).padStart(4, "0")}.jpg`);
    manhattan[ed] = [{ folder: `1950census/${ed}`, prefix: "", files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
}

/** MemoryKv that records every write, so a test can show that a request left the store unchanged. */
class SpyKv extends MemoryKv {
  writes: string[] = [];
  override async set(key: string, value: string, ttl?: number): Promise<void> {
    this.writes.push(`set ${key}`);
    return super.set(key, value, ttl);
  }
  override async incrBy(key: string, by: number, ttl?: number): Promise<number> {
    this.writes.push(`incrBy ${key}`);
    return super.incrBy(key, by, ttl);
  }
  override async hincrBy(key: string, field: string, by: number, ttl?: number): Promise<number> {
    this.writes.push(`hincrBy ${key} ${field}`);
    return super.hincrBy(key, field, by, ttl);
  }
}

const jsonPost = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (): Request => new Request("https://example.test/api/reader/line/x");

interface RigOptions {
  eds?: Record<string, number>;
  /** Default: answers a scan with a miss and a read with one household. `null`: no model client. */
  model?: ModelStep[] | ((i: number, req: { model: string; prompt: string }) => ModelStep) | null;
  fetchScript?: FetchStep[];
  suppressed?: string[];
  pageIndex?: () => Promise<PageIndex>;
  suppressions?: () => Promise<ReadonlySet<string>>;
  kv?: SpyKv;
}

async function rig(opts: RigOptions = {}) {
  const clock = new FakeClock();
  const kv = opts.kv ?? new SpyKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const index = makeIndex(opts.eds ?? { [ED1]: 4, [ED2]: 2 });
  const image = await smallPageJpeg();
  const fetcher = createMockFetch(clock, image, opts.fetchScript ?? []);
  const defaultModel = (_i: number, req: { model: string; prompt?: string }): ModelStep =>
    req.prompt === HEADER_PROMPT
      ? { text: headerText(SAMPLE_HEADER), usage: { input: 1600, output: 80 } }
      : req.model === READ_MODEL
      ? {
          text: readText([
            { line: 1 },
            { line: 2, surname: "", surname_from_ditto: true, given_name: "Mary", relationship: "Wife", sex: "F" },
            { line: 5, surname: "Other", given_name: "Pat" },
          ]),
          usage: { input: 5550, output: 2000 },
        }
      : { text: scanText([entry(1, "200")]) };
  const model: MockModel | null = opts.model === null ? null : createMockModel(clock, opts.model ?? defaultModel);
  const guard = createRecordingGuard();
  const events: LogEvent[] = [];
  const suppressed = new Set(opts.suppressed ?? []);
  const deps: ReaderDeps = {
    pageIndex: opts.pageIndex ?? (async () => index),
    aliases: async () => EMPTY_ALIASES,
    suppressions: opts.suppressions ?? (async () => suppressed),
    cache,
    store: kv,
    model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: (e) => events.push(e) },
  };
  const file = (ed: string, n: number): string => index.pages("manhattan", ed)[n - 1].file;
  const ref = (ed: string, n: number): PageRef => ({ ed, file: file(ed, n) });
  return {
    clock,
    kv,
    cache,
    index,
    fetcher,
    model,
    guard,
    events,
    deps,
    file,
    ref,
    putScan: (ed: string, n: number, entries: ScanEntry[]) =>
      cache.putScan(ref(ed, n), { v: 1, entries } satisfies PageScan),
    start: async (): Promise<LookupStarted> => {
      const res = await handleLookup(jsonPost(REQUEST), deps);
      expect(res.status).toBe(200);
      return (await res.json()) as LookupStarted;
    },
    scan: (lookup_id: string, ed: string, ns: number[]) =>
      handleScan(jsonPost({ lookup_id, pages: ns.map((n) => file(ed, n)) }), deps),
    read: (lookup_id: string, files: string[]) => handleRead(jsonPost({ lookup_id, pages: files }), deps),
  };
}
type Rig = Awaited<ReturnType<typeof rig>>;

/** A hit on ED1 page 1 (house 145 on lines 1-2) and misses on pages 2-4. ED2 is not seeded. */
async function seedHit(r: Rig): Promise<void> {
  await r.putScan(ED1, 1, [entry(1, "145"), entry(3, "147")]);
  for (const n of [2, 3, 4]) await r.putScan(ED1, n, [entry(1, "200")]);
}

const noStoreJson = (res: Response): void => {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("content-type")).toContain("application/json");
};

/** The household (Read_Model) calls of a rig. A read request also makes one header call per Page (task 5.15). */
const readCalls = (r: Rig) => r.model!.calls.filter((c) => c.model === READ_MODEL);

const resultOf = (r: ScanResponse | ReadResponse): LookupResult => r.result as LookupResult;

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------- handleLookup ----------

describe("handleLookup", () => {
  it("returns in under 2 s with 0 S3 requests and 0 model calls, and stores the Lookup", async () => {
    const r = await rig();
    const t0 = performance.now();
    const res = await handleLookup(jsonPost(REQUEST), r.deps);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(res.status).toBe(200);
    noStoreJson(res);
    const started = (await res.json()) as LookupStarted;
    expect(started.lookup_id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(started.eds.map((e) => [e.ed, e.page_count])).toEqual([
      [ED1, 4],
      [ED2, 2],
    ]);
    expect(started.next).toEqual({ ed: ED1, pages: started.eds[0].pages });
    expect(r.fetcher.calls).toBe(0);
    expect(r.model!.calls).toHaveLength(0);
    expect(r.guard.pages).toHaveLength(0);
    expect(r.kv.writes).toEqual([`set rd:v1:lk:${started.lookup_id}`]);
  });

  it("rejects an invalid request naming every failing field, and changes nothing", async () => {
    const r = await rig();
    const res = await handleLookup(
      jsonPost({ house_number: "1 Main", street: "1", city: "chicago", eds: [ED1, ED1] }),
      r.deps,
    );
    expect(res.status).toBe(400);
    noStoreJson(res);
    const body = await res.json();
    expect(body.error).toBe("invalid_request");
    expect(body.invalid_fields).toEqual(["house_number", "street", "city", "eds"]);
    expect(body.lookup_id).toBeUndefined();
    expect(r.kv.writes).toEqual([]);
    expect(r.fetcher.calls).toBe(0);
    expect(r.model!.calls).toHaveLength(0);
  });

  it("names only the failing field", async () => {
    const r = await rig();
    const res = await handleLookup(jsonPost({ ...REQUEST, eds: ["99-9999"] }), r.deps);
    expect((await res.json()).invalid_fields).toEqual(["eds"]);
  });

  it("rejects a wrong content type, malformed JSON and an oversized body as invalid_request", async () => {
    const r = await rig();
    const bad = [
      jsonPost(REQUEST, { "content-type": "text/plain" }),
      jsonPost("{not json"),
      jsonPost(JSON.stringify({ ...REQUEST, street: "x".repeat(MAX_BODY_BYTES + 1) })),
    ];
    for (const req of bad) {
      const res = await handleLookup(req, r.deps);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_request");
    }
    expect(r.kv.writes).toEqual([]);
  });

  it("returns reader_unavailable (503) and writes nothing when the Page_Index cannot be loaded", async () => {
    const r = await rig({
      pageIndex: () => Promise.reject(new ReaderUnavailableError("The Page_Index file cannot be read.")),
    });
    const res = await handleLookup(jsonPost(REQUEST), r.deps);
    expect(res.status).toBe(503);
    noStoreJson(res);
    expect((await res.json()).error).toBe("reader_unavailable");
    expect(r.kv.writes).toEqual([]);
    expect(r.fetcher.calls).toBe(0);
  });

  it("returns reader_unavailable and no Lookup_Id when the Lookup cannot be stored", async () => {
    const r = await rig();
    r.kv.set = () => Promise.reject(new Error("boom"));
    const res = await handleLookup(jsonPost(REQUEST), r.deps);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("lookup_id");
    expect(text).not.toContain("boom");
  });
});

// ---------- handleScan ----------

describe("handleScan: invalid requests change nothing (Req 6.9)", () => {
  async function started() {
    const r = await rig();
    await seedHit(r);
    const s = await r.start();
    return { r, s };
  }
  const expectUntouched = (r: Rig, writesBefore: number) => {
    expect(r.kv.writes).toHaveLength(writesBefore);
    expect(r.fetcher.calls).toBe(0);
    expect(r.model!.calls).toHaveLength(0);
    expect(r.guard.pages).toHaveLength(0);
  };

  it("an id the server never issued", async () => {
    const { r } = await started();
    const before = r.kv.writes.length;
    const res = await handleScan(jsonPost({ lookup_id: "A".repeat(22), pages: [r.file(ED1, 1)] }), r.deps);
    expect(res.status).toBe(400);
    noStoreJson(res);
    const body = await res.json();
    expect(body.error).toBe("invalid_request");
    expect(body.invalid_fields).toContain("lookup_id");
    expectUntouched(r, before);
  });

  it("0 pages, 17 pages, duplicate pages and a page of another ED", async () => {
    const r = await rig({ eds: { [ED1]: 20, [ED2]: 2 } });
    const s = await r.start();
    const before = r.kv.writes.length;
    const all = Array.from({ length: 17 }, (_, i) => r.file(ED1, i + 1));
    const cases: unknown[] = [
      [],
      all,
      [r.file(ED1, 1), r.file(ED1, 1)],
      [r.file(ED2, 1)],
      [r.file(ED1, 1), r.file(ED2, 1)],
      ["nope.jpg"],
      "not-a-list",
    ];
    for (const pages of cases) {
      const res = await handleScan(jsonPost({ lookup_id: s.lookup_id, pages }), r.deps);
      expect(res.status).toBe(400);
      expect((await res.json()).invalid_fields).toEqual(["pages"]);
    }
    expectUntouched(r, before);
  });

  it("a page of a later ED while the current ED is not complete", async () => {
    const { r, s } = await started();
    const before = r.kv.writes.length;
    const res = await r.scan(s.lookup_id, ED2, [1]);
    expect(res.status).toBe(400);
    expectUntouched(r, before);
  });

  it("any page once the scan is finished", async () => {
    const { r, s } = await started();
    expect((await r.scan(s.lookup_id, ED1, [1, 2, 3, 4])).status).toBe(200); // finishes with the match
    const before = r.kv.writes.length;
    const res = await r.scan(s.lookup_id, ED2, [1]);
    expect(res.status).toBe(400);
    expect(r.fetcher.calls).toBe(0);
    expect(r.kv.writes).toHaveLength(before);
  });

  it("a non-JSON body and a wrong content type", async () => {
    const { r } = await started();
    const before = r.kv.writes.length;
    for (const req of [jsonPost("oops"), jsonPost({}, { "content-type": "text/plain" })]) {
      const res = await handleScan(req, r.deps);
      expect(res.status).toBe(400);
      expect((await res.json()).invalid_fields).toEqual(["lookup_id", "pages"]);
    }
    expectUntouched(r, before);
  });
});

describe("handleScan: scanning", () => {
  it("scans ED by ED with the model, attaches `result` only when finished, and a repeat lookup is free", async () => {
    const r = await rig();
    const s = await r.start();

    const res1 = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(res1.status).toBe(200);
    noStoreJson(res1);
    const body1 = (await res1.json()) as ScanResponse;
    expect(body1.progress.eds[0]).toMatchObject({ ed: ED1, page_total: 4, scanned: 4, complete: true });
    expect(body1.progress.finished).toBe(false);
    expect(body1.next).toEqual({ ed: ED2, pages: [r.file(ED2, 1), r.file(ED2, 2)] });
    expect(body1.result).toBeUndefined();
    expect(body1.read_plan).toBeUndefined();
    expect(body1.notices).toEqual([]);
    expect(r.model!.calls).toHaveLength(4);
    expect(r.fetcher.calls).toBe(4);
    expect(r.fetcher.urls.every((u) => u.startsWith(S3_PREFIX))).toBe(true);

    const res2 = await r.scan(s.lookup_id, ED2, [1, 2]);
    const body2 = (await res2.json()) as ScanResponse;
    expect(body2.progress.finished).toBe(true);
    expect(body2.next).toBeNull();
    const result = resultOf(body2);
    expect(result.outcome).toBe("not_found");
    expect(result.message).toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
    expect(result.report_link).toBeUndefined();
    expect((body2.read_plan ?? []).length).toBeLessThanOrEqual(4); // the Nearby_Household Pages (Req 25.6)
    expect(r.model!.calls).toHaveLength(6);

    // The same Lookup_Request again: every scan comes from the cache.
    const s2 = await r.start();
    expect(s2.lookup_id).not.toBe(s.lookup_id);
    // `next` of the new Lookup still names ED1 (it is computed before the cache is read): that batch is accepted and free.
    const warm = await r.scan(s2.lookup_id, ED1, [1, 2, 3, 4]);
    expect(warm.status).toBe(200);
    const again = (await (await r.scan(s2.lookup_id, ED2, [1, 2])).json()) as ScanResponse;
    expect(r.model!.calls).toHaveLength(6);
    expect(r.fetcher.calls).toBe(6);
    expect(resultOf(again)).toEqual(result);
  });

  it("finishes at the first ED with a match and never scans the next ED", async () => {
    const r = await rig();
    await seedHit(r);
    const s = await r.start();
    const res = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    const body = (await res.json()) as ScanResponse;
    expect(body.progress.finished).toBe(true);
    expect(body.progress.matches_found).toBe(1);
    expect(body.next).toBeNull();
    expect(body.read_plan).toEqual([r.file(ED1, 1)]);
    const result = resultOf(body);
    expect(result.outcome).toBe("found");
    expect(result.report_link).toBeDefined();
    expect(result.matches[0].segments[0]).toMatchObject({ first_line: 1, last_line: 2, status: "pending", persons: [] });
    expect(r.fetcher.calls).toBe(0);
    expect(r.model!.calls).toHaveLength(0);
  });

  it("with no model client serves cached pages and reports `reader_unavailable`, never `not_found`", async () => {
    const r = await rig({ model: null });
    await r.putScan(ED1, 1, [entry(1, "200")]);
    const s = await r.start();
    const res = await r.scan(s.lookup_id, ED1, [1, 2, 3, 4]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ScanResponse;
    expect(body.notices).toEqual(["reader_unavailable"]);
    expect(body.progress.finished).toBe(true);
    expect(body.next).toBeNull();
    const result = resultOf(body);
    expect(result.outcome).toBe("partial");
    expect(result.message).not.toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
    expect(result.unchecked_pages.map((p) => p.file)).toEqual([r.file(ED1, 2), r.file(ED1, 3), r.file(ED1, 4)]);
    expect(r.fetcher.calls).toBe(0);
  });

  it("a cap refused by the guard stops the scan with a notice and outcome `partial`", async () => {
    const r = await rig();
    await r.putScan(ED1, 1, [entry(1, "200")]);
    r.guard.refusePage = "cap_pages";
    const s = await r.start();
    const body = (await (await r.scan(s.lookup_id, ED1, [1, 2, 3, 4])).json()) as ScanResponse;
    expect(body.notices).toEqual(["cap_pages"]);
    expect(body.progress.finished).toBe(true);
    expect(resultOf(body).outcome).toBe("partial");
    expect(r.fetcher.calls).toBe(0);
    expect(r.model!.calls).toHaveLength(0);
  });

  it("a refused budget with nothing scanned gives `budget_exhausted` and no person", async () => {
    const r = await rig();
    r.guard.refusePage = "budget";
    const s = await r.start();
    const body = (await (await r.scan(s.lookup_id, ED1, [1, 2, 3, 4])).json()) as ScanResponse;
    expect(body.notices).toEqual(["budget_exhausted"]);
    const result = resultOf(body);
    expect(result.outcome).toBe("budget_exhausted");
    expect(result.message).not.toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
  });

  it("a page that cannot be fetched is reported as unchecked, not as absent", async () => {
    const r = await rig({ eds: { [ED1]: 1, [ED2]: 1 }, fetchScript: [{ fail: 404 }] });
    const s = await r.start();
    const body = (await (await r.scan(s.lookup_id, ED1, [1])).json()) as ScanResponse;
    expect(body.progress.eds[0].failed).toEqual([{ file: r.file(ED1, 1), status: "fetch_failed" }]);
    expect(r.model!.calls).toHaveLength(0);
  });
});

// ---------- handleRead ----------

describe("handleRead", () => {
  async function ready(opts: RigOptions = {}) {
    const r = await rig(opts);
    await seedHit(r);
    const s = await r.start();
    const scanned = (await (await r.scan(s.lookup_id, ED1, [1, 2, 3, 4])).json()) as ScanResponse;
    return { r, s, scanned };
  }

  it("rejects a read before the scan has finished with a match, and a page outside the read plan, changing nothing", async () => {
    const r = await rig();
    const s = await r.start();
    const before = r.kv.writes.length;
    let res = await r.read(s.lookup_id, [r.file(ED1, 1)]);
    expect(res.status).toBe(400);
    expect(r.kv.writes).toHaveLength(before);

    const { r: r2, s: s2 } = await ready();
    const writes = r2.kv.writes.length;
    for (const files of [[r2.file(ED1, 2)], [r2.file(ED2, 1)], [], [r2.file(ED1, 1), r2.file(ED1, 1)]]) {
      res = await r2.read(s2.lookup_id, files);
      expect(res.status).toBe(400);
      expect((await res.json()).invalid_fields).toEqual(["pages"]);
    }
    res = await handleRead(jsonPost({ lookup_id: "B".repeat(22), pages: [r2.file(ED1, 1)] }), r2.deps);
    expect(res.status).toBe(400);
    expect(r2.kv.writes).toHaveLength(writes);
    expect(r2.model!.calls).toHaveLength(0);
    expect(r2.fetcher.calls).toBe(0);
  });

  it("reads the Page once, returns only the persons on the matched lines with valid Evidence, and a repeat is free", async () => {
    const { r, s, scanned } = await ready();
    const page = scanned.read_plan![0];
    const res = await r.read(s.lookup_id, [page]);
    expect(res.status).toBe(200);
    noStoreJson(res);
    const body = (await res.json()) as ReadResponse;
    expect(body.remaining).toEqual([]);
    expect(body.notices).toEqual([]);
    expect(readCalls(r)).toHaveLength(1);
    expect(r.model!.calls).toHaveLength(2); // the household read and the header read (task 5.15)
    const top = cropBox(PAGE_W, PAGE_H, BOX_TOP);
    expect([readCalls(r)[0].imageWidth, readCalls(r)[0].imageHeight]).toEqual([top.width, top.height]);

    const seg = resultOf(body).matches[0].segments[0];
    expect(seg.status).toBe("read");
    expect(seg.persons.map((p) => [p.person.line, p.person.surname, p.person.given_name])).toEqual([
      [1, "Quigley", "Richard"],
      [2, "Quigley", "Mary"], // a ditto surname, filled from line 1
    ]);
    for (const p of seg.persons) {
      expect(validEvidence(p.evidence)).toBe(true);
      expect(p.evidence).toMatchObject({ ed: ED1, file: page, line: p.person.line });
      expect(p.evidence.line_crop_url).toBe(`/api/reader/line/${ED1}/${encodeURIComponent(page)}/${p.person.line}?g=${GEOMETRY_VERSION}`);
    }
    expect(resultOf(body).report_link).toBeDefined();

    const again = (await (await r.read(s.lookup_id, [page])).json()) as ReadResponse;
    expect(r.model!.calls).toHaveLength(2);
    expect(r.fetcher.calls).toBe(1);
    expect(again.result).toEqual(body.result);
  });

  it("omits a suppressed person, lists only the line number, and filters a cached reading too", async () => {
    const r0 = await rig();
    const page = r0.file(ED1, 1);
    const { r, s } = await ready({ suppressed: [suppressionKey(ED1, page, 2)] });
    const body = (await (await r.read(s.lookup_id, [page])).json()) as ReadResponse;
    const seg = resultOf(body).matches[0].segments[0];
    expect(seg.persons.map((p) => p.person.line)).toEqual([1]);
    expect(seg.suppressed_lines).toEqual([2]);
    expect(JSON.stringify(body)).not.toContain("Mary");
    // The reading is now cached with both persons; a repeat still filters line 2 at assembly.
    const again = (await (await r.read(s.lookup_id, [page])).json()) as ReadResponse;
    expect(readCalls(r)).toHaveLength(1);
    expect(JSON.stringify(again)).not.toContain("Mary");
    expect(resultOf(again).matches[0].segments[0].suppressed_lines).toEqual([2]);
  });

  it("a read that fails twice is `read_failed`, caches nothing, and is not offered again", async () => {
    const { r, s, scanned } = await ready({ model: [{ error: "api" }] });
    const page = scanned.read_plan![0];
    const body = (await (await r.read(s.lookup_id, [page])).json()) as ReadResponse;
    expect(readCalls(r)).toHaveLength(2);
    const seg = resultOf(body).matches[0].segments[0];
    expect(seg.status).toBe("read_failed");
    expect(seg.persons).toEqual([]);
    expect(body.remaining).toEqual([]);
    expect(await r.cache.getReading({ ed: ED1, file: page })).toBeNull();
  });

  it("with no model client, serves nothing new and reports `reader_unavailable` with nothing left to ask for", async () => {
    const { r, s, scanned } = await ready({ model: null });
    const body = (await (await r.read(s.lookup_id, [scanned.read_plan![0]])).json()) as ReadResponse;
    expect(body.notices).toEqual(["reader_unavailable"]);
    expect(body.remaining).toEqual([]);
    expect(resultOf(body).matches[0].segments[0].persons).toEqual([]);
    expect(r.fetcher.calls).toBe(0);
  });
});

// ---------- handleLineCrop ----------

describe("handleLineCrop", () => {
  const PARAMS = (r: Rig, line: string | number = 3) => ({ ed: ED1, file: r.file(ED1, 1), line: String(line) });

  const withG = (g: string | null | undefined): Request =>
    new Request(`https://example.test/api/reader/line/x${g === undefined ? "" : `?g=${encodeURIComponent(g ?? "")}`}`);
  const CURRENT = withG(GEOMETRY_VERSION);

  it("returns a JPEG with 30-day caching headers for the current g, identical bytes on repeat, and makes no model call", async () => {
    const r = await rig();
    const a = await handleLineCrop(CURRENT, r.deps, PARAMS(r));
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("image/jpeg");
    expect(a.headers.get("cache-control")).toBe(LINE_CROP_CACHE_CONTROL);
    expect(a.headers.get("cache-control")).toMatch(/max-age=2592000/);
    const bytesA = new Uint8Array(await a.arrayBuffer());
    expect([...bytesA.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const b = await handleLineCrop(CURRENT, r.deps, PARAMS(r));
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(bytesA);
    expect(r.model!.calls).toHaveLength(0);
    expect(r.guard.admitted).toHaveLength(0);
    expect(r.fetcher.urls[0]).toBe(`${S3_PREFIX}1950census/${ED1}/${encodeURIComponent(r.file(ED1, 1))}`);
  });

  it("takes g from the params the route passes, or from the request URL when the params leave it out", async () => {
    const r = await rig();
    const fromParams = await handleLineCrop(get(), r.deps, { ...PARAMS(r), g: GEOMETRY_VERSION });
    expect(fromParams.headers.get("cache-control")).toBe(LINE_CROP_CACHE_CONTROL);
    const fromUrl = await handleLineCrop(CURRENT, r.deps, PARAMS(r));
    expect(fromUrl.headers.get("cache-control")).toBe(LINE_CROP_CACHE_CONTROL);
    // An explicit params.g wins over the URL.
    const stale = await handleLineCrop(CURRENT, r.deps, { ...PARAMS(r), g: "geo-old" });
    expect(stale.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the same bytes with no-store for a stale, different-case, empty or missing g, and never an error", async () => {
    const r = await rig();
    const ref = new Uint8Array(await (await handleLineCrop(CURRENT, r.deps, PARAMS(r))).arrayBuffer());
    const requests: [string, Request, string | null | undefined][] = [
      ["stale", withG("geo-2026-11-25a"), undefined],
      ["upper case", withG(GEOMETRY_VERSION.toUpperCase()), undefined],
      ["empty", withG(""), undefined],
      ["missing", withG(undefined), undefined],
      ["null from the route", get(), null],
      ["empty from the route", get(), ""],
      ["stale from the route", get(), "geo-2026-11-25a"],
    ];
    for (const [what, req, g] of requests) {
      const res = await handleLineCrop(req, r.deps, g === undefined ? PARAMS(r) : { ...PARAMS(r), g });
      expect(res.status, what).toBe(200);
      expect(res.headers.get("content-type"), what).toBe("image/jpeg");
      expect(res.headers.get("cache-control"), what).toBe("no-store");
      expect(new Uint8Array(await res.arrayBuffer()), what).toEqual(ref);
    }
  });

  it("makes one S3 request and one decode per request, and logs one line_geometry event with no model client", async () => {
    const r = await rig({ model: null });
    expect(r.deps.model).toBeNull();
    const spy = vi.spyOn(decodeSemaphore, "run");
    try {
      const res = await handleLineCrop(CURRENT, r.deps, PARAMS(r));
      expect(res.status).toBe(200);
      expect(r.fetcher.calls).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    const ev = r.events.filter((e) => e.code === "line_geometry");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ ed: ED1, file: r.file(ED1, 1), source: "calibrated", count: 0 });
    expect(typeof ev[0].ms).toBe("number");
    // Nothing stored: no Page_Geometry is read or written by the route.
    expect(r.kv.writes).toEqual([]);
  });

  it("asks S3 once with an 8 s timeout and no retry", async () => {
    const r = await rig({ fetchScript: [{ fail: 503 }] });
    const spy = vi.spyOn(AbortSignal, "timeout");
    const res = await handleLineCrop(get(), r.deps, PARAMS(r));
    expect(res.status).toBe(502);
    expect(spy).toHaveBeenCalledWith(8000);
    expect(r.fetcher.calls).toBe(1);
  });

  it("404 with no S3 request for a bad line, an unknown ED, an unknown page and a suppressed line, all with one body", async () => {
    const r0 = await rig();
    const r = await rig({ suppressed: [suppressionKey(ED1, r0.file(ED1, 1), 3)] });
    const cases = [
      PARAMS(r, "0"),
      PARAMS(r, "31"),
      PARAMS(r, "03"),
      PARAMS(r, "1.5"),
      PARAMS(r, "abc"),
      PARAMS(r, ""),
      { ...PARAMS(r), ed: "99-9999" },
      { ...PARAMS(r), file: "nope.jpg" },
      { ...PARAMS(r), ed: ED2 }, // a real ED, but not this file
      PARAMS(r, 3), // suppressed
    ];
    const bodies = new Set<string>();
    for (const c of cases) {
      // 404 comes before the g check: the current, a stale and a missing g all give the same answer.
      for (const req of [CURRENT, withG("geo-old"), withG(undefined)]) {
        const res = await handleLineCrop(req, r.deps, c);
        expect(res.status).toBe(404);
        expect(res.headers.get("cache-control")).toBe("no-store");
        bodies.add(await res.text());
      }
    }
    expect(bodies.size).toBe(1);
    expect(r.fetcher.calls).toBe(0);
    expect(r.model!.calls).toHaveLength(0);
    // The suppression applies to that line only.
    expect((await handleLineCrop(CURRENT, r.deps, PARAMS(r, 4))).status).toBe(200);
    expect(r.fetcher.calls).toBe(1);
  });

  it("accepts lines 1 and 30", async () => {
    const r = await rig();
    expect((await handleLineCrop(get(), r.deps, PARAMS(r, 1))).status).toBe(200);
    expect((await handleLineCrop(get(), r.deps, PARAMS(r, 30))).status).toBe(200);
  });

  it("502 `source_unavailable` with no-store after a failed fetch or an undecodable image, so a later request can retry", async () => {
    const steps: FetchStep[] = [
      { fail: "timeout" },
      { fail: "network" },
      { fail: 500 },
      { fail: 404 },
      { body: new Uint8Array([1, 2, 3]) },
    ];
    for (const step of steps) {
      const r = await rig({ fetchScript: [step] });
      const res = await handleLineCrop(CURRENT, r.deps, PARAMS(r));
      expect(res.status).toBe(502);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("cache-control")).not.toContain("2592000");
      expect(r.kv.writes).toEqual([]);
      expect(r.events.some((e) => e.code === "line_geometry")).toBe(false);
      expect((await res.json()).error).toBe("source_unavailable");
      expect(r.fetcher.calls).toBe(1);
      expect(r.model!.calls).toHaveLength(0);
    }
  });

  it("503 when the Page_Index or the Suppression_List cannot be loaded: nothing is served unchecked", async () => {
    const down = () => Promise.reject(new Error("down"));
    const a = await rig({ pageIndex: down });
    const resA = await handleLineCrop(get(), a.deps, PARAMS(a, 1));
    expect(resA.status).toBe(503);
    expect(resA.headers.get("cache-control")).toBe("no-store");
    const b = await rig({ suppressions: down });
    const resB = await handleLineCrop(get(), b.deps, PARAMS(b, 1));
    expect(resB.status).toBe(503);
    expect(b.fetcher.calls).toBe(0);
  });
});

// ---------- errors and logs ----------

describe("error bodies and logs", () => {
  it("an unexpected error is a 500 `internal` with a fixed message; the error text reaches no body and no log", async () => {
    const r = await rig();
    await seedHit(r);
    const s = await r.start();
    r.deps.createGuard = () => {
      throw new Error("boom Quigley 145 W 61st St sk-ant-secret");
    };
    await r.putScan(ED1, 1, [entry(1, "200")]); // keep page 1 cached; the others need the guard
    const res = await r.scan(s.lookup_id, ED1, [2, 3]);
    expect(res.status).toBe(500);
    noStoreJson(res);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "internal", message: "Something went wrong. Please try again." });
    const logs = r.events.map(formatLogEvent).join("\n");
    expect(logs).toContain("internal_error");
    for (const forbidden of ["boom", "Quigley", "W 61", "sk-ant"]) {
      expect(text).not.toContain(forbidden);
      expect(logs).not.toContain(forbidden);
    }
  });

  it("a throwing log sink does not change the response", async () => {
    const r = await rig();
    r.deps.log = {
      event() {
        throw new Error("sink down");
      },
    };
    const res = await handleLookup(jsonPost(REQUEST), r.deps);
    expect(res.status).toBe(200);
  });

  it("log events across a whole lookup hold no person value, house number or street", async () => {
    const r = await rig();
    await seedHit(r);
    const s = await r.start();
    const scanned = (await (await r.scan(s.lookup_id, ED1, [1, 2, 3, 4])).json()) as ScanResponse;
    await r.read(s.lookup_id, scanned.read_plan!);
    await handleLineCrop(get(), r.deps, { ed: ED1, file: r.file(ED1, 1), line: "1" });
    await handleLookup(jsonPost({ ...REQUEST, street: "Quigley Lane" }), r.deps);
    expect(r.events.length).toBeGreaterThan(3);
    const logs = r.events.map(formatLogEvent).join("\n");
    for (const forbidden of ["Quigley", "Richard", "W 61", "Painter", "Massachusetts", "Wife"]) {
      expect(logs).not.toContain(forbidden);
    }
    for (const e of r.events) {
      const allowed = ["code", "lookup_id", "ed", "file", "key", "source", "count", "ms", "cost_micro"];
      expect(Object.keys(e).every((k) => allowed.includes(k))).toBe(true);
    }
  });
});
