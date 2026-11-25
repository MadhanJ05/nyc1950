// Suppression_List (page-reader task 10.1): the loader, person entries and header entries.
// **Validates: Requirements 8.7, 9.6, 9.7, 9.8, 18.18, 18.19**
//
// Mocks and fixtures only: a mock model that must stay unused (every reading and header is cached), a mock S3
// fetcher, MemoryKv and a fake clock. No network and no Claude call; the money guard stays active.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { calibratedGeometry } from "../../src/lib/reader/lineGeometry";
import { REPORT_LINK } from "../../src/lib/reader/config";
import {
  createSuppressionLoader,
  headerSuppressionKey,
  parseSuppressions,
  suppressionKey,
} from "../../src/lib/reader/evidence";
import {
  handleHeaderCrop,
  handleLineCrop,
  handleLookup,
  handleRead,
  handleScan,
  type ReaderDeps,
} from "../../src/lib/reader/handlers";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { ReaderUnavailableError, parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import type { LookupResult, LookupStarted, PageHeader, ReadResponse, ScanResponse } from "../../src/lib/reader/types";
import {
  FakeClock,
  createMockFetch,
  createMockModel,
  createRecordingGuard,
  entry,
  fullPerson,
  smallPageJpeg,
} from "./helpers/mocks";

const ED1 = "31-1450";
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED1] };
const HEADER: PageHeader = { v: 1, date_started: "April 27", sheet_number: "3", enumerator_name: "Evelyn Quinn" };

const doc = (entries: unknown[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ schema_version: 1, entries, ...extra });

// =====================================================================================================
// parseSuppressions and the loader
// =====================================================================================================

describe("parseSuppressions", () => {
  it("an empty list is an empty set", () => {
    expect(parseSuppressions(doc([])).size).toBe(0);
  });

  it("keeps person keys and header keys in one set, and ignores other fields of an entry", () => {
    const set = parseSuppressions(
      doc([
        { ed: ED1, file: "a.jpg", line: 3, note: "request 2027-01-05" },
        { ed: ED1, file: "a.jpg" },
        { ed: ED1, file: "b.jpg", line: 30 },
      ]),
    );
    expect([...set].sort()).toEqual([`${ED1}|a.jpg|3`, `${ED1}|a.jpg|header`, `${ED1}|b.jpg|30`].sort());
    expect(set.has(suppressionKey(ED1, "a.jpg", 3))).toBe(true);
    expect(set.has(headerSuppressionKey(ED1, "a.jpg"))).toBe(true);
    // A person entry hides no header, and a header entry hides no person.
    expect(set.has(headerSuppressionKey(ED1, "b.jpg"))).toBe(false);
    expect(set.has(suppressionKey(ED1, "a.jpg", 4))).toBe(false);
  });

  it("fails safe: anything it cannot read is ReaderUnavailableError, never an empty or partial set", () => {
    const bad: string[] = [
      "",
      "not json",
      "[]",
      "null",
      JSON.stringify({ entries: [] }),
      JSON.stringify({ schema_version: 2, entries: [] }),
      JSON.stringify({ schema_version: 1 }),
      JSON.stringify({ schema_version: 1, entries: {} }),
      doc(["x"]),
      doc([null]),
      doc([{ file: "a.jpg", line: 1 }]),
      doc([{ ed: ED1, line: 1 }]),
      doc([{ ed: 31, file: "a.jpg", line: 1 }]),
      doc([{ ed: "", file: "a.jpg", line: 1 }]),
      doc([{ ed: ED1, file: " a.jpg", line: 1 }]),
      doc([{ ed: ED1, file: "a|b.jpg", line: 1 }]),
      doc([{ ed: ED1, file: "a.jpg", line: 0 }]),
      doc([{ ed: ED1, file: "a.jpg", line: 31 }]),
      doc([{ ed: ED1, file: "a.jpg", line: 1.5 }]),
      doc([{ ed: ED1, file: "a.jpg", line: "3" }]),
      doc([{ ed: ED1, file: "a.jpg", line: null }]),
      // One good entry does not rescue a list with a bad one.
      doc([{ ed: ED1, file: "a.jpg", line: 1 }, { ed: ED1, line: 2 }]),
    ];
    for (const text of bad) {
      expect(() => parseSuppressions(text), text).toThrow(ReaderUnavailableError);
    }
  });

  it("an error names no entry value", () => {
    try {
      parseSuppressions(doc([{ ed: ED1, file: "SECRET-FILE.jpg", line: 99 }]));
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toMatch(/SECRET-FILE|99|31-1450/);
    }
  });

  it("the committed data/ref/suppressions.json parses (empty until a removal is requested)", async () => {
    const file = fileURLToPath(new URL("../../../data/ref/suppressions.json", import.meta.url));
    const text = await readFile(file, "utf8");
    expect(JSON.parse(text)).toEqual({ schema_version: 1, entries: [] });
    expect(parseSuppressions(text).size).toBe(0);
  });
});

describe("createSuppressionLoader", () => {
  it("reads the file once and returns the same set afterwards", async () => {
    let reads = 0;
    const load = createSuppressionLoader({
      path: "x.json",
      readFile: async () => {
        reads++;
        return doc([{ ed: ED1, file: "a.jpg", line: 2 }]);
      },
    });
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBe(b);
    expect(await load()).toBe(a);
    expect(reads).toBe(1);
    expect(a.has(suppressionKey(ED1, "a.jpg", 2))).toBe(true);
  });

  it("a missing or corrupt file rejects with ReaderUnavailableError, and the next call tries again", async () => {
    const steps: (string | Error)[] = [new Error("ENOENT: SECRET-PATH"), "{broken", doc([{ ed: ED1, file: "a.jpg" }])];
    let i = 0;
    const load = createSuppressionLoader({
      readFile: async () => {
        const s = steps[i++];
        if (s instanceof Error) throw s;
        return s;
      },
    });
    const first = await load().then(
      () => null,
      (e: unknown) => e,
    );
    expect(first).toBeInstanceOf(ReaderUnavailableError);
    expect((first as Error).message).not.toContain("SECRET-PATH");
    await expect(load()).rejects.toBeInstanceOf(ReaderUnavailableError);
    const ok = await load();
    expect(ok.has(headerSuppressionKey(ED1, "a.jpg"))).toBe(true);
    expect(i).toBe(3);
  });
});

// =====================================================================================================
// a lookup with cached scans, readings and a cached header
// =====================================================================================================

function makeIndex(): PageIndex {
  const files = Array.from({ length: 5 }, (_, i) => `${ED1}-${String(i + 1).padStart(4, "0")}.jpg`);
  return parsePageIndex(
    JSON.stringify({
      schema_version: 1,
      cities: { boston: {}, manhattan: { [ED1]: [{ folder: `1950census/${ED1}`, prefix: "", files }] } },
    }),
  );
}

/**
 * Page 1 holds house 145 twice: lines 1-2 (one run) and lines 5-6 (a second run), with 147 on line 3.
 * So Page 1 has two Line_Matches and therefore two segments. Its reading holds persons on lines 1, 2 and 5;
 * its header and its Page_Geometry are cached. Pages 2-4 are scanned misses. Everything is cached: the mock model must stay unused.
 */
async function makeWorld(suppressions: () => Promise<ReadonlySet<string>>) {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const index = makeIndex();
  const file = (n: number): string => index.pages("manhattan", ED1)[n - 1].file;
  const ref = (n: number) => ({ ed: ED1, file: file(n) });
  await cache.putScan(ref(1), {
    v: 1,
    entries: [entry(1, "145"), entry(3, "147"), entry(5, "145"), entry(6, "147")],
  });
  for (const n of [2, 3, 4]) await cache.putScan(ref(n), { v: 1, entries: [entry(1, "200")] });
  await cache.putReading(ref(1), {
    v: 1,
    persons: [
      fullPerson({ line: 1, surname: "Quigley", given_name: "Richard" }),
      fullPerson({ line: 2, surname: "Quigley", given_name: "Mary" }),
      fullPerson({ line: 5, surname: "Hartnett", given_name: "Agnes" }),
    ],
  });
  await cache.putHeader(ref(1), HEADER);
  await cache.putGeometry(ref(1), calibratedGeometry()); // cached too, so the read makes no S3 request (Req 19.11)

  const model = createMockModel(clock, [{ text: "should never be called" }]);
  const fetcher = createMockFetch(clock, await smallPageJpeg());
  const guard = createRecordingGuard();
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions,
    cache,
    store: kv,
    model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
  };
  return { deps, model, fetcher, file, ref };
}
type World = Awaited<ReturnType<typeof makeWorld>>;

const post = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const get = (): Request => new Request("https://example.test/api/reader/x");

/** lookup, scan, read: the client loop. Returns the final result and every response text. */
async function runLookup(w: World): Promise<{ result: LookupResult; texts: string[]; reads: ReadResponse[] }> {
  const texts: string[] = [];
  const startRes = await handleLookup(post(REQUEST), w.deps);
  texts.push(await startRes.clone().text());
  const started = (await startRes.json()) as LookupStarted;
  const scanRes = await handleScan(post({ lookup_id: started.lookup_id, pages: started.next!.pages }), w.deps);
  texts.push(await scanRes.clone().text());
  const scan = (await scanRes.json()) as ScanResponse;
  expect(scan.next).toBeNull();
  const readRes = await handleRead(post({ lookup_id: started.lookup_id, pages: scan.read_plan }), w.deps);
  expect(readRes.status).toBe(200);
  texts.push(await readRes.clone().text());
  const read = (await readRes.json()) as ReadResponse;
  return { result: read.result, texts, reads: [read] };
}

const segmentsOf = (r: LookupResult) => r.matches.flatMap((m) => m.segments);
const stripHeaders = (r: LookupResult): unknown => JSON.parse(JSON.stringify(r, (k, v) => (k === "header" ? undefined : v)));

describe("without suppressions", () => {
  it("two segments on Page 1, all three persons and the header shown, and no paid work", async () => {
    const w = await makeWorld(async () => new Set());
    const { result } = await runLookup(w);
    const segs = segmentsOf(result);
    expect(segs).toHaveLength(2);
    expect(segs.map((s) => s.persons.map((p) => p.person.line))).toEqual([[1, 2], [5]]);
    expect(segs.every((s) => s.header !== null && s.suppressed_lines.length === 0)).toBe(true);
    expect(w.model.calls).toHaveLength(0);
    expect(w.fetcher.calls).toBe(0);
  });
});

// =====================================================================================================
// person entries (Req 8.7, 9.6, 9.7, 9.8)
// =====================================================================================================

describe("person entries", () => {
  const personEntry = (w: World, line: number) => suppressionKey(ED1, w.file(1), line);

  it("hide a person from a cached reading and leave only the line number, with no leak in any response", async () => {
    // The key needs the file name, which is only known once the index exists: build it from the same naming.
    const file1 = `${ED1}-0002.jpg`;
    const w = await makeWorld(async () => new Set([suppressionKey(ED1, file1, 2)]));
    expect(w.file(1)).toBe(file1);
    const { result, texts } = await runLookup(w);
    const [first, second] = segmentsOf(result);
    expect(first.status).toBe("read");
    expect(first.persons.map((p) => p.person.line)).toEqual([1]);
    expect(first.suppressed_lines).toEqual([2]);
    expect(second.persons.map((p) => p.person.line)).toEqual([5]);
    expect(second.suppressed_lines).toEqual([]);
    for (const t of texts) {
      expect(t).not.toContain("Mary");
      expect(t).not.toContain(`/${file1}/2"`);
    }
    // Only the suppressed line number is left: the other persons and the report link are unchanged.
    expect(result.report_link).toBe(REPORT_LINK);
    expect(first.persons[0].person.given_name).toBe("Richard");
    expect(w.model.calls).toHaveLength(0);
  });

  it("a segment whose every person is suppressed is `suppressed`, with the line numbers only", async () => {
    const w = await makeWorld(async () => new Set([`${ED1}|${ED1}-0002.jpg|1`, `${ED1}|${ED1}-0002.jpg|2`]));
    const { result, texts } = await runLookup(w);
    const [first] = segmentsOf(result);
    expect(first).toMatchObject({ status: "suppressed", persons: [], suppressed_lines: [1, 2] });
    for (const t of texts) expect(t).not.toMatch(/Quigley|Richard|Mary/);
    expect(result.report_link).toBe(REPORT_LINK);
  });

  it("do not hide the header reading of the Page", async () => {
    const w = await makeWorld(async () => new Set([`${ED1}|${ED1}-0002.jpg|1`]));
    const { result } = await runLookup(w);
    expect(segmentsOf(result).every((s) => s.header !== null && s.header.enumerator_name === "Evelyn Quinn")).toBe(true);
  });

  it("withhold the Header_Crop of the Page when its geometry is not detected (experience Req 7.7, coordinator review)", async () => {
    const w = await makeWorld(async () => new Set([`${ED1}|${ED1}-0002.jpg|1`]));
    await runLookup(w);
    const calls = w.fetcher.calls;
    const res = await handleHeaderCrop(get(), w.deps, { ed: ED1, file: w.file(1) });
    expect(res.status).toBe(410);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(w.fetcher.calls).toBe(calls); // no S3 request for the crop
  });

  it("the Line_Crop route answers 404 for the suppressed line with no S3 request, and 200 for the others", async () => {
    const w = await makeWorld(async () => new Set([`${ED1}|${ED1}-0002.jpg|2`]));
    const res = await handleLineCrop(get(), w.deps, { ed: ED1, file: w.file(1), line: "2" });
    expect(res.status).toBe(404);
    expect(w.fetcher.calls).toBe(0);
    expect((await handleLineCrop(get(), w.deps, { ed: ED1, file: w.file(1), line: "1" })).status).toBe(200);
    expect(w.fetcher.calls).toBe(1);
    expect(personEntry(w, 2)).toBe(`${ED1}|${w.file(1)}|2`);
  });
});

// =====================================================================================================
// header entries (Req 18.18, 18.19)
// =====================================================================================================

describe("header entries", () => {
  const hidden = () => new Set([headerSuppressionKey(ED1, `${ED1}-0002.jpg`)]);

  it("give header null on every segment of the Page, cached header included, and change no person", async () => {
    const plain = await runLookup(await makeWorld(async () => new Set()));
    const w = await makeWorld(async () => hidden());
    const { result, texts } = await runLookup(w);
    const segs = segmentsOf(result);
    expect(segs).toHaveLength(2);
    expect(segs.every((s) => s.file === w.file(1) && s.header === null)).toBe(true);
    // The URL stays: the route answers 404 for it.
    expect(segs.every((s) => s.header_crop_url === `/api/reader/header/${ED1}/${encodeURIComponent(w.file(1))}`)).toBe(true);
    // Persons, suppressed_lines, statuses, notices and the rest equal the run without the entry.
    expect(stripHeaders(result)).toEqual(stripHeaders(plain.result));
    expect(segs.flatMap((s) => s.suppressed_lines)).toEqual([]);
    for (const t of texts) expect(t).not.toMatch(/Evelyn|April 27/);
    expect(w.model.calls).toHaveLength(0);
  });

  it("handleHeaderCrop answers 404 with no S3 request and no model call", async () => {
    const w = await makeWorld(async () => hidden());
    const res = await handleHeaderCrop(get(), w.deps, { ed: ED1, file: w.file(1) });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("not_found");
    expect(w.fetcher.calls).toBe(0);
    expect(w.model.calls).toHaveLength(0);
  });

  it("hide no person: the Line_Crop route still serves every line of the Page", async () => {
    const w = await makeWorld(async () => hidden());
    for (const line of ["1", "2", "5"]) {
      expect((await handleLineCrop(get(), w.deps, { ed: ED1, file: w.file(1), line })).status).toBe(200);
    }
  });

  it("hide only that Page: the header route still serves another Page", async () => {
    const w = await makeWorld(async () => hidden());
    expect((await handleHeaderCrop(get(), w.deps, { ed: ED1, file: w.file(2) })).status).toBe(200);
  });
});

// =====================================================================================================
// a Suppression_List that cannot be loaded serves nothing
// =====================================================================================================

describe("an unreadable Suppression_List", () => {
  const broken = () => Promise.reject(new ReaderUnavailableError("The Suppression_List file cannot be read."));

  it("makes the line, header and read routes answer 503 with no S3 request and no model call, and shows no person", async () => {
    const w = await makeWorld(broken);
    const line = await handleLineCrop(get(), w.deps, { ed: ED1, file: w.file(1), line: "1" });
    const head = await handleHeaderCrop(get(), w.deps, { ed: ED1, file: w.file(1) });
    expect([line.status, head.status]).toEqual([503, 503]);
    expect(w.fetcher.calls).toBe(0);

    const startRes = await handleLookup(post(REQUEST), w.deps);
    const started = (await startRes.json()) as LookupStarted;
    const scanRes = await handleScan(post({ lookup_id: started.lookup_id, pages: started.next!.pages }), w.deps);
    const scanText = await scanRes.text();
    expect(scanRes.status).toBe(503);
    expect(scanText).not.toMatch(/Quigley|Richard|Mary|Hartnett|Agnes|Evelyn/);

    const readRes = await handleRead(post({ lookup_id: started.lookup_id, pages: [w.file(1)] }), w.deps);
    const readText = await readRes.text();
    expect(readRes.status).toBe(503);
    expect(readText).not.toMatch(/Quigley|Richard|Mary|Hartnett|Agnes|Evelyn/);
    expect(w.fetcher.calls).toBe(0);
    expect(w.model.calls).toHaveLength(0);
  });
});
