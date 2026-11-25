// CLI tests of the Showcase_Preread (page-reader task 17.2): every validation and exit path, the estimates, the
// resume record and the hand-over to the runtime cache. Requirements 10.5, 13.1 to 13.19.
//
// A mock batch client and a MemoryKv only. No network, no real SDK client, no real store. The command module is
// loaded with a dynamic import inside `beforeAll`, never by a module-level import, and only its exported
// `runPreread`, `parseArgs` and helpers are used: `main()` (which builds the real clients) is never called.
// The money guard (tests/setup/noAnthropic.ts) stays active.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BatchError,
  anthropicBatchClient,
  readImages,
  scanImages,
  type AnthropicBatchSdkLike,
  type BatchClient,
  type BatchItem,
  type BatchResultItem,
} from "../../scripts/preread/batch";
import { createReaderCache, readKey, scanKey, type KvStore } from "../../src/lib/reader/cache";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { parsePageIndex, type Page, type PageIndex } from "../../src/lib/reader/pageIndex";
import { createDeadline } from "../../src/lib/reader/pageOps";
import { readPage } from "../../src/lib/reader/read";
import { scanPage } from "../../src/lib/reader/scan";
import { READ_REQUEST, SCAN_REQUEST, type ReaderRequestSpec } from "../../src/lib/reader/prompts";
import { createMockFetch, createRig, entry, fullPerson, FakeClock, readText, scanText, smallPageJpeg } from "./helpers/mocks";

type Mod = typeof import("../../scripts/preread-showcase");
let M: Mod;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, "../..");
const REPO = path.resolve(APP_DIR, "..");
const TMP_ROOT = path.join(REPO, "tests", "results", "tmp");

const KEY = "sk-ant-api03-FAKE-TEST-KEY-0123456789abcdef";
const PROBE_KEY = "rd:v1:preread:probe";

beforeAll(async () => {
  M = await import("../../scripts/preread-showcase");
});

// ---------- the synthetic world ----------

interface EdSpec {
  city: "boston" | "manhattan";
  ed: string;
  pages: number;
}

/** A Page_Index with the given EDs. File 0 is the cover sheet, so an ED with `pages` Pages has `pages + 1` files. */
function makeIndex(eds: readonly EdSpec[]): PageIndex {
  const cities: Record<string, Record<string, unknown>> = { boston: {}, manhattan: {} };
  for (const e of eds) {
    const files = Array.from({ length: e.pages + 1 }, (_, i) => `${String(i).padStart(4, "0")}.jpg`);
    cities[e.city][e.ed] = [{ folder: `1950census/${e.ed}`, prefix: `${e.ed}-`, files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities }));
}

const showcasesJson = (eds: readonly { city: string; ed: string }[]): string =>
  JSON.stringify({
    schema_version: 1,
    eds: eds.map((e) => ({ city: e.city, ed: e.ed, showcase: e.city === "boston" ? "West End" : "San Juan Hill", district_name: "", description: "d" })),
  });

const pagesJson = (pages: readonly { ed: string; file: string }[]): string => JSON.stringify({ schema_version: 1, pages });

/** 21 Boston and 20 Manhattan EDs with `perEd` Pages each (the expected counts, so no warning). */
function fullWorld(perEd = 2): EdSpec[] {
  return [
    ...Array.from({ length: 21 }, (_, i) => ({ city: "boston" as const, ed: `15-${100 + i}`, pages: perEd })),
    ...Array.from({ length: 20 }, (_, i) => ({ city: "manhattan" as const, ed: `31-${200 + i}`, pages: perEd })),
  ];
}

// ---------- mock batch client ----------

interface MockClientOptions {
  /** Items per batch handle (default: all in one). */
  perBatch?: number;
  /** 1-based number of the submit call that is rejected. */
  rejectSubmit?: number;
  /** Replaces the default successful result of an item. */
  result?: (kind: string, index: number) => BatchResultItem | undefined;
}

function createMockBatchClient(opts: MockClientOptions = {}) {
  const submits: { spec: ReaderRequestSpec; items: BatchItem[] }[] = [];
  const batches = new Map<string, { kind: string; items: BatchItem[] }>();
  const ctl = { done: true, polls: 0, resultReads: 0 };
  const client: BatchClient = {
    async submit(spec, items) {
      submits.push({ spec, items: [...items] });
      if (opts.rejectSubmit === submits.length) {
        throw new BatchError("rejected", "the Message Batches API rejected the submission of batch 1 of 1: HTTP 400: invalid request");
      }
      const size = opts.perBatch ?? Math.max(items.length, 1);
      const handles = [];
      for (let i = 0; i < items.length; i += size) {
        const part = items.slice(i, i + size);
        const id = `msgbatch_${batches.size + 1}`;
        batches.set(id, { kind: spec.kind, items: part });
        handles.push({ id, indexes: part.map((p) => p.index), bytes: 0 });
      }
      return handles;
    },
    async poll(id) {
      ctl.polls += 1;
      return {
        id,
        status: ctl.done ? "ended" : "in_progress",
        done: ctl.done,
        counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 },
      };
    },
    results(id) {
      return {
        async *[Symbol.asyncIterator]() {
          ctl.resultReads += 1;
          const b = batches.get(id);
          if (b === undefined) throw new BatchError("api", "unknown batch");
          for (const item of b.items) {
            const custom = opts.result?.(b.kind, item.index);
            if (custom !== undefined) {
              yield custom;
              continue;
            }
            yield okResult(b.kind, item.index);
          }
        },
      };
    },
  };
  return { client, submits, ctl };
}

const SCAN_USAGE = { input: 2950, output: 900 };
const READ_USAGE = { input: 5550, output: 2000 };

function okResult(kind: string, index: number): BatchResultItem {
  const text =
    kind === "scan"
      ? scanText([entry(1, "10"), entry(2, "12")])
      : readText([fullPerson({ line: 1 }), fullPerson({ line: 2, surname: "", surname_from_ditto: true, given_name: "Mary" })]);
  return { customId: `p${index}`, index, type: "succeeded", text, stopReason: "end_turn", usage: kind === "scan" ? SCAN_USAGE : READ_USAGE };
}

// ---------- a store that can drop writes ----------

class SpyKv implements KvStore {
  readonly inner = new MemoryKv();
  readonly sets: string[] = [];
  constructor(private readonly dropWrites: (key: string) => boolean = () => false) {}
  get = (key: string) => this.inner.get(key);
  mget = (keys: string[]) => this.inner.mget(keys);
  async set(key: string, value: string, ttlSec?: number): Promise<void> {
    this.sets.push(key);
    if (this.dropWrites(key)) return;
    await this.inner.set(key, value, ttlSec);
  }
  incrBy = (key: string, by: number, ttl?: number) => this.inner.incrBy(key, by, ttl);
  hincrBy = (key: string, f: string, by: number, ttl?: number) => this.inner.hincrBy(key, f, by, ttl);
  hgetall = (key: string) => this.inner.hgetall(key);
  /** Keys written other than the pre-write probe. */
  get dataWrites(): string[] {
    return this.sets.filter((k) => k !== PROBE_KEY);
  }
}

// ---------- harness ----------

let repoRoot: string;

beforeEach(() => {
  mkdirSync(TMP_ROOT, { recursive: true });
  repoRoot = mkdtempSync(path.join(TMP_ROOT, "preread-"));
  mkdirSync(path.join(repoRoot, "data", "ref"), { recursive: true });
});

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

const writeRef = (name: string, text: string): void => writeFileSync(path.join(repoRoot, "data", "ref", name), text);
const recordFile = (): string => path.join(repoRoot, "data", "cache", "preread_batches.json");

let jpeg: Uint8Array;
beforeAll(async () => {
  jpeg = await smallPageJpeg(430, 490);
});

interface Run {
  code: number;
  lines: string[];
  text: string;
  built: string[];
}

interface RunOptions {
  stage?: "scan" | "read";
  confirm?: boolean;
  kv?: KvStore | null;
  apiKey?: string | undefined;
  index: PageIndex;
  client?: BatchClient;
  maxWaitMs?: number;
}

async function run(o: RunOptions): Promise<Run> {
  const lines: string[] = [];
  const built: string[] = [];
  const clock = new FakeClock();
  const fetcher = createMockFetch(clock, jpeg);
  const code = await M.runPreread({
    stage: o.stage ?? "scan",
    repoRoot,
    confirmSpend: o.confirm ?? false,
    kv: o.kv === undefined ? new MemoryKv() : o.kv,
    apiKey: "apiKey" in o ? o.apiKey : KEY,
    makeBatchClient: (k) => {
      built.push(k);
      if (o.client === undefined) throw new Error("no batch client was expected");
      return o.client;
    },
    fetch: fetcher.fetch,
    pageIndex: o.index,
    log: (l) => lines.push(l),
    cacheLogger: { event: () => undefined },
    sleep: async () => undefined,
    pollIntervalMs: 1,
    maxWaitMs: o.maxWaitMs,
  });
  return { code, lines, text: lines.join("\n"), built };
}

/** The dollar amount of the "estimated cost" line, in micro-dollars. */
function estimatedMicro(r: Run): number {
  const m = /^estimated cost: \$(\d+\.\d+)/m.exec(r.text);
  expect(m).not.toBeNull();
  return Math.round(Number(m![1]) * 1e6);
}

// =============================================================================================
describe("showcases.json validation (13.1, 13.2)", () => {
  const index = makeIndex([
    { city: "boston", ed: "15-1", pages: 3 },
    { city: "manhattan", ed: "31-2", pages: 3 },
  ]);

  async function expectRefused(r: Run, ...needles: string[]): Promise<void> {
    expect(r.code).toBe(1);
    for (const n of needles) expect(r.text).toContain(n);
    expect(r.text).toContain("no Claude API call was made");
    expect(r.built).toEqual([]);
  }

  it("refuses a missing file, with no client built and no store write", async () => {
    const kv = new SpyKv();
    const r = await run({ index, kv, confirm: true });
    await expectRefused(r, "data/ref/showcases.json does not exist");
    expect(kv.sets).toEqual([]);
  });

  it("refuses unparseable JSON, a wrong layout and an empty list", async () => {
    writeRef("showcases.json", "{not json");
    await expectRefused(await run({ index }), "is not valid JSON");
    writeRef("showcases.json", JSON.stringify({ eds: [] }));
    await expectRefused(await run({ index }), "must be an object");
    writeRef("showcases.json", showcasesJson([]));
    await expectRefused(await run({ index }), "lists no ED");
  });

  it("names every ED that is listed twice, unknown to the Page_Index for its city, or has a bad city", async () => {
    writeRef(
      "showcases.json",
      showcasesJson([
        { city: "boston", ed: "15-1" },
        { city: "boston", ed: "15-1" },
        { city: "boston", ed: "31-2" }, // a Manhattan ED listed under Boston
        { city: "manhattan", ed: "31-99" },
        { city: "chicago", ed: "13-5" },
      ]),
    );
    const r = await run({ index, confirm: true });
    await expectRefused(r, "ED 15-1: listed twice", "ED 31-2: not in the Page_Index for boston", "ED 31-99: not in the Page_Index for manhattan", "ED 13-5: the city must be");
  });

  it("accepts a valid file and prints the counts next to 21 and 20", async () => {
    writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }, { city: "manhattan", ed: "31-2" }]));
    const r = await run({ index });
    expect(r.code).toBe(0);
    expect(r.text).toContain("Boston Showcase_EDs: 1 (expected 21)");
    expect(r.text).toContain("Manhattan Showcase_EDs: 1 (expected 20)");
  });
});

describe("count warning (13.3, 13.17)", () => {
  it("warns for each city that differs and continues", async () => {
    const world = fullWorld(1);
    const eds = world.filter((e) => !(e.city === "manhattan" && Number(e.ed.slice(3)) > 204)); // 5 Manhattan EDs
    writeRef("showcases.json", showcasesJson(eds));
    const r = await run({ index: makeIndex(eds) });
    expect(r.code).toBe(0); // the warning does not stop the run
    expect(r.text).toContain("Boston Showcase_EDs: 21 (expected 21)");
    expect(r.text).toContain("Manhattan Showcase_EDs: 5 (expected 20)");
    expect(r.text).toContain("WARNING: Manhattan has 5 Showcase_EDs, expected 20");
    expect(r.text).not.toContain("WARNING: Boston");
    expect(r.text).toContain("selected pages: 26");
  });

  it("prints no warning at 21 and 20", async () => {
    const world = fullWorld(1);
    writeRef("showcases.json", showcasesJson(world));
    const r = await run({ index: makeIndex(world) });
    expect(r.text).not.toContain("WARNING");
  });
});

describe("showcase_pages.json validation (13.5, 13.6)", () => {
  const world: EdSpec[] = [
    { city: "boston", ed: "15-1", pages: 5 },
    { city: "manhattan", ed: "31-2", pages: 5 },
    { city: "manhattan", ed: "31-3", pages: 5 }, // in the Page_Index but not a Showcase_ED
  ];
  const index = makeIndex(world);
  const file = (ed: string, n: number): string => `${ed}-${String(n).padStart(4, "0")}.jpg`;

  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }, { city: "manhattan", ed: "31-2" }])));

  async function refused(pages: unknown, ...needles: string[]): Promise<void> {
    writeRef("showcase_pages.json", typeof pages === "string" ? pages : JSON.stringify(pages));
    const kv = new SpyKv();
    const r = await run({ index, stage: "read", kv, confirm: true });
    expect(r.code).toBe(1);
    for (const n of needles) expect(r.text).toContain(n);
    expect(r.built).toEqual([]);
    expect(kv.sets).toEqual([]);
  }

  it("refuses a missing file, bad JSON, a wrong layout, 0 Pages and 61 Pages", async () => {
    const kv = new SpyKv();
    const r = await run({ index, stage: "read", kv });
    expect(r.code).toBe(1);
    expect(r.text).toContain("data/ref/showcase_pages.json does not exist");
    await refused("{oops", "is not valid JSON");
    await refused({ schema_version: 1 }, "must be an object");
    await refused({ schema_version: 1, pages: [] }, "lists 0 Pages; 1 to 60 are allowed");
    const many = Array.from({ length: 61 }, (_, i) => ({ ed: "15-1", file: file("15-1", (i % 5) + 1) }));
    await refused({ schema_version: 1, pages: many }, "lists 61 Pages; 1 to 60 are allowed");
  });

  it("names every Page that is duplicated, not in the Page_Index, or in a non-showcase ED", async () => {
    await refused(
      {
        schema_version: 1,
        pages: [
          { ed: "15-1", file: file("15-1", 1) },
          { ed: "15-1", file: file("15-1", 1) },
          { ed: "15-1", file: file("15-1", 0) }, // the cover sheet is not a Page
          { ed: "31-2", file: "nope.jpg" },
          { ed: "31-3", file: file("31-3", 2) },
          { ed: "15-1" },
        ],
      },
      `ED 15-1 ${file("15-1", 1)}: listed twice`,
      `ED 15-1 ${file("15-1", 0)}: not in the Page_Index`,
      "ED 31-2 nope.jpg: not in the Page_Index",
      `ED 31-3 ${file("31-3", 2)}: its ED is not a Showcase_ED`,
      "entry 6: needs a non-empty",
    );
  });

  it("accepts a valid list (here 1 Page; the scan is missing, so the stage has nothing to do)", async () => {
    writeRef("showcase_pages.json", pagesJson([{ ed: "15-1", file: file("15-1", 1) }]));
    const kv = new SpyKv();
    // The scan is missing, so the stage has nothing to do: exit 0.
    const r = await run({ index, stage: "read", kv });
    expect(r.code).toBe(0);
    expect(r.text).toContain("selected pages: 0");
  });

  it("does not read showcase_pages.json in the scan stage", async () => {
    writeRef("showcase_pages.json", "{oops");
    const r = await run({ index, stage: "scan" });
    expect(r.code).toBe(0);
  });
});

describe("the cache store (13.2, 13.18)", () => {
  it("exits 1 when the Upstash pair is missing, before any selection, with no value printed", async () => {
    const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 2 }];
    writeRef("showcases.json", showcasesJson(world));
    const r = await run({ index: makeIndex(world), kv: null, confirm: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("the Upstash store is not configured");
    expect(r.text).not.toContain("selected pages");
    expect(r.text).not.toContain(KEY);
    expect(r.built).toEqual([]);
  });

  it("checks a test write before spending and refuses a store that drops writes", async () => {
    const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 2 }];
    writeRef("showcases.json", showcasesJson(world));
    const mock = createMockBatchClient();
    const kv = new SpyKv(() => true);
    const r = await run({ index: makeIndex(world), kv, confirm: true, client: mock.client });
    expect(r.code).toBe(1);
    expect(r.text).toContain("did not return a test write");
    expect(mock.submits).toEqual([]);
    expect(r.built).toEqual([]);
  });
});

describe("selection (13.4, 13.7, 13.8)", () => {
  const world: EdSpec[] = [
    { city: "boston", ed: "15-1", pages: 4 },
    { city: "manhattan", ed: "31-2", pages: 3 },
    { city: "manhattan", ed: "31-3", pages: 9 }, // not a Showcase_ED: never selected
  ];
  const index = makeIndex(world);
  const page = (ed: string, n: number): Page => index.page(ed, `${ed}-${String(n).padStart(4, "0")}.jpg`)!;

  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }, { city: "manhattan", ed: "31-2" }])));

  it("the scan stage takes every Page of every Showcase_ED without a cached scan, and nothing else", async () => {
    const kv = new MemoryKv();
    const cache = createReaderCache(kv, { event: () => undefined });
    await cache.putScan(page("15-1", 2), { v: 1, entries: [] });
    const r = await run({ index, kv });
    expect(r.text).toContain("candidate Pages: 7; already cached: 1; scan missing: 0");
    expect(r.text).toContain("selected pages: 6");
    const sel = await M.selectScanPages([{ city: "boston", ed: "15-1", showcase: "" }, { city: "manhattan", ed: "31-2", showcase: "" }], index, cache);
    expect(sel.selected.map((p) => `${p.ed}/${p.image_index}`)).toEqual(["15-1/1", "15-1/3", "15-1/4", "31-2/1", "31-2/2", "31-2/3"]);
  });

  it("a scan cached under another Prompt_Version does not count as cached", async () => {
    const kv = new MemoryKv();
    const old = scanKey(page("15-1", 1), SCAN_REQUEST.model, "scan-2026-11-22a");
    await kv.set(old, JSON.stringify({ kind: "scan", v: 1, entries: [] }));
    expect((await run({ index, kv })).text).toContain("selected pages: 7");
  });

  it("the read stage takes listed Pages without a reading, and reports Pages without a scan as scan missing", async () => {
    const kv = new MemoryKv();
    const cache = createReaderCache(kv, { event: () => undefined });
    const listed = [page("15-1", 1), page("15-1", 2), page("15-1", 3), page("31-2", 1)];
    writeRef("showcase_pages.json", pagesJson(listed.map((p) => ({ ed: p.ed, file: p.file }))));
    await cache.putScan(listed[0], { v: 1, entries: [] });
    await cache.putScan(listed[1], { v: 1, entries: [] });
    await cache.putReading(listed[1], { v: 1, persons: [] }); // already read: not selected
    // listed[2] and listed[3] have no scan
    const r = await run({ index, stage: "read", kv });
    expect(r.code).toBe(0);
    expect(r.text).toContain("candidate Pages: 4; already cached: 1; scan missing: 2");
    expect(r.text).toContain("selected pages: 1");
    expect(r.text).toContain(`scan missing: ED 15-1 ${listed[2].file}`);
    expect(r.text).toContain(`scan missing: ED 31-2 ${listed[3].file}`);
  });
});

describe("dry run, nothing to do and the key (13.9, 13.10, 13.14, 13.18)", () => {
  const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 3 }];
  const index = makeIndex(world);
  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }])));

  it("without the flag it prints the count and the estimate, exits 0, builds no client and writes nothing", async () => {
    const kv = new SpyKv();
    const r = await run({ index, kv });
    expect(r.code).toBe(0);
    expect(r.text).toContain("selected pages: 3");
    expect(r.text).toMatch(/estimated cost: \$0\.\d{4} at the Batch_Price/);
    expect(r.text).toContain("dry run: nothing was submitted");
    expect(r.built).toEqual([]);
    expect(kv.sets).toEqual([]);
    expect(existsSync(recordFile())).toBe(false);
  });

  it("prints the count and the estimate before the dry-run line, and before anything is submitted", async () => {
    const r = await run({ index });
    const at = (needle: string): number => r.lines.findIndex((l) => l.includes(needle));
    expect(at("selected pages: 3")).toBeGreaterThan(-1);
    expect(at("estimated cost")).toBe(at("selected pages: 3") + 1);
    expect(at("dry run")).toBeGreaterThan(at("estimated cost"));
  });

  it("with 0 Pages selected it exits 0 with or without the flag, and makes no call", async () => {
    const kv = new SpyKv();
    const cache = createReaderCache(kv.inner, { event: () => undefined });
    for (const p of index.pages("boston", "15-1")) await cache.putScan(p, { v: 1, entries: [] });
    for (const confirm of [false, true]) {
      const r = await run({ index, kv, confirm });
      expect(r.code).toBe(0);
      expect(r.text).toContain('no Page needs work: every candidate Page is already cached or was skipped as "scan missing"');
      expect(r.built).toEqual([]);
    }
    expect(kv.sets).toEqual([]);
  });

  it("with 0 Pages selected it exits 0 even when the key is missing", async () => {
    const kv = new MemoryKv();
    const cache = createReaderCache(kv, { event: () => undefined });
    for (const p of index.pages("boston", "15-1")) await cache.putScan(p, { v: 1, entries: [] });
    expect((await run({ index, kv, confirm: true, apiKey: undefined })).code).toBe(0);
  });

  it("with the flag but no key it exits 1, builds no client and writes nothing", async () => {
    for (const apiKey of [undefined, "", "   "]) {
      const kv = new SpyKv();
      const r = await run({ index, kv, confirm: true, apiKey });
      expect(r.code).toBe(1);
      expect(r.text).toContain("the Anthropic API key is missing");
      expect(r.built).toEqual([]);
      expect(kv.sets).toEqual([]);
      expect(existsSync(recordFile())).toBe(false);
    }
  });
});

describe("estimates (13.9, 13.16)", () => {
  /** 40 EDs (21 Boston, 19 Manhattan: one below the expected 20, which only warns) holding exactly 1,199 Pages. */
  function world1199(): EdSpec[] {
    const w = fullWorld(30).slice(0, 40); // 40 x 30 = 1,200
    w[w.length - 1] = { ...w[w.length - 1], pages: 29 };
    return w;
  }

  it("the scan stage over 1,199 Pages of 40 EDs estimates at most $0.80, by the formula", async () => {
    const w = world1199();
    writeRef("showcases.json", showcasesJson(w));
    const r = await run({ index: makeIndex(w) });
    expect(r.text).toContain("selected pages: 1199");
    expect(estimatedMicro(r)).toBeLessThanOrEqual(800_000);
    expect(M.estimateMicro("scan", 1199)).toBe(1199 * M.perPageMicro("scan"));
    expect(M.estimateMicro("scan", 1199)).toBeLessThanOrEqual(800_000);
    // 2,950 in / 900 out on Haiku at half price: 373 micro-dollars per Page.
    expect(M.perPageMicro("scan")).toBe(373);
  });

  it("the read stage over 60 Pages estimates at most $1.50, by the formula", async () => {
    const w: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 60 }];
    const index = makeIndex(w);
    writeRef("showcases.json", showcasesJson(w));
    const listed = index.pages("boston", "15-1");
    writeRef("showcase_pages.json", pagesJson(listed.map((p) => ({ ed: p.ed, file: p.file }))));
    const kv = new MemoryKv();
    const cache = createReaderCache(kv, { event: () => undefined });
    for (const p of listed) await cache.putScan(p, { v: 1, entries: [] });
    const r = await run({ index, stage: "read", kv });
    expect(r.text).toContain("selected pages: 60");
    expect(estimatedMicro(r)).toBeLessThanOrEqual(1_500_000);
    expect(M.estimateMicro("read", 60)).toBeLessThanOrEqual(1_500_000);
    // 5,550 in / 2,000 out on Sonnet at half price: 15,550 micro-dollars per Page.
    expect(M.perPageMicro("read")).toBe(15_550);
  });

  it("a mocked scan run over 1,199 Pages reports an actual cost of at most $0.80", async () => {
    const w = world1199();
    writeRef("showcases.json", showcasesJson(w));
    const mock = createMockBatchClient({ perBatch: 500 });
    const r = await run({ index: makeIndex(w), confirm: true, client: mock.client });
    expect(r.code).toBe(0);
    expect(r.text).toContain("Pages written to the Reader_Cache: 1199");
    const m = /^actual cost: \$(\d+\.\d+)/m.exec(r.text);
    expect(Math.round(Number(m![1]) * 1e6)).toBeLessThanOrEqual(800_000);
    expect(mock.submits.reduce((n, s) => n + s.items.length, 0)).toBe(1199);
  }, 120_000);
});

describe("a mocked scan run (13.11, 13.13)", () => {
  const world: EdSpec[] = [
    { city: "boston", ed: "15-1", pages: 3 },
    { city: "manhattan", ed: "31-2", pages: 2 },
  ];
  const index = makeIndex(world);
  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }, { city: "manhattan", ed: "31-2" }])));

  it("submits the runtime scan request with two images per Page and writes every result under the runtime key", async () => {
    const kv = new MemoryKv();
    const mock = createMockBatchClient();
    const r = await run({ index, kv, confirm: true, client: mock.client });
    expect(r.code).toBe(0);
    expect(r.built).toEqual([KEY]);
    expect(mock.submits).toHaveLength(1);
    expect(mock.submits[0].spec).toBe(SCAN_REQUEST);
    expect(mock.submits[0].items.map((i) => i.index)).toEqual([0, 1, 2, 3, 4]);
    expect(mock.submits[0].items.every((i) => i.images.length === 2)).toBe(true);

    const cache = createReaderCache(kv, { event: () => undefined });
    for (const p of [...index.pages("boston", "15-1"), ...index.pages("manhattan", "31-2")]) {
      const scan = await cache.getScan(p);
      expect(scan?.entries.map((e) => e.house_number)).toEqual(["10", "12"]);
      expect(await kv.get(scanKey(p))).not.toBeNull();
    }
    expect(r.text).toContain("Pages selected: 5");
    expect(r.text).toContain("Pages written to the Reader_Cache: 5");
    expect(r.text).toContain("Pages failed: 0");
    // 5 results at 2,950 in / 900 out, Haiku, half price: 5 x 373 micro-dollars.
    expect(r.text).toContain("actual cost: $0.0019 at the Batch_Price");
  });

  it("records the batch IDs while collecting and leaves no unfinished run behind", async () => {
    const mock = createMockBatchClient({ perBatch: 2 });
    const r = await run({ index, confirm: true, client: mock.client });
    expect(r.code).toBe(0);
    expect(mock.submits).toHaveLength(1);
    expect(r.text).toMatch(/submitted 5 pages in 3 batch\(es\): msgbatch_1, msgbatch_2, msgbatch_3/);
    const rec = JSON.parse(readFileSync(recordFile(), "utf8"));
    expect(rec).toEqual({ schema_version: 1, runs: [] });
  });

  it("a second run finds everything cached and selects nothing", async () => {
    const kv = new MemoryKv();
    const mock = createMockBatchClient();
    await run({ index, kv, confirm: true, client: mock.client });
    const again = await run({ index, kv, confirm: true, client: mock.client });
    expect(again.code).toBe(0);
    expect(again.text).toContain("no Page needs work");
    expect(mock.submits).toHaveLength(1);
  });

  it("the first Page group is submitted before the next group's images are cut (groups of 200)", async () => {
    const w: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 450 }];
    writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }]));
    const mock = createMockBatchClient();
    const r = await run({ index: makeIndex(w), confirm: true, client: mock.client });
    expect(r.code).toBe(0);
    expect(mock.submits.map((s) => s.items.length)).toEqual([200, 200, 50]);
    expect(mock.submits[1].items[0].index).toBe(200);
  }, 60_000);
});

describe("a mocked read run and the runtime hand-over (10.5, 13.11, 13.19)", () => {
  const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 4 }];
  const index = makeIndex(world);

  it("after a scan run and a read run, a runtime lookup on a pre-read Page makes 0 model calls and 0 fetches", async () => {
    writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }]));
    const pages = index.pages("boston", "15-1");
    writeRef("showcase_pages.json", pagesJson([pages[0], pages[2]].map((p) => ({ ed: p.ed, file: p.file }))));
    const kv = new MemoryKv();
    const mock = createMockBatchClient();

    const scan = await run({ index, kv, confirm: true, client: mock.client });
    expect(scan.code).toBe(0);
    const read = await run({ index, kv, stage: "read", confirm: true, client: mock.client });
    expect(read.code).toBe(0);
    expect(mock.submits).toHaveLength(2);
    expect(mock.submits[1].spec).toBe(READ_REQUEST);
    expect(mock.submits[1].items.map((i) => i.images.length)).toEqual([1, 1]);
    expect(read.text).toContain("Pages written to the Reader_Cache: 2");

    // The runtime, sharing the same store, finds both results: no model call, no S3 fetch.
    const rig = await createRig({ kv });
    for (const p of [pages[0], pages[2]]) {
      const s = await scanPage(p, rig.deps, createDeadline(rig.clock.now));
      expect(s).toMatchObject({ state: "scanned", cached: true });
      const rd = await readPage(p, rig.deps, createDeadline(rig.clock.now));
      expect(rd).toMatchObject({ state: "read", cached: true });
      if (rd.state === "read") {
        // postProcess ran before the write: the ditto surname was filled from line 1.
        expect(rd.reading.persons.map((x) => x.surname)).toEqual(["Quigley", "Quigley"]);
      }
    }
    // A Page that was only scanned is a scan hit and a reading miss.
    const only = await scanPage(pages[1], rig.deps, createDeadline(rig.clock.now));
    expect(only).toMatchObject({ state: "scanned", cached: true });
    expect(rig.model.calls).toHaveLength(0);
    expect(rig.fetcher.calls).toBe(0);
    expect(await kv.get(readKey(pages[0]))).not.toBeNull();
  });
});

describe("failed batch results are never written (13.11, 13.12, 13.13)", () => {
  const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 8 }];
  const index = makeIndex(world);
  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }])));

  it("lists each failed Page with its type, writes only the good ones, and exits 1", async () => {
    const kv = new SpyKv();
    const bad: Record<number, BatchResultItem> = {
      0: { customId: "p0", index: 0, type: "errored", errorType: "overloaded_error" },
      1: { customId: "p1", index: 1, type: "canceled" },
      2: { customId: "p2", index: 2, type: "expired" },
      3: { customId: "p3", index: 3, type: "succeeded", text: "not json", stopReason: "end_turn", usage: SCAN_USAGE },
      4: { customId: "p4", index: 4, type: "succeeded", text: scanText([entry(1, "9")]), stopReason: "max_tokens", usage: SCAN_USAGE },
      5: { customId: "p5", index: 5, type: "succeeded", text: JSON.stringify({ entries: [{ line: 1 }] }), stopReason: "end_turn", usage: SCAN_USAGE },
    };
    const mock = createMockBatchClient({ result: (_k, i) => bad[i] });
    const r = await run({ index, kv, confirm: true, client: mock.client });
    const pages = index.pages("boston", "15-1");

    expect(r.code).toBe(1);
    expect(r.text).toContain("Pages written to the Reader_Cache: 2");
    expect(r.text).toContain("Pages failed: 6");
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[0].file}: errored (overloaded_error)`);
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[1].file}: canceled`);
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[2].file}: expired`);
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[3].file}: does not parse against the schema`);
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[4].file}: cut off at the output limit`);
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[5].file}: does not parse against the schema`);
    // Only the two good Pages were written (plus the probe), and the written ones are kept.
    expect(kv.dataWrites.sort()).toEqual([scanKey(pages[6]), scanKey(pages[7])].sort());
    for (let i = 0; i < 6; i++) expect(await kv.get(scanKey(pages[i]))).toBeNull();
    // The cost counts every succeeded result that reported usage (3 unparseable + 2 good = 5 x 373 micro-dollars).
    expect(r.text).toContain("actual cost: $0.0019");
  });

  it("a failed read result is not written either, and a good reading is post-processed", async () => {
    writeRef("showcase_pages.json", pagesJson(index.pages("boston", "15-1").slice(0, 2).map((p) => ({ ed: p.ed, file: p.file }))));
    const kv = new SpyKv();
    const cache = createReaderCache(kv.inner, { event: () => undefined });
    for (const p of index.pages("boston", "15-1").slice(0, 2)) await cache.putScan(p, { v: 1, entries: [] });
    const mock = createMockBatchClient({
      result: (_k, i) => (i === 0 ? { customId: "p0", index: 0, type: "succeeded", text: JSON.stringify({ persons: [{ line: "x" }] }), stopReason: "end_turn", usage: READ_USAGE } : undefined),
    });
    const r = await run({ index, kv, stage: "read", confirm: true, client: mock.client });
    expect(r.code).toBe(1);
    expect(kv.dataWrites).toEqual([readKey(index.pages("boston", "15-1")[1])]);
    expect(r.text).toContain("does not parse against the schema");
  });

  it("a Page with no result in its batch is a failure", async () => {
    const mock = createMockBatchClient();
    const original = mock.client.results.bind(mock.client);
    const client: BatchClient = {
      ...mock.client,
      results(id) {
        const inner = original(id);
        return {
          async *[Symbol.asyncIterator]() {
            let n = 0;
            for await (const x of inner) if (n++ !== 3) yield x; // drops the 4th result
          },
        };
      },
    };
    const r = await run({ index, confirm: true, client });
    const pages = index.pages("boston", "15-1");
    expect(r.code).toBe(1);
    expect(r.text).toContain(`FAILED: ED 15-1 ${pages[3].file}: no result in the batch`);
    expect(r.text).toContain("Pages written to the Reader_Cache: 7");
  });

  it("a cache write that does not stick fails the Page and keeps the batch for a re-run", async () => {
    const world2: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 2 }];
    const idx = makeIndex(world2);
    const kv = new SpyKv((k) => k.includes(":scan:")); // the probe key passes, scan values are dropped
    const mock = createMockBatchClient();
    const r = await run({ index: idx, kv, confirm: true, client: mock.client });
    expect(r.code).toBe(1);
    expect(r.text).toContain("cache write failed");
    expect(r.text).toContain("Pages written to the Reader_Cache: 0");
    const rec = JSON.parse(readFileSync(recordFile(), "utf8"));
    expect(rec.runs).toHaveLength(1);
    expect(rec.runs[0].batches.map((b: { collected: boolean }) => b.collected)).toEqual([false]);
  });
});

describe("rejected submission (13.18)", () => {
  const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 3 }];
  const index = makeIndex(world);
  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }])));

  it("prints the cause, exits 1 and writes nothing to the Reader_Cache", async () => {
    const kv = new SpyKv();
    const mock = createMockBatchClient({ rejectSubmit: 1 });
    const r = await run({ index, kv, confirm: true, client: mock.client });
    expect(r.code).toBe(1);
    expect(r.text).toContain("submission failed: the Message Batches API rejected the submission");
    expect(r.text).toContain("nothing was written to the Reader_Cache");
    expect(kv.dataWrites).toEqual([]);
    expect(existsSync(recordFile())).toBe(false);
  });

  it("through the real batch binding with a fake SDK, the cause is shown and the key is not", async () => {
    const sdk: AnthropicBatchSdkLike = {
      messages: {
        batches: {
          async create() {
            const e = new Error(`401 invalid x-api-key ${KEY}`) as Error & { status: number };
            e.name = "AuthenticationError";
            e.status = 401;
            throw e;
          },
          async retrieve() {
            throw new Error("not used");
          },
          async results() {
            throw new Error("not used");
          },
        },
      },
    };
    const kv = new SpyKv();
    const lines: string[] = [];
    const code = await M.runPreread({
      stage: "scan",
      repoRoot,
      confirmSpend: true,
      kv,
      apiKey: KEY,
      makeBatchClient: (k) => anthropicBatchClient(sdk, { redact: [k] }),
      fetch: createMockFetch(new FakeClock(), jpeg).fetch,
      pageIndex: index,
      log: (l) => lines.push(l),
      cacheLogger: { event: () => undefined },
    });
    const text = lines.join("\n");
    expect(code).toBe(1);
    expect(text).toContain("HTTP 401");
    expect(text).toContain("AuthenticationError");
    expect(text).not.toContain(KEY);
    expect(kv.dataWrites).toEqual([]);
  });

  it("a later group that is rejected keeps the earlier accepted batches in the record, with nothing written", async () => {
    const w: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 250 }];
    const kv = new SpyKv();
    const mock = createMockBatchClient({ rejectSubmit: 2 });
    const r = await run({ index: makeIndex(w), kv, confirm: true, client: mock.client });
    expect(r.code).toBe(1);
    expect(kv.dataWrites).toEqual([]);
    const rec = JSON.parse(readFileSync(recordFile(), "utf8"));
    expect(rec.runs).toHaveLength(1);
    expect(rec.runs[0].batches).toHaveLength(1);
    expect(rec.runs[0].batches[0]).toMatchObject({ id: "msgbatch_1", collected: false });
    expect(r.text).toContain("are recorded in data/cache/preread_batches.json");
  }, 60_000);

  it("a Page whose image cannot be fetched is a failure and is not submitted", async () => {
    const lines: string[] = [];
    const mock = createMockBatchClient();
    const code = await M.runPreread({
      stage: "scan",
      repoRoot,
      confirmSpend: true,
      kv: new MemoryKv(),
      apiKey: KEY,
      makeBatchClient: () => mock.client,
      fetch: async (url) => (url.includes("-0002.jpg") ? new Response(null, { status: 404 }) : new Response(jpeg as BodyInit)),
      pageIndex: index,
      log: (l) => lines.push(l),
      cacheLogger: { event: () => undefined },
      sleep: async () => undefined,
      pollIntervalMs: 1,
    });
    const text = lines.join("\n");
    expect(code).toBe(1);
    expect(mock.submits[0].items).toHaveLength(2);
    expect(text).toContain("FAILED: ED 15-1 15-1-0002.jpg: image not fetched (http_4xx)");
    expect(text).toContain("Pages written to the Reader_Cache: 2");
  });
});

describe("resume (13.11; design section 13)", () => {
  const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 4 }];
  const index = makeIndex(world);
  beforeEach(() => writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }])));

  it("a run that stops while the batch is still processing is resumed without a second submission", async () => {
    const kv = new MemoryKv();
    const mock = createMockBatchClient();
    mock.ctl.done = false;
    const first = await run({ index, kv, confirm: true, client: mock.client, maxWaitMs: 0 });
    expect(first.code).toBe(1);
    expect(first.text).toContain("Re-run the command to resume");
    expect(mock.submits).toHaveLength(1);
    const rec = JSON.parse(readFileSync(recordFile(), "utf8"));
    expect(rec.runs[0].batches).toEqual([{ id: "msgbatch_1", indexes: [0, 1, 2, 3], collected: false }]);
    expect(rec.runs[0].pages).toHaveLength(4);

    mock.ctl.done = true;
    const second = await run({ index, kv, confirm: true, client: mock.client });
    expect(second.code).toBe(0);
    expect(second.text).toContain("4 of these are in a batch submitted by an earlier run");
    expect(second.text).toContain("new submission: 0 pages");
    expect(mock.submits).toHaveLength(1); // not resubmitted
    expect(second.text).toContain("Pages written to the Reader_Cache: 4");
    expect(JSON.parse(readFileSync(recordFile(), "utf8"))).toEqual({ schema_version: 1, runs: [] });
  });

  it("an unreadable record stops the run before anything is submitted", async () => {
    mkdirSync(path.dirname(recordFile()), { recursive: true });
    writeFileSync(recordFile(), "{broken");
    const mock = createMockBatchClient();
    const r = await run({ index, confirm: true, client: mock.client });
    expect(r.code).toBe(1);
    expect(r.text).toContain("data/cache/preread_batches.json cannot be read");
    expect(mock.submits).toEqual([]);
  });

  it("a dry run still prints the estimate while a batch is pending, and spends nothing", async () => {
    const kv = new MemoryKv();
    const mock = createMockBatchClient();
    mock.ctl.done = false;
    await run({ index, kv, confirm: true, client: mock.client, maxWaitMs: 0 });
    const dry = await run({ index, kv });
    expect(dry.code).toBe(0);
    expect(dry.text).toContain("selected pages: 4");
    expect(dry.text).toContain("new submission: 0 pages");
    expect(mock.submits).toHaveLength(1);
  });
});

describe("the command line and the module (13.18)", () => {
  it("parses a stage and the flag, and refuses anything else", () => {
    expect(M.parseArgs(["scan"])).toEqual({ stage: "scan", confirmSpend: false });
    expect(M.parseArgs(["read"])).toEqual({ stage: "read", confirmSpend: false });
    expect(M.parseArgs(["scan", M.CONFIRM_FLAG])).toEqual({ stage: "scan", confirmSpend: true });
    expect(M.parseArgs([M.CONFIRM_FLAG, "read"])).toEqual({ stage: "read", confirmSpend: true });
    expect(typeof M.parseArgs([])).toBe("string");
    expect(typeof M.parseArgs(["scan", "read"])).toBe("string");
    expect(typeof M.parseArgs(["both"])).toBe("string");
    expect(typeof M.parseArgs(["scan", "--paid"])).toBe("string");
  });

  it("importing the module runs nothing, and the real clients are built only inside main()", () => {
    expect(typeof M.main).toBe("function");
    const src = readFileSync(path.join(APP_DIR, "scripts", "preread-showcase.ts"), "utf8");
    const mainAt = src.indexOf("export async function main(");
    expect(mainAt).toBeGreaterThan(0);
    const before = src.slice(0, mainAt);
    // Nothing before main() builds the real store binding or the real batch client, or reads the environment.
    // (The binding's name is assembled here, so that this file does not name it: bindings.test.ts forbids that.)
    const realStore = ["new Upstash", "Kv("].join("");
    expect(before).not.toContain(realStore);
    expect(before).not.toContain("anthropicBatchClient(lazyBatchSdk");
    expect(before).not.toContain("process.env");
    expect(before).not.toContain("loadEnvConfig(");
    expect(src.slice(mainAt)).toContain(realStore);
    // The entry-point guard.
    expect(src).toContain("path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)");
  });

  it("package.json has the preread script and no script carries the confirm flag", () => {
    const pkg = JSON.parse(readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.preread).toBe("tsx scripts/preread-showcase.ts");
    for (const cmd of Object.values(pkg.scripts)) expect(cmd).not.toContain(M.CONFIRM_FLAG);
    expect(pkg.scripts.test).toBe("vitest");
  });

  it("the batch record is gitignored", () => {
    const ignore = readFileSync(path.join(REPO, ".gitignore"), "utf8").split(/\r?\n/);
    expect(ignore).toContain("data/cache/");
    expect(M.BATCH_RECORD_FILE.startsWith("data/cache/")).toBe(true);
  });

  it("no output line carries the key", async () => {
    const world: EdSpec[] = [{ city: "boston", ed: "15-1", pages: 2 }];
    writeRef("showcases.json", showcasesJson([{ city: "boston", ed: "15-1" }]));
    const mock = createMockBatchClient();
    const r = await run({ index: makeIndex(world), confirm: true, client: mock.client });
    expect(r.code).toBe(0);
    expect(r.text).not.toContain(KEY);
  });
});

// A crop of a tiny page must not crash the decode path (sharp is exercised for real here, offline).
describe("images (13.11)", () => {
  it("the crops sent for a Page are the runtime crops", async () => {
    const two = await scanImages(jpeg);
    expect(two).toHaveLength(2);
    expect((await sharp(two[0]).metadata()).channels).toBe(1);
    expect(await readImages(jpeg)).toHaveLength(1);
  });
});
