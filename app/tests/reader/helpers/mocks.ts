// Test helpers for the page-reader operations: a fake clock, a mock image fetcher, a mock ModelClient and a
// recording CallGuard. Nothing here touches the network; the money guard stays active.
import sharp from "sharp";
import { createReaderCache, type ReaderCache } from "../../../src/lib/reader/cache";
import type { FetchLike } from "../../../src/lib/reader/images";
import { MemoryKv } from "../../../src/lib/reader/kv/memory";
import type {
  CallAdmission,
  CallGuard,
  CallInfo,
  CallReport,
  GuardStop,
  ModelClient,
  ModelRequest,
  ModelResult,
} from "../../../src/lib/reader/model";
import type { Page } from "../../../src/lib/reader/pageIndex";
import { createAttemptLedger, type AttemptLedger, type PageOpDeps } from "../../../src/lib/reader/pageOps";
import type { ReaderCallKind } from "../../../src/lib/reader/prompts";
import type { PersonRecord, ScanEntry } from "../../../src/lib/reader/types";

// ---------- clock ----------

export class FakeClock {
  constructor(public t = 1_000_000) {}
  readonly now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

// ---------- pages and images ----------

export const PAGE_W = 430;
export const PAGE_H = 490;

/** A small generated page-like JPEG. Never a real census image. */
export async function smallPageJpeg(width = PAGE_W, height = PAGE_H): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: { r: 210, g: 195, b: 160 } } })
    .jpeg()
    .toBuffer();
  return new Uint8Array(buf);
}

/** A JPEG whose header is valid but whose pixel data is cut off, so decoding the crop fails. */
export async function truncatedJpeg(): Promise<Uint8Array> {
  const buf = await sharp({
    create: { width: 600, height: 700, channels: 3, background: { r: 0, g: 0, b: 0 }, noise: { type: "gaussian", mean: 128, sigma: 60 } },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  return new Uint8Array(buf.subarray(0, Math.floor(buf.length * 0.4)));
}

export function testPage(n = 1, ed = "31-1450"): Page {
  return { ed, file: `4380230_${String(n).padStart(5, "0")}.jpg`, folder: "1950census/4380230", image_index: n };
}

// ---------- mock fetcher ----------

export interface FetchStep {
  /** Advances the fake clock before answering. */
  latencyMs?: number;
  /** "timeout" and "network" throw; a number is an HTTP status with an empty body. */
  fail?: "timeout" | "network" | number;
  /** Body for a 200 answer. Default: the page image of the fetcher. */
  body?: Uint8Array;
}

export interface MockFetch {
  fetch: FetchLike;
  urls: string[];
  readonly calls: number;
}

/** `script` is a list of steps used in call order (the last step repeats), or a function of the call index. */
export function createMockFetch(
  clock: FakeClock,
  image: Uint8Array,
  script: FetchStep[] | ((callIndex: number, url: string) => FetchStep) = [],
): MockFetch {
  const urls: string[] = [];
  const fn: FetchLike = async (url) => {
    const i = urls.length;
    urls.push(url);
    const step = typeof script === "function" ? script(i, url) : (script[Math.min(i, script.length - 1)] ?? {});
    if (step.latencyMs) clock.advance(step.latencyMs);
    if (step.fail === "timeout") throw new DOMException("The operation timed out.", "TimeoutError");
    if (step.fail === "network") throw new TypeError("fetch failed");
    if (typeof step.fail === "number") return new Response(null, { status: step.fail });
    return new Response((step.body ?? image) as BodyInit, { status: 200 });
  };
  return {
    fetch: fn,
    urls,
    get calls() {
      return urls.length;
    },
  };
}

// ---------- mock model ----------

export interface ModelStep {
  /** Advances the fake clock before answering. */
  latencyMs?: number;
  text?: string | null;
  stopReason?: string | null;
  /** Default 2,700 in / 900 out. `null` means the call ended without usage. */
  usage?: { input: number; output: number } | null;
  error?: ModelResult["error"];
}

export interface RecordedCall {
  model: string;
  maxTokens: number;
  prompt: string;
  timeoutMs: number;
  imageWidth: number;
  imageHeight: number;
  /** Sizes of every image of the call, in the order sent (the scan sends the Address_Crop, then the Street_Crop). */
  images: { width: number; height: number }[];
}

export interface MockModel extends ModelClient {
  calls: RecordedCall[];
}

export function createMockModel(
  clock: FakeClock,
  script: ModelStep[] | ((callIndex: number, req: ModelRequest, image: { width: number; height: number }) => ModelStep),
): MockModel {
  const calls: RecordedCall[] = [];
  return {
    calls,
    async call(req, timeoutMs) {
      const i = calls.length;
      const meta = await sharp(req.imagesJpeg[0]).metadata();
      const images = await Promise.all(
        req.imagesJpeg.map(async (j) => {
          const m = await sharp(j).metadata();
          return { width: m.width ?? 0, height: m.height ?? 0 };
        }),
      );
      calls.push({
        images,
        model: req.model,
        maxTokens: req.maxTokens,
        prompt: req.prompt,
        timeoutMs,
        imageWidth: meta.width ?? 0,
        imageHeight: meta.height ?? 0,
      });
      const step =
        typeof script === "function"
          ? script(i, req, { width: meta.width ?? 0, height: meta.height ?? 0 })
          : (script[Math.min(i, script.length - 1)] ?? {});
      if (step.latencyMs) clock.advance(step.latencyMs);
      return {
        text: step.text ?? null,
        stopReason: step.stopReason ?? (step.error ? null : "end_turn"),
        usage: step.usage === undefined ? (step.error ? null : { input: 2700, output: 900 }) : step.usage,
        ...(step.error ? { error: step.error } : {}),
      };
    },
  };
}

/** Model output text for a scan or a household reading. */
export const scanText = (entries: ScanEntry[]): string => JSON.stringify({ entries });
export const readText = (persons: Partial<PersonRecord>[]): string =>
  JSON.stringify({ persons: persons.map((p) => fullPerson(p)) });

/** Model output text for a page header. Extra keys can be passed to test that they are discarded. */
export const headerText = (h: Record<string, unknown>): string => JSON.stringify(h);

/** The header an untroubled mock model reads from every Page. */
export const SAMPLE_HEADER = { date_started: "April 27", sheet_number: "3", enumerator_name: "Evelyn Quinn" } as const;

export function fullPerson(over: Partial<PersonRecord> = {}): PersonRecord {
  return {
    line: 1,
    surname: "Quigley",
    given_name: "Richard",
    surname_from_ditto: false,
    relationship: "Head",
    sex: "M",
    age_as_written: "41",
    birthplace: "Massachusetts",
    occupation: "Painter",
    industry: "Candy factory",
    legibility: "clear",
    ...over,
  };
}

export const entry = (line: number, house: string, street = "W 61 St"): ScanEntry => ({
  line,
  house_number: house,
  unit: "",
  street,
  confidence: "high",
});

// ---------- recording guard ----------

export interface RecordingGuard extends CallGuard {
  pages: { kind: ReaderCallKind; ed: string; file: string }[];
  admitted: CallInfo[];
  settled: CallReport[];
  /** Set to make `admitPage` or `admitCall` refuse. */
  refusePage: GuardStop | null;
  refuseCall: GuardStop | null;
}

export function createRecordingGuard(): RecordingGuard {
  const g: RecordingGuard = {
    pages: [],
    admitted: [],
    settled: [],
    refusePage: null,
    refuseCall: null,
    async admitPage(info) {
      g.pages.push(info);
      return g.refusePage;
    },
    async admitCall(info): Promise<CallAdmission> {
      if (g.refuseCall !== null) return { ok: false, stop: g.refuseCall };
      g.admitted.push(info);
      return { ok: true, ticket: g.admitted.length };
    },
    async settle(_ticket, report) {
      g.settled.push(report);
    },
  };
  return g;
}

// ---------- assembled test deps ----------

export interface TestRig {
  clock: FakeClock;
  kv: MemoryKv;
  cache: ReaderCache;
  attempts: AttemptLedger;
  fetcher: MockFetch;
  model: MockModel;
  guard: RecordingGuard;
  deps: PageOpDeps;
}

export interface RigOptions {
  image?: Uint8Array;
  fetchScript?: FetchStep[] | ((callIndex: number, url: string) => FetchStep);
  modelScript?: ModelStep[] | ((callIndex: number, req: ModelRequest) => ModelStep);
  /** Share an attempt ledger and store between two rigs (two requests of one lookup). */
  kv?: MemoryKv;
  lookupId?: string;
  clock?: FakeClock;
  noModel?: boolean;
}

export async function createRig(opts: RigOptions = {}): Promise<TestRig> {
  const clock = opts.clock ?? new FakeClock();
  const kv = opts.kv ?? new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const attempts = createAttemptLedger(kv, opts.lookupId ?? "lookup-test");
  const fetcher = createMockFetch(clock, opts.image ?? (await smallPageJpeg()), opts.fetchScript ?? []);
  const model = createMockModel(clock, opts.modelScript ?? [{ text: scanText([]) }]);
  const guard = createRecordingGuard();
  const deps: PageOpDeps = {
    cache,
    model: opts.noModel ? null : model,
    fetch: fetcher.fetch,
    guard,
    attempts,
    now: clock.now,
  };
  return { clock, kv, cache, attempts, fetcher, model, guard, deps };
}
