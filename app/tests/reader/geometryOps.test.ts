// Tests for app/src/lib/reader/geometryOps.ts and the read path around it (page-reader task 24.9).
// Requirements 8.1, 8.2, 8.9, 19.7, 19.8, 19.10-19.13, 19.16.
// Mocks only: MemoryKv, a mock fetcher and a mock model. No network, no model client. The money guard stays active.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createReaderCache, geometryKey, type PageRef } from "../../src/lib/reader/cache";
import { GEOMETRY_FETCH_TIMEOUT_MS, decodeGray, ensurePageGeometry } from "../../src/lib/reader/geometryOps";
import {
  handleLookup,
  handleRead,
  type ReaderDeps,
} from "../../src/lib/reader/handlers";
import {
  BOX_HEADER,
  BOX_STREET,
  BOX_STRIP,
  BOX_TOP,
  ImageDecodeError,
  cropBox,
  decodeSemaphore,
} from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import {
  GEOMETRY_VERSION,
  calibratedGeometry,
  computeGeometry,
  lineBoxPct,
  type GrayImage,
} from "../../src/lib/reader/lineGeometry";
import { formatLogEvent, type LogEvent } from "../../src/lib/reader/log";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { createAttemptLedger, createDeadline, lookupAttemptsKey } from "../../src/lib/reader/pageOps";
import { HEADER_PROMPT, READ_MODEL } from "../../src/lib/reader/prompts";
import type { LookupResult, LookupStarted, PageGeometry, PageScan, ReadResponse } from "../../src/lib/reader/types";
import { drawSyntheticPage } from "./helpers/syntheticPage";
import {
  FakeClock,
  SAMPLE_HEADER,
  createMockFetch,
  createMockModel,
  createRecordingGuard,
  entry,
  fullPerson,
  headerText,
  readText,
  smallPageJpeg,
  testPage,
  truncatedJpeg,
  type FetchStep,
  type ModelStep,
} from "./helpers/mocks";

// ---------- images ----------

/** A grayscale raster as a near-lossless JPEG, the way a census page arrives. */
async function grayJpeg(img: GrayImage): Promise<Uint8Array> {
  const buf = await sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 1 } })
    .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    .toBuffer();
  return new Uint8Array(buf);
}

let gridPage: GrayImage; // a synthetic schedule page that passes the Geometry_Confidence test
let gridJpeg: Uint8Array;
let blankJpeg: Uint8Array; // a uniform page: the Calibrated_Geometry

beforeAll(async () => {
  gridPage = drawSyntheticPage().image;
  gridJpeg = await grayJpeg(gridPage);
  blankJpeg = await smallPageJpeg();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

const bandsClose = (a: PageGeometry, b: PageGeometry): void => {
  expect(a.source).toBe(b.source);
  expect(a.bands).toHaveLength(30);
  a.bands.forEach((band, i) => {
    for (const k of ["left", "top", "right", "bottom"] as const) {
      // 0.001 percentage points = 0.00001 of the page
      expect(Math.abs(band[k] - b.bands[i][k])).toBeLessThan(1e-5);
    }
  });
};

// ---------- decodeGray ----------

describe("decodeGray", () => {
  it("returns one grayscale channel, row-major, at the size of the image", async () => {
    const img = await decodeGray(blankJpeg);
    expect(img.width).toBe(430);
    expect(img.height).toBe(490);
    expect(img.data).toBeInstanceOf(Uint8Array);
    expect(img.data.length).toBe(430 * 490);
  });

  it("drops an alpha channel, so a PNG with alpha is still one channel", async () => {
    const png = await sharp({ create: { width: 64, height: 48, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 0.5 } } })
      .png()
      .toBuffer();
    const img = await decodeGray(new Uint8Array(png));
    expect([img.width, img.height, img.data.length]).toEqual([64, 48, 64 * 48]);
  });

  it("throws ImageDecodeError for bytes that are not an image and for a truncated JPEG", async () => {
    await expect(decodeGray(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(ImageDecodeError);
    await expect(decodeGray(await truncatedJpeg())).rejects.toBeInstanceOf(ImageDecodeError);
  });

  it("runs inside the 4-decode semaphore", async () => {
    const runs = Array.from({ length: 7 }, () => decodeGray(blankJpeg));
    // `run` takes its slot synchronously: 4 slots are taken and 3 decodes wait.
    expect(decodeSemaphore.inUse).toBe(4);
    await Promise.all(runs);
    expect(decodeSemaphore.inUse).toBe(0);
  });

  it("a synthetic JPEG gives the same bands as the raster it was drawn from", async () => {
    const fromRaster = computeGeometry(gridPage);
    const fromJpeg = computeGeometry(await decodeGray(gridJpeg));
    expect(fromRaster.geometry.source).toBe("detected");
    expect(fromJpeg.geometry.source).toBe("detected");
    expect(fromJpeg.rules).toBe(fromRaster.rules);
    bandsClose(fromJpeg.geometry, fromRaster.geometry);
  });
});

// ---------- ensurePageGeometry, directly ----------

async function unitRig(image: Uint8Array, script: FetchStep[] | ((i: number, url: string) => FetchStep) = []) {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const events: LogEvent[] = [];
  const cache = createReaderCache(kv, { event: () => undefined });
  const fetcher = createMockFetch(clock, image, script);
  const attempts = createAttemptLedger(kv, "lookup-test");
  const page = testPage(1);
  const deps = { cache, fetch: fetcher.fetch, now: clock.now, log: { event: (e: LogEvent) => void events.push(e) } };
  return { clock, kv, cache, fetcher, attempts, page, deps, events, deadline: createDeadline(clock.now) };
}

describe("ensurePageGeometry", () => {
  it("a valid cached Page_Geometry makes 0 S3 requests and leaves the cached value alone", async () => {
    const r = await unitRig(gridJpeg);
    const cached = calibratedGeometry();
    await r.cache.putGeometry(r.page, cached);
    await ensurePageGeometry(r.page, r.deps, r.deadline, new Map());
    expect(r.fetcher.calls).toBe(0);
    expect(await r.cache.getGeometry(r.page)).toEqual(cached);
    expect(r.events).toEqual([]);
  });

  it("uses the bytes the read already fetched in this request: no S3 request, and stores `detected`", async () => {
    const r = await unitRig(blankJpeg);
    const memo = new Map([[r.page.file, Promise.resolve({ ok: true as const, bytes: gridJpeg, width: 2000, height: 2400 })]]);
    await ensurePageGeometry(r.page, r.deps, r.deadline, memo);
    expect(r.fetcher.calls).toBe(0);
    const stored = await r.cache.getGeometry(r.page);
    expect(stored?.source).toBe("detected");
    expect(stored?.version).toBe(GEOMETRY_VERSION);
    bandsClose(stored as PageGeometry, computeGeometry(gridPage).geometry);
  });

  it("with no memo entry makes one S3 attempt of 8 s with no retry, and stores `calibrated` for a page with no rules", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const r = await unitRig(blankJpeg);
    const memo = new Map();
    await ensurePageGeometry(r.page, r.deps, r.deadline, memo);
    expect(r.fetcher.calls).toBe(1);
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(GEOMETRY_FETCH_TIMEOUT_MS);
    expect(GEOMETRY_FETCH_TIMEOUT_MS).toBe(8000);
    expect((await r.cache.getGeometry(r.page))?.source).toBe("calibrated");
    expect(memo.size).toBe(0); // not put in the memo
    expect(await r.attempts.count("f", r.page.file)).toBe(0); // not in the attempt ledger
  });

  it("with no memo entry fetches a detectable page and stores `detected`", async () => {
    const r = await unitRig(gridJpeg);
    await ensurePageGeometry(r.page, r.deps, r.deadline);
    expect(r.fetcher.calls).toBe(1);
    expect((await r.cache.getGeometry(r.page))?.source).toBe("detected");
  });

  it("a memo entry that records a failed or skipped fetch means no geometry now, and no S3 request", async () => {
    for (const reason of ["fetch_failed", "deadline"] as const) {
      const r = await unitRig(gridJpeg);
      const memo = new Map([[r.page.file, Promise.resolve({ ok: false as const, reason })]]);
      await ensurePageGeometry(r.page, r.deps, r.deadline, memo);
      expect(r.fetcher.calls).toBe(0);
      expect(await r.cache.getGeometry(r.page)).toBeNull();
    }
  });

  it("makes no attempt once a new attempt may no longer start (35 s after the request began)", async () => {
    const r = await unitRig(gridJpeg);
    r.clock.advance(35_000);
    await ensurePageGeometry(r.page, r.deps, r.deadline);
    expect(r.fetcher.calls).toBe(0);
    expect(await r.cache.getGeometry(r.page)).toBeNull();
  });

  it("a failed, slow or undecodable fetch stores nothing, throws nothing and never retries", async () => {
    const cases: [string, FetchStep][] = [
      ["http 503", { fail: 503 }],
      ["http 404", { fail: 404 }],
      ["network error", { fail: "network" }],
      ["timeout", { fail: "timeout", latencyMs: 8000 }],
      ["not an image", { body: new Uint8Array([1, 2, 3]) }],
      ["truncated image", { body: await truncatedJpeg() }],
    ];
    for (const [name, step] of cases) {
      const r = await unitRig(gridJpeg, [step]);
      await expect(ensurePageGeometry(r.page, r.deps, r.deadline), name).resolves.toBeUndefined();
      expect(r.fetcher.calls, name).toBe(1);
      expect(await r.kv.get(geometryKey(r.page)), name).toBeNull();
      expect(await r.attempts.count("f", r.page.file), name).toBe(0);
      expect(r.events, name).toEqual([]);
    }
  });

  it("swallows a store that throws", async () => {
    const r = await unitRig(gridJpeg);
    const deps = {
      ...r.deps,
      cache: { ...r.cache, putGeometry: () => Promise.reject(new Error("store down")) },
    };
    await expect(ensurePageGeometry(r.page, deps, r.deadline)).resolves.toBeUndefined();
    const deps2 = { ...r.deps, cache: { ...r.cache, getGeometry: () => Promise.reject(new Error("store down")) } };
    await expect(ensurePageGeometry(r.page, deps2, r.deadline)).resolves.toBeUndefined();
  });

  it("an invalid cached value is a miss and is replaced by a computed one", async () => {
    const r = await unitRig(gridJpeg);
    await r.kv.set(geometryKey(r.page), JSON.stringify({ kind: "geometry", v: 1, version: GEOMETRY_VERSION, source: "guess", bands: [] }));
    await ensurePageGeometry(r.page, r.deps, r.deadline);
    expect(r.fetcher.calls).toBe(1);
    expect((await r.cache.getGeometry(r.page))?.source).toBe("detected");
  });

  it("logs one line_geometry event with only the whitelisted fields", async () => {
    const r = await unitRig(gridJpeg);
    await ensurePageGeometry(r.page, r.deps, r.deadline);
    expect(r.events).toHaveLength(1);
    const line = JSON.parse(formatLogEvent(r.events[0])) as Record<string, unknown>;
    expect(Object.keys(line).sort()).toEqual(["code", "count", "ed", "file", "ms", "source"]);
    expect(line).toMatchObject({ code: "line_geometry", ed: r.page.ed, file: r.page.file, source: "detected" });
    expect(line.count).toBe(computeGeometry(gridPage).rules);
    expect(typeof line.ms).toBe("number");
    // no field of the event can hold image bytes, a person value or an address
    expect(Object.keys(r.events[0]).sort()).toEqual(["code", "count", "ed", "file", "ms", "source"]);
  });

  it("logs 0 rules located for a page with no Rule_Profile, with source `calibrated`", async () => {
    const r = await unitRig(blankJpeg);
    await ensurePageGeometry(r.page, r.deps, r.deadline);
    expect(JSON.parse(formatLogEvent(r.events[0]))).toMatchObject({ code: "line_geometry", source: "calibrated", count: 0 });
  });
});

describe("the log line of a Line_Geometry computation", () => {
  it("keeps `source` to the two Geometry_Sources and drops anything else", () => {
    expect(JSON.parse(formatLogEvent({ code: "line_geometry", source: "detected" }))).toEqual({ code: "line_geometry", source: "detected" });
    const sneaky = { code: "line_geometry", source: "Quigley at 145 W 61 St" } as unknown as LogEvent;
    expect(JSON.parse(formatLogEvent(sneaky))).toEqual({ code: "line_geometry" });
  });
});

// ---------- handleRead ----------

const ED1 = "31-1450";
const ED2 = "31-1451";
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED1, ED2] };

function makeIndex(): PageIndex {
  const manhattan: Record<string, unknown> = {};
  for (const [ed, n] of Object.entries({ [ED1]: 4, [ED2]: 2 })) {
    const files = Array.from({ length: n + 1 }, (_, i) => `${ed}-${String(i + 1).padStart(4, "0")}.jpg`);
    manhattan[ed] = [{ folder: `1950census/${ed}`, prefix: "", files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
}

const jsonPost = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const defaultModel = (_i: number, req: { model: string; prompt?: string }): ModelStep =>
  req.prompt === HEADER_PROMPT
    ? { text: headerText(SAMPLE_HEADER), usage: { input: 1600, output: 80 } }
    : req.model === READ_MODEL
    ? {
        text: readText([
          { line: 1 },
          { line: 2, surname: "", surname_from_ditto: true, given_name: "Mary", relationship: "Wife", sex: "F" },
          { line: 3, surname: "Other", given_name: "Pat" },
        ]),
        usage: { input: 5550, output: 2000 },
      }
    : { text: JSON.stringify({ entries: [entry(1, "200")] }) };

interface ReadRigOptions {
  image?: Uint8Array;
  fetchScript?: FetchStep[];
  /** Put the Household_Reading and the Header_Reading of the Page in the cache first (the read is then a cache hit). */
  seedReadings?: boolean;
  /** Put this Page_Geometry in the cache first. */
  seedGeometry?: PageGeometry;
}

async function readRig(opts: ReadRigOptions = {}) {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const index = makeIndex();
  const fetcher = createMockFetch(clock, opts.image ?? gridJpeg, opts.fetchScript ?? []);
  const model = createMockModel(clock, defaultModel);
  const guard = createRecordingGuard();
  const events: LogEvent[] = [];
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => new Set<string>(),
    cache,
    store: kv,
    model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: (e) => void events.push(e) },
  };
  const file = (ed: string, n: number): string => index.pages("manhattan", ed)[n - 1].file;
  const ref: PageRef = { ed: ED1, file: file(ED1, 1) };

  // ED1: house 145 on page 1, a miss on pages 2 to 4 (the scan is finished with a Line_Match).
  await cache.putScan(ref, { v: 1, entries: [entry(1, "145"), entry(3, "147")] } satisfies PageScan);
  for (const n of [2, 3, 4]) await cache.putScan({ ed: ED1, file: file(ED1, n) }, { v: 1, entries: [entry(1, "200")] });
  if (opts.seedReadings) {
    await cache.putReading(ref, {
      v: 1,
      persons: [fullPerson({ line: 1 }), fullPerson({ line: 2, surname: "", surname_from_ditto: true, given_name: "Mary", relationship: "Wife", sex: "F" }), fullPerson({ line: 3, surname: "Other", given_name: "Pat" })],
    });
    await cache.putHeader(ref, { v: 1, date_started: "April 27", sheet_number: "3", enumerator_name: "Evelyn Quinn" });
  }
  if (opts.seedGeometry) await cache.putGeometry(ref, opts.seedGeometry);

  const started = (await (await handleLookup(jsonPost(REQUEST), deps)).json()) as LookupStarted;
  const read = async (): Promise<{ status: number; body: ReadResponse }> => {
    const res = await handleRead(jsonPost({ lookup_id: started.lookup_id, pages: [ref.file] }), deps);
    return { status: res.status, body: (await res.json()) as ReadResponse };
  };
  return {
    clock, kv, cache, fetcher, model, guard, events, deps, ref, read,
    lookupId: started.lookup_id,
    attempts: () => kv.hgetall(lookupAttemptsKey(started.lookup_id)),
  };
}

const persons = (r: LookupResult) => r.matches.flatMap((m) => m.segments.flatMap((s) => s.persons));
const statuses = (r: LookupResult) => r.matches.flatMap((m) => m.segments.map((s) => s.status));

describe("handleRead stores the Page_Geometry (Req 19.11)", () => {
  it("one S3 request per Page when the read fetched it: the read, the header and the geometry share it", async () => {
    const r = await readRig();
    const { status, body } = await r.read();
    expect(status).toBe(200);
    expect(r.fetcher.calls).toBe(1);
    expect(r.model.calls.map((c) => c.model === READ_MODEL)).toEqual(expect.arrayContaining([true]));
    expect(r.model.calls).toHaveLength(2); // one household call and one header call, none for the geometry
    expect(r.guard.admitted).toHaveLength(2);
    const stored = await r.cache.getGeometry(r.ref);
    expect(stored?.source).toBe("detected");
    expect(stored?.version).toBe(GEOMETRY_VERSION);

    const people = persons(body.result);
    expect(people.length).toBeGreaterThan(0);
    for (const p of people) {
      expect(p.evidence.geometry_source).toBe("detected");
      expect(p.evidence.line_box_pct).toEqual(lineBoxPct((stored as PageGeometry).bands[p.person.line - 1]));
      expect(p.evidence.line_crop_url.endsWith(`/${p.person.line}?g=${GEOMETRY_VERSION}`)).toBe(true);
    }
  });

  it("a fully cached request with a cached geometry makes 0 S3 requests and 0 model calls", async () => {
    const r = await readRig();
    await r.read(); // fills the cache
    const fetches = r.fetcher.calls;
    const calls = r.model.calls.length;
    const { status, body } = await r.read();
    expect(status).toBe(200);
    expect(r.fetcher.calls).toBe(fetches);
    expect(r.model.calls).toHaveLength(calls);
    expect(persons(body.result).every((p) => p.evidence.geometry_source === "detected")).toBe(true);
  });

  it("cached readings with no cached geometry make exactly one S3 request, no model call and $0, and store the geometry", async () => {
    const r = await readRig({ seedReadings: true });
    const before = await r.attempts();
    const { status, body } = await r.read();
    expect(status).toBe(200);
    expect(r.fetcher.calls).toBe(1);
    expect(r.model.calls).toHaveLength(0);
    expect(r.guard.pages).toHaveLength(0);
    expect(r.guard.admitted).toHaveLength(0);
    expect(r.guard.settled).toHaveLength(0);
    expect(await r.attempts()).toEqual(before); // not in the attempt ledger
    expect((await r.cache.getGeometry(r.ref))?.source).toBe("detected");
    expect(persons(body.result).length).toBeGreaterThan(0);
    expect(persons(body.result).every((p) => p.evidence.geometry_source === "detected")).toBe(true);
    // the next request needs no S3 request at all
    await r.read();
    expect(r.fetcher.calls).toBe(1);
  });

  it("stores `calibrated` too, and the Evidence of that Page says calibrated", async () => {
    const r = await readRig({ image: blankJpeg, seedReadings: true });
    const { body } = await r.read();
    expect(r.fetcher.calls).toBe(1);
    expect((await r.cache.getGeometry(r.ref))?.source).toBe("calibrated");
    const people = persons(body.result);
    expect(people.length).toBeGreaterThan(0);
    for (const p of people) {
      expect(p.evidence.geometry_source).toBe("calibrated");
      expect(p.evidence.line_box_pct).toEqual(lineBoxPct(calibratedGeometry().bands[p.person.line - 1]));
    }
  });

  it("logs one line_geometry event per computed Page, with only whitelisted fields", async () => {
    const r = await readRig({ seedReadings: true });
    await r.read();
    const geo = r.events.filter((e) => e.code === "line_geometry");
    expect(geo).toHaveLength(1);
    const line = JSON.parse(formatLogEvent(geo[0])) as Record<string, unknown>;
    expect(Object.keys(line).sort()).toEqual(["code", "count", "ed", "file", "ms", "source"]);
    expect(line).toMatchObject({ ed: ED1, file: r.ref.file, source: "detected" });
    for (const e of r.events) expect(JSON.stringify(e)).not.toMatch(/Quigley|Richard|W 61st|Painter/);
  });
});

describe("assembleResult reads the cache only (Req 19.12)", () => {
  it("a cached geometry gives Evidence from it with 0 S3 requests", async () => {
    const shifted = calibratedGeometry();
    const geometry: PageGeometry = {
      ...shifted,
      source: "detected",
      bands: shifted.bands.map((b) => ({ ...b, top: b.top + 0.004, bottom: b.bottom + 0.004 })),
    };
    const r = await readRig({ seedReadings: true, seedGeometry: geometry });
    const { body } = await r.read();
    expect(r.fetcher.calls).toBe(0);
    expect(r.model.calls).toHaveLength(0);
    const people = persons(body.result);
    expect(people.length).toBeGreaterThan(0);
    for (const p of people) {
      expect(p.evidence.geometry_source).toBe("detected");
      expect(p.evidence.line_box_pct).toEqual(lineBoxPct(geometry.bands[p.person.line - 1]));
    }
  });

  it("an invalid cached value, or one of another Geometry_Version, is a miss: calibrated Evidence", async () => {
    const good = calibratedGeometry();
    const invalids: [string, unknown][] = [
      ["another version", { kind: "geometry", v: 1, version: "geo-1999-01-01a", source: "detected", bands: good.bands }],
      ["unknown source", { kind: "geometry", v: 1, version: GEOMETRY_VERSION, source: "guess", bands: good.bands }],
      ["29 bands", { kind: "geometry", v: 1, version: GEOMETRY_VERSION, source: "detected", bands: good.bands.slice(0, 29) }],
    ];
    for (const [name, value] of invalids) {
      // no image can be fetched, so nothing can repair the value in this request
      const r = await readRig({ seedReadings: true, fetchScript: [{ fail: 503 }] });
      await r.kv.set(geometryKey(r.ref), JSON.stringify(value));
      const { status, body } = await r.read();
      expect(status, name).toBe(200);
      const people = persons(body.result);
      expect(people.length, name).toBeGreaterThan(0);
      for (const p of people) {
        expect(p.evidence.geometry_source, name).toBe("calibrated");
        expect(p.evidence.line_box_pct, name).toEqual(lineBoxPct(good.bands[p.person.line - 1]));
      }
    }
  });
});

describe("a geometry that cannot be obtained changes nothing else (Req 19.12)", () => {
  /** The same request with the Calibrated_Geometry already cached: the result to compare with. */
  async function control() {
    const r = await readRig({ seedReadings: true, seedGeometry: calibratedGeometry() });
    return r.read();
  }

  const failures: [string, () => Promise<FetchStep>][] = [
    ["a failed fetch", async () => ({ fail: 503 })],
    ["a refused fetch", async () => ({ fail: 404 })],
    ["a slow fetch", async () => ({ fail: "timeout", latencyMs: 8000 })],
    ["bytes that are not an image", async () => ({ body: new Uint8Array([1, 2, 3]) })],
    ["a truncated image", async () => ({ body: await truncatedJpeg() })],
  ];

  for (const [name, step] of failures) {
    it(`${name}: stores nothing and the result equals the one with a calibrated geometry`, async () => {
      const expected = await control();
      const r = await readRig({ seedReadings: true, fetchScript: [await step()] });
      const attemptsBefore = await r.attempts();
      const { status, body } = await r.read();
      expect(status).toBe(200);
      expect(r.fetcher.calls).toBe(1); // one attempt, no retry
      expect(r.model.calls).toHaveLength(0);
      expect(r.guard.admitted).toHaveLength(0);
      expect(await r.kv.get(geometryKey(r.ref))).toBeNull();
      expect(await r.attempts()).toEqual(attemptsBefore);
      // every Person_Record, the outcome, every Line_Status, and Evidence with `calibrated`
      expect(body.result).toEqual(expected.body.result);
      expect(body.remaining).toEqual(expected.body.remaining);
      expect(body.notices).toEqual(expected.body.notices);
      expect(body.result.outcome).toBe("found");
      expect(statuses(body.result)).toEqual(statuses(expected.body.result));
      const people = persons(body.result);
      expect(people.length).toBeGreaterThan(0);
      expect(people.every((p) => p.evidence.geometry_source === "calibrated")).toBe(true);
      expect(r.events.filter((e) => e.code === "line_geometry")).toEqual([]);
    });
  }

  it("a read whose own fetch failed twice adds no geometry fetch and leaves the page read_failed", async () => {
    const r = await readRig({ fetchScript: [{ fail: 503 }] });
    const { status, body } = await r.read();
    expect(status).toBe(200);
    // readPage and readHeader share one memo: 2 attempts in all, and the geometry takes none
    expect(r.fetcher.calls).toBe(2);
    expect(r.model.calls).toHaveLength(0);
    expect(await r.kv.get(geometryKey(r.ref))).toBeNull();
    expect(statuses(body.result)).toEqual(["read_failed"]);
    expect(persons(body.result)).toEqual([]);
  });
});

// ---------- Req 19.7: nothing else changes ----------

describe("the Household_Crop and the prompts are unchanged (Req 19.7)", () => {
  const crop = (W: number, H: number, box: readonly [number, number, number, number]) => {
    const g = cropBox(W, H, box);
    return [g.left, g.top, g.right, g.bottom, g.width, g.height];
  };

  it("BOX_TOP, BOX_STRIP, BOX_STREET and BOX_HEADER keep their values", () => {
    expect([...BOX_TOP]).toEqual([5, 17, 88, 52]);
    expect([...BOX_STRIP]).toEqual([5, 17, 13, 52]);
    expect([...BOX_STREET]).toEqual([7.4, 17, 1.9, 52]);
    expect([...BOX_HEADER]).toEqual([68, 3, 32, 11]);
  });

  it("they give the golden crop boxes (left, top, right, bottom, width, height) from pipeline/lib.py crop()", () => {
    // Written from lib.crop() (see tests/fixtures/crop_geometry_golden.json for the full strip and top tables).
    expect(crop(4300, 4900, BOX_STRIP)).toEqual([215, 833, 774, 3381, 559, 2548]);
    expect(crop(1000, 1000, BOX_STRIP)).toEqual([50, 170, 180, 690, 130, 520]);
    expect(crop(4300, 4900, BOX_TOP)).toEqual([215, 833, 3999, 3381, 2359, 1589]);
    expect(crop(1000, 1000, BOX_TOP)).toEqual([50, 170, 930, 690, 880, 520]);
    expect(crop(4300, 4900, BOX_STREET)).toEqual([318, 833, 399, 3381, 81, 2548]);
    expect(crop(1000, 1000, BOX_STREET)).toEqual([74, 170, 93, 690, 19, 520]);
    expect(crop(4300, 4900, BOX_HEADER)).toEqual([2924, 147, 4300, 686, 1376, 539]);
    expect(crop(1000, 1000, BOX_HEADER)).toEqual([680, 30, 1000, 140, 320, 110]);
  });

  it("the strip and top boxes of the golden table are the same constants", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const golden = JSON.parse(fs.readFileSync(path.resolve(here, "../../../tests/fixtures/crop_geometry_golden.json"), "utf8"));
    expect(golden.boxes).toEqual({ strip: [...BOX_STRIP], top: [...BOX_TOP] });
    expect(golden.street_box).toEqual([...BOX_STREET]);
  });

  it("the read and header entries of prompts.lock.json equal their committed values", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const lock = JSON.parse(fs.readFileSync(path.resolve(here, "../../src/lib/reader/prompts.lock.json"), "utf8"));
    expect(lock.read).toEqual({
      version: "read-2026-11-22a",
      sha256: "00452fa77d8ae44d9f2de74e09f036887de8a4128bee97f9d953b14112c4a307",
    });
    expect(lock.header).toEqual({
      version: "header-2026-11-23a",
      sha256: "1525b52db9eafe389e44b8728ce39e039745366d26530cafd01dcc40788e5201",
    });
  });
});
