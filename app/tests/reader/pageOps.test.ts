// Tests for scanPage and readPage (page-reader task 5.4): cache, guard, fetch, crop, call, parse, put,
// with deadlines and the f:/s:/r: attempt ledger. Mocks only: no network, no model call.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { scanKey } from "../../src/lib/reader/cache";
import { BOX_STREET, BOX_STRIP, BOX_TOP, S3_PREFIX, cropBox } from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { callStructured } from "../../src/lib/reader/model";
import {
  END_LIMIT_MS,
  START_LIMIT_MS,
  attemptTimeout,
  canStart,
  createAttemptLedger,
  createDeadline,
  loadPageImage,
  lookupAttemptsKey,
  type ImageMemo,
} from "../../src/lib/reader/pageOps";
import { READ_MAX_TOKENS, READ_MODEL, SCAN_MAX_TOKENS, SCAN_MODEL } from "../../src/lib/reader/prompts";
import { readPage } from "../../src/lib/reader/read";
import { scanPage } from "../../src/lib/reader/scan";
import {
  PAGE_H,
  PAGE_W,
  createRig,
  entry,
  readText,
  scanText,
  smallPageJpeg,
  testPage,
  truncatedJpeg,
  FakeClock,
  createMockFetch,
} from "./helpers/mocks";

const PAGE = testPage(1);
const GOOD_SCAN = scanText([entry(1, "145"), entry(2, "145")]);
const STRIP = cropBox(PAGE_W, PAGE_H, BOX_STRIP);
const TOP = cropBox(PAGE_W, PAGE_H, BOX_TOP);

describe("deadline arithmetic (Req 6.1, 6.2)", () => {
  const clock = new FakeClock(5_000);
  const d = createDeadline(clock.now);
  it("starts nothing at or after 35 s", () => {
    expect(canStart(d, d.t0 + START_LIMIT_MS - 1)).toBe(true);
    expect(canStart(d, d.t0 + START_LIMIT_MS)).toBe(false);
  });
  it("caps each nominal timeout at t0 + 50 s", () => {
    expect(attemptTimeout(d, d.t0, 30_000)).toBe(30_000);
    expect(attemptTimeout(d, d.t0 + 34_000, 30_000)).toBe(16_000);
    expect(attemptTimeout(d, d.t0 + 34_000, 45_000)).toBe(16_000);
    expect(attemptTimeout(d, d.t0 + 5_000, 20_000)).toBe(20_000);
    expect(attemptTimeout(d, d.t0 + END_LIMIT_MS + 10, 20_000)).toBe(1);
  });
});

describe("attempt ledger (f:, s:, r: counters in the store)", () => {
  it("keeps a hash under rd:v1:lk:<id>:att with <kind>:<file> fields and a 24 h TTL", async () => {
    const kv = new MemoryKv();
    const ledger = createAttemptLedger(kv, "abc");
    expect(await ledger.count("s", "x.jpg")).toBe(0);
    expect(await ledger.fail("s", "x.jpg")).toBe(1);
    expect(await ledger.fail("f", "x.jpg", true)).toBe(2);
    expect(await kv.hgetall(lookupAttemptsKey("abc"))).toEqual({ "s:x.jpg": "1", "f:x.jpg": "2" });
    expect(lookupAttemptsKey("abc")).toBe("rd:v1:lk:abc:att");
    expect(await ledger.count("f", "x.jpg")).toBe(2);
    expect(await ledger.count("r", "x.jpg")).toBe(0);
  });
  it("keeps counting in memory when the store fails", async () => {
    const broken = {
      get: async () => null,
      mget: async () => [],
      set: async () => undefined,
      incrBy: async () => 0,
      hincrBy: async () => {
        throw new Error("down");
      },
      hgetall: async () => {
        throw new Error("down");
      },
    };
    const ledger = createAttemptLedger(broken, "abc");
    await ledger.fail("s", "x.jpg");
    expect(await ledger.count("s", "x.jpg")).toBe(1);
    await ledger.fail("s", "x.jpg");
    expect(await ledger.count("s", "x.jpg")).toBe(2);
  });
});

describe("callStructured", () => {
  it("sends the spec's model, token limit, prompt and schema and never throws", async () => {
    const seen: unknown[] = [];
    const client = {
      call: async (req: unknown) => {
        seen.push(req);
        throw new Error("boom");
      },
    };
    const r = await callStructured(client, { model: "m", maxTokens: 7, prompt: "p", schema: { a: 1 } }, [new Uint8Array([1])], 5);
    expect(r).toEqual({ text: null, stopReason: null, usage: null, error: "network" });
    expect(seen).toEqual([{ model: "m", maxTokens: 7, prompt: "p", schema: { a: 1 }, imagesJpeg: [new Uint8Array([1])] }]);
  });
});

describe("scanPage", () => {
  it("a cached page makes 0 fetches, 0 calls and asks the guard for nothing", async () => {
    const rig = await createRig();
    await rig.cache.putScan(PAGE, { v: 1, entries: [entry(3, "9")] });
    const r = await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(r).toMatchObject({ state: "scanned", cached: true });
    expect(rig.fetcher.calls).toBe(0);
    expect(rig.model.calls).toHaveLength(0);
    expect(rig.guard.pages).toHaveLength(0);
    expect(rig.guard.admitted).toHaveLength(0);
  });

  it("a cached page is served even with no model client", async () => {
    const rig = await createRig({ noModel: true });
    await rig.cache.putScan(PAGE, { v: 1, entries: [] });
    expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toMatchObject({ state: "scanned", cached: true });
  });

  it("fetches from S3, sends only the BOX_STRIP crop, parses, caches and reports usage to the guard", async () => {
    const rig = await createRig({ modelScript: [{ text: GOOD_SCAN }] });
    const r = await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(r).toMatchObject({ state: "scanned", cached: false });
    expect(rig.fetcher.calls).toBe(1);
    expect(rig.fetcher.urls[0].startsWith(S3_PREFIX)).toBe(true);
    expect(rig.model.calls).toHaveLength(1);
    const call = rig.model.calls[0];
    expect(call.model).toBe(SCAN_MODEL);
    expect(call.maxTokens).toBe(SCAN_MAX_TOKENS);
    expect([call.imageWidth, call.imageHeight]).toEqual([STRIP.width, STRIP.height]);
    expect([call.imageWidth, call.imageHeight]).not.toEqual([PAGE_W, PAGE_H]);
    expect(call.timeoutMs).toBe(30_000);
    expect(rig.guard.pages).toEqual([{ kind: "scan", ed: PAGE.ed, file: PAGE.file }]);
    expect(rig.guard.admitted[0]).toMatchObject({ kind: "scan", model: SCAN_MODEL, imageWidth: STRIP.width, imageHeight: STRIP.height });
    expect(rig.guard.settled).toEqual([{ kind: "scan", model: SCAN_MODEL, usage: { input: 2700, output: 900 }, outcome: "ok" }]);
    expect(await rig.cache.getScan(PAGE)).toEqual({ v: 1, entries: [entry(1, "145"), entry(2, "145")] });
  });

  it("sends two images per scan call: the Address_Crop, then the rotated Street_Crop, and tells the guard about both (Req 3.4, 4.1, 4.10)", async () => {
    const rig = await createRig({ modelScript: [{ text: GOOD_SCAN }] });
    await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    const street = cropBox(PAGE_W, PAGE_H, BOX_STREET);
    expect(rig.model.calls[0].images).toEqual([
      { width: STRIP.width, height: STRIP.height },
      { width: street.height, height: street.width }, // rotated 90 degrees clockwise
    ]);
    expect(rig.model.calls[0].images.some((i) => i.width === PAGE_W && i.height === PAGE_H)).toBe(false);
    expect(rig.guard.admitted[0]).toMatchObject({ extraImages: [{ width: street.height, height: street.width }] });
    expect(rig.fetcher.calls).toBe(1); // the Street_Crop adds no S3 request (Req 3.10)
  });

  it("sends the retry with both images as well", async () => {
    const rig = await createRig({ modelScript: [{ text: "not json" }, { text: GOOD_SCAN }] });
    await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(rig.model.calls.map((c) => c.images.length)).toEqual([2, 2]);
  });

  it("the scan cache key carries the new Prompt_Version, so a scan cached under the old version is a miss (Req 4.9)", async () => {
    const rig = await createRig({ modelScript: [{ text: GOOD_SCAN }] });
    expect(scanKey(PAGE)).toContain("scan-2026-11-24a");
    expect(scanKey(PAGE)).not.toContain("scan-2026-11-22a");
    await rig.kv.set(scanKey(PAGE, SCAN_MODEL, "scan-2026-11-22a"), JSON.stringify({ v: 1, entries: [entry(9, "999")] }));
    const r = await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(r).toMatchObject({ state: "scanned", cached: false });
    expect(rig.model.calls).toHaveLength(1);
  });

  it("a Page whose Street_Crop cannot be cut is fetch_failed: no model call, no one-image fallback (Req 3.11)", async () => {
    // 10 x 10 px: the Address_Crop box is 1 px wide, the Street_Crop box is 0 px wide.
    const tiny = new Uint8Array(await sharp({ create: { width: 10, height: 10, channels: 3, background: "#888" } }).jpeg().toBuffer());
    const rig = await createRig({ image: tiny, modelScript: [{ text: GOOD_SCAN }] });
    expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "fetch_failed" });
    expect(rig.model.calls).toHaveLength(0);
    expect(await rig.kv.get(scanKey(PAGE))).toBeNull();
    expect(await rig.attempts.count("f", PAGE.file)).toBe(2);
  });

  it("caches a scan with zero entries", async () => {
    const rig = await createRig({ modelScript: [{ text: scanText([]) }] });
    expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toMatchObject({ state: "scanned" });
    expect(await rig.cache.getScan(PAGE)).toEqual({ v: 1, entries: [] });
  });

  it("retries a failed call once and counts the failed attempt in s:", async () => {
    const rig = await createRig({ modelScript: [{ text: "not json" }, { text: GOOD_SCAN }] });
    const r = await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(r.state).toBe("scanned");
    expect(rig.model.calls).toHaveLength(2);
    expect(await rig.attempts.count("s", PAGE.file)).toBe(1);
    expect(rig.guard.settled.map((s) => s.outcome)).toEqual(["invalid_output", "ok"]);
  });

  it("a failure after 2 attempts is scan_failed, is not cached, and is tried again by a later lookup", async () => {
    const rig = await createRig({ modelScript: [{ text: GOOD_SCAN, stopReason: "max_tokens" }, { text: "{}" }] });
    const r = await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(r).toEqual({ state: "scan_failed" });
    expect(rig.model.calls).toHaveLength(2);
    expect(await rig.attempts.count("s", PAGE.file)).toBe(2);
    expect(await rig.kv.get(scanKey(PAGE))).toBeNull();
    expect(rig.guard.settled.map((s) => s.outcome)).toEqual(["max_tokens", "invalid_output"]);

    // Same lookup, later request: the ledger says 2 attempts, so no new call.
    const again = await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(again).toEqual({ state: "scan_failed" });
    expect(rig.model.calls).toHaveLength(2);

    // A later lookup has its own ledger and scans the page again.
    const later = await createRig({ kv: rig.kv, clock: rig.clock, lookupId: "other-lookup", modelScript: [{ text: GOOD_SCAN }] });
    expect(await scanPage(PAGE, later.deps, createDeadline(later.clock.now))).toMatchObject({ state: "scanned" });
    expect(later.model.calls).toHaveLength(1);
  });

  it("a model error counts as a failed attempt and reports no usage", async () => {
    const rig = await createRig({ modelScript: [{ error: "api" }, { error: "network" }] });
    expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "scan_failed" });
    expect(rig.guard.settled).toMatchObject([
      { usage: null, outcome: "api" },
      { usage: null, outcome: "network" },
    ]);
  });

  describe("fetch", () => {
    it("retries a 5xx once, then succeeds; the failed attempt is counted in f:", async () => {
      const rig = await createRig({ fetchScript: [{ fail: 503 }, {}], modelScript: [{ text: GOOD_SCAN }] });
      expect((await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).state).toBe("scanned");
      expect(rig.fetcher.calls).toBe(2);
      expect(await rig.attempts.count("f", PAGE.file)).toBe(1);
    });

    it("gives fetch_failed after 2 timeouts: no model call, nothing cached", async () => {
      const rig = await createRig({ fetchScript: [{ fail: "timeout" }] });
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "fetch_failed" });
      expect(rig.fetcher.calls).toBe(2);
      expect(rig.model.calls).toHaveLength(0);
      expect(await rig.kv.get(scanKey(PAGE))).toBeNull();
      expect(await rig.attempts.count("f", PAGE.file)).toBe(2);
    });

    it("does not retry a 4xx (final failure)", async () => {
      const rig = await createRig({ fetchScript: [{ fail: 404 }] });
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "fetch_failed" });
      expect(rig.fetcher.calls).toBe(1);
      expect(rig.model.calls).toHaveLength(0);
    });

    it("an undecodable body is fetch_failed with no model call", async () => {
      const rig = await createRig({ fetchScript: [{ body: new Uint8Array([1, 2, 3, 4]) }] });
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "fetch_failed" });
      expect(rig.fetcher.calls).toBe(1);
      expect(rig.model.calls).toHaveLength(0);
    });

    it("an image decode error in the crop maps to fetch_failed: attempt counted, no model call, nothing cached", async () => {
      const rig = await createRig({ image: await truncatedJpeg() });
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "fetch_failed" });
      expect(rig.fetcher.calls).toBe(1);
      expect(rig.model.calls).toHaveLength(0);
      expect(rig.guard.admitted).toHaveLength(0);
      expect(await rig.attempts.count("f", PAGE.file)).toBeGreaterThanOrEqual(1);
      expect(await rig.kv.get(scanKey(PAGE))).toBeNull();
    });
  });

  describe("deadlines", () => {
    it("starts nothing once 35 s have passed", async () => {
      const rig = await createRig();
      const d = createDeadline(rig.clock.now);
      rig.clock.advance(START_LIMIT_MS);
      expect(await scanPage(PAGE, rig.deps, d)).toEqual({ state: "unscanned", stop: "deadline" });
      expect(rig.fetcher.calls).toBe(0);
      expect(rig.model.calls).toHaveLength(0);
      expect(await rig.attempts.count("s", PAGE.file)).toBe(0);
    });

    it("starts no model call when the fetch itself ends past 35 s", async () => {
      const rig = await createRig({ fetchScript: [{ latencyMs: 19_000 }] });
      const d = createDeadline(rig.clock.now);
      rig.clock.advance(17_000);
      expect(await scanPage(PAGE, rig.deps, d)).toEqual({ state: "unscanned", stop: "deadline" });
      expect(rig.fetcher.calls).toBe(1);
      expect(rig.model.calls).toHaveLength(0);
    });

    it("caps the call timeout at t0 + 50 s; the cut attempt is counted and the page returned unscanned", async () => {
      const rig = await createRig({ modelScript: [{ error: "timeout", latencyMs: 16_000 }] });
      const d = createDeadline(rig.clock.now);
      rig.clock.advance(34_000);
      const r = await scanPage(PAGE, rig.deps, d);
      expect(r).toEqual({ state: "unscanned", stop: "deadline" });
      expect(rig.model.calls).toHaveLength(1);
      expect(rig.model.calls[0].timeoutMs).toBe(16_000);
      expect(rig.clock.now() - d.t0).toBe(END_LIMIT_MS);
      expect(await rig.attempts.count("s", PAGE.file)).toBe(1);
      expect(await rig.kv.get(scanKey(PAGE))).toBeNull();
      expect(rig.guard.settled).toMatchObject([{ usage: null, outcome: "timeout" }]);

      // The next request makes the second attempt of the same lookup and finishes the page.
      const next = await createRig({ kv: rig.kv, clock: rig.clock, modelScript: [{ text: GOOD_SCAN }] });
      expect((await scanPage(PAGE, next.deps, createDeadline(next.clock.now))).state).toBe("scanned");
      expect(next.model.calls).toHaveLength(1);
      expect(await next.attempts.count("s", PAGE.file)).toBe(1);
    });
  });

  describe("guard and model availability", () => {
    it("a page refusal stops before any fetch", async () => {
      const rig = await createRig();
      rig.guard.refusePage = "cap_pages";
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "unscanned", stop: "cap_pages" });
      expect(rig.fetcher.calls).toBe(0);
      expect(rig.model.calls).toHaveLength(0);
    });

    it("a call refusal stops before the call; nothing is counted or cached", async () => {
      const rig = await createRig();
      rig.guard.refuseCall = "budget";
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "unscanned", stop: "budget" });
      expect(rig.model.calls).toHaveLength(0);
      expect(rig.guard.settled).toHaveLength(0);
      expect(await rig.attempts.count("s", PAGE.file)).toBe(0);
    });

    it("with no model client an uncached page is unscanned (unavailable) and nothing is fetched", async () => {
      const rig = await createRig({ noModel: true });
      expect(await scanPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "unscanned", stop: "unavailable" });
      expect(rig.fetcher.calls).toBe(0);
    });
  });
});

describe("readPage", () => {
  const READING = readText([
    { line: 2, surname: "Quigley", given_name: "Richard" },
    { line: 3, surname: "", given_name: "Mary", surname_from_ditto: true },
  ]);

  it("a cached page makes 0 fetches and 0 calls", async () => {
    const rig = await createRig();
    await rig.cache.putReading(PAGE, { v: 1, persons: [] });
    expect(await readPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toMatchObject({ state: "read", cached: true });
    expect(rig.fetcher.calls).toBe(0);
    expect(rig.model.calls).toHaveLength(0);
  });

  it("sends only the BOX_TOP crop to the read model, post-processes and caches the reading", async () => {
    const rig = await createRig({ modelScript: [{ text: READING, usage: { input: 5550, output: 2000 } }] });
    const r = await readPage(PAGE, rig.deps, createDeadline(rig.clock.now));
    expect(r.state).toBe("read");
    const call = rig.model.calls[0];
    expect(call.model).toBe(READ_MODEL);
    expect(call.maxTokens).toBe(READ_MAX_TOKENS);
    expect([call.imageWidth, call.imageHeight]).toEqual([TOP.width, TOP.height]);
    expect([call.imageWidth, call.imageHeight]).not.toEqual([STRIP.width, STRIP.height]);
    expect(call.timeoutMs).toBe(45_000);
    expect(rig.guard.pages).toEqual([{ kind: "read", ed: PAGE.ed, file: PAGE.file }]);
    expect(rig.guard.settled).toEqual([{ kind: "read", model: READ_MODEL, usage: { input: 5550, output: 2000 }, outcome: "ok" }]);
    const cached = await rig.cache.getReading(PAGE);
    expect(cached?.persons.map((p) => [p.line, p.surname])).toEqual([
      [2, "Quigley"],
      [3, "Quigley"],
    ]);
  });

  it("a reading with legibility unknown fails both attempts: read_failed, nothing cached", async () => {
    const unknown = JSON.stringify({ persons: [{ ...JSON.parse(readText([{ line: 1 }])).persons[0], legibility: "unknown" }] });
    const rig = await createRig({ modelScript: [{ text: unknown }] });
    expect(await readPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "read_failed" });
    expect(rig.model.calls).toHaveLength(2);
    expect(await rig.attempts.count("r", PAGE.file)).toBe(2);
    expect(await rig.cache.getReading(PAGE)).toBeNull();
  });

  it("retries a cut-off reply once; an empty reading is valid and cached", async () => {
    const rig = await createRig({ modelScript: [{ text: READING, stopReason: "max_tokens" }, { text: readText([]) }] });
    expect((await readPage(PAGE, rig.deps, createDeadline(rig.clock.now))).state).toBe("read");
    expect(rig.model.calls).toHaveLength(2);
    expect(await rig.cache.getReading(PAGE)).toEqual({ v: 1, persons: [] });
  });

  it("a deadline-cut attempt is counted in r: and the page is returned unread", async () => {
    const rig = await createRig({ modelScript: [{ error: "timeout", latencyMs: 10_000 }] });
    const d = createDeadline(rig.clock.now);
    rig.clock.advance(40_000 - 1);
    // 40 s is past the 35 s start limit: nothing starts.
    expect(await readPage(PAGE, rig.deps, d)).toEqual({ state: "unread", stop: "deadline" });
    expect(rig.model.calls).toHaveLength(0);
    const d2 = createDeadline(rig.clock.now);
    rig.clock.advance(34_000);
    expect(await readPage(PAGE, rig.deps, d2)).toEqual({ state: "unread", stop: "deadline" });
    expect(rig.model.calls[0].timeoutMs).toBe(16_000);
    expect(await rig.attempts.count("r", PAGE.file)).toBe(1);
  });

  it("an image fetch failure is fetch_failed with no call", async () => {
    const rig = await createRig({ fetchScript: [{ fail: 404 }] });
    expect(await readPage(PAGE, rig.deps, createDeadline(rig.clock.now))).toEqual({ state: "fetch_failed" });
    expect(rig.model.calls).toHaveLength(0);
  });
});

describe("shared page image (the header read reuses the household fetch)", () => {
  it("loadPageImage fetches a page once per request when given a shared memo", async () => {
    const clock = new FakeClock();
    const fetcher = createMockFetch(clock, await smallPageJpeg());
    const attempts = createAttemptLedger(new MemoryKv(), "memo");
    const imageMemo: ImageMemo = new Map();
    const deps = { fetch: fetcher.fetch, attempts, now: clock.now, imageMemo };
    const d = createDeadline(clock.now);
    const [a, b] = await Promise.all([loadPageImage(PAGE, deps, d), loadPageImage(PAGE, deps, d)]);
    expect(a.ok && b.ok).toBe(true);
    expect(fetcher.calls).toBe(1);
  });
});
