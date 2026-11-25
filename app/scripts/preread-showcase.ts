// Showcase_Preread: warms the Reader_Cache for the showcase districts through the Message Batches API.
// Spec: .kiro/specs/page-reader/design.md section 13; requirements 10.5 and 13.1 to 13.19.
//
// PAID. THE OWNER OR COORDINATOR RUNS THIS EXPLICITLY, never an agent, hook, test or CI:
//
//     npm --prefix app run preread -- scan            (Stage 1: the address column of every Page of every Showcase_ED)
//     npm --prefix app run preread -- read            (Stage 2: the curated Showcase_Pages, at most 60)
//
// Each command prints what it would do and what it would cost, then stops. Nothing is submitted until the
// confirm-spend flag (CONFIRM_FLAG below) is added to the command line. The coordinator reviews
// data/ref/showcases.json and data/ref/showcase_pages.json before that (Requirement 17.12).
//
// Inputs (committed): data/ref/showcases.json (the Showcase_Selector's output), data/ref/page_index.json and, for the
// read stage, data/ref/showcase_pages.json:
//
//     { "schema_version": 1, "pages": [ { "ed": "15-168", "file": "43290879-Massachusetts-220143-0007.jpg" }, ... ] }
//
// Environment (read in main() only): the Upstash pair of the resolver (the same store the runtime uses, so a
// pre-read Page is a cache hit at runtime) and the Anthropic API key. Neither value is ever printed.
//
// Order of work (every step before the submission is free and makes no network request except the cache store):
//   1. validate showcases.json (and showcase_pages.json); print the ED counts against 21 and 20, warn on a mismatch;
//   2. the cache store must be configured, or exit 1;
//   3. select the Pages that are missing from the Reader_Cache; print their number and the Batch_Price estimate;
//   4. without the flag, or with 0 Pages selected, exit 0;
//   5. the API key must be set, or exit 1; the store must accept a test write (a store that silently drops writes
//      would make the selection wrong and waste the paid results);
//   6. submit the Pages that no earlier, unfinished batch already covers (images are fetched and cropped with the
//      runtime code, a group of 200 Pages at a time), recording every batch ID in data/cache/preread_batches.json;
//   7. poll, stream the results, parse (parseScan, or parseReading plus postProcess), write the Reader_Cache under
//      the runtime `rd:v1:` keys, report the counts and the actual cost, and exit 1 if any Page failed.
//
// Resume: the batch IDs are recorded as soon as a batch is accepted. A re-run finds the unfinished batches of the
// same stage, model and Prompt_Version, does not submit their Pages again, and collects their results. A batch is
// marked collected only when every result of it was dealt with and every success reached the cache.
//
// Failed results (error, canceled, expired, unparseable, or a cache write that did not stick) are never written
// (Requirement 13.12). The actual cost sums the usage of every result processed in this run, at the Batch_Price.
//
// Importing this module has no side effects. The real Anthropic client and the real Upstash binding are built in
// main() only, which runs only when this file is the entry point. Tests call `runPreread` with a mock batch client
// and a MemoryKv; the money guard stays active in every test.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { KEY_PREFIX, createReaderCache, consoleCacheLogger, type CacheLogger, type KvStore, type ReaderCache } from "../src/lib/reader/cache";
import { costMicro, usageCostMicro } from "../src/lib/reader/cost";
import { fetchPage, type FetchLike } from "../src/lib/reader/images";
import { UpstashKv } from "../src/lib/reader/kv/upstash";
import { createPageIndexLoader, type Page, type PageIndex } from "../src/lib/reader/pageIndex";
import { READ_REQUEST, SCAN_REQUEST, type ReaderRequestSpec } from "../src/lib/reader/prompts";
import { parseReading, postProcess } from "../src/lib/reader/read";
import { parseScan } from "../src/lib/reader/scan";
import type { CoveredCity } from "../src/lib/reader/types";
import { upstashCredentials } from "../src/lib/resolver/cache/upstash";
import {
  BatchError,
  anthropicBatchClient,
  describeCause,
  readImages,
  scanImages,
  type AnthropicBatchSdkLike,
  type BatchClient,
  type BatchItem,
  type BatchPoll,
  type BatchResultItem,
} from "./preread/batch";

// ---------- constants ----------

/** The flag that lets the command spend money. Without it every run is a dry run. */
export const CONFIRM_FLAG = "--confirm-spend";

export type Stage = "scan" | "read";

export const SHOWCASES_FILE = "data/ref/showcases.json";
export const SHOWCASE_PAGES_FILE = "data/ref/showcase_pages.json";
export const PAGE_INDEX_FILE = "data/ref/page_index.json";
/** Gitignored (`data/cache/`). */
export const BATCH_RECORD_FILE = "data/cache/preread_batches.json";

/** Expected Showcase_ED counts (Requirement 13.3): 21 Boston West End, 20 Manhattan San Juan Hill (rule plus the hand-reviewed include list, 24 Nov 2026). */
export const EXPECTED_ED_COUNTS: Readonly<Record<CoveredCity, number>> = { boston: 21, manhattan: 20 };
const CITY_LABEL: Readonly<Record<CoveredCity, string>> = { boston: "Boston", manhattan: "Manhattan" };
const CITY_ORDER: readonly CoveredCity[] = ["boston", "manhattan"];

export const MIN_SHOWCASE_PAGES = 1;
export const MAX_SHOWCASE_PAGES = 60;

/**
 * Measured tokens per Page (docs/reader-findings.md; design section 13): scan 2,700 in plus about 250 for the
 * Street_Crop, 900 out, on Haiku; read 5,550 in / 2,000 out on Sonnet.
 */
export const ESTIMATE_TOKENS: Readonly<Record<Stage, { input: number; output: number }>> = {
  scan: { input: 2950, output: 900 },
  read: { input: 5550, output: 2000 },
};

/** Pages fetched and cropped before each submission, so memory holds at most this many sets of crops. */
export const SUBMIT_GROUP_PAGES = 200;
const FETCH_PARALLEL = 4;
const CACHE_READ_CHUNK = 100;
const POLL_INTERVAL_MS = 60_000;
/** Batches finish within 24 hours; give up waiting a little later. A re-run resumes. */
const MAX_WAIT_MS = 25 * 60 * 60 * 1000;
const MAX_POLL_ERROR_ROUNDS = 5;

const specOf = (stage: Stage): ReaderRequestSpec => (stage === "scan" ? SCAN_REQUEST : READ_REQUEST);

const usd = (micro: number): string => `$${(micro / 1e6).toFixed(4)}`;

// ---------- estimate (Requirement 13.9) ----------

/** Micro-dollars per Page at the Batch_Price for the stage's model, measured tokens and crop. */
export function perPageMicro(stage: Stage): number {
  const t = ESTIMATE_TOKENS[stage];
  return costMicro(specOf(stage).model, t.input, t.output, true);
}

/** The estimate for `pages` selected Pages: `pages x costMicro(model, measuredIn, measuredOut, batch)`. */
export function estimateMicro(stage: Stage, pages: number): number {
  return pages * perPageMicro(stage);
}

// ---------- input validation (Requirements 13.1, 13.5) ----------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export type Checked<T> = { ok: true; value: T } | { ok: false; problems: string[] };

const failed = (...problems: string[]): { ok: false; problems: string[] } => ({ ok: false, problems });

export interface ShowcaseEd {
  city: CoveredCity;
  ed: string;
  showcase: string;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Requirement 13.1: the file exists (`text` is not null), parses, lists at least one ED, lists no ED twice and
 * lists only EDs that the Page_Index has for their Covered_City. Every offending ED is named.
 */
export function checkShowcases(text: string | null, index: PageIndex): Checked<ShowcaseEd[]> {
  if (text === null) return failed(`${SHOWCASES_FILE} does not exist or cannot be read`);
  const parsed = parseJson(text);
  if (!parsed.ok) return failed(`${SHOWCASES_FILE} is not valid JSON`);
  const raw = parsed.value;
  if (!isRecord(raw) || raw.schema_version !== 1 || !Array.isArray(raw.eds)) {
    return failed(`${SHOWCASES_FILE} must be an object with "schema_version": 1 and an "eds" list`);
  }
  if (raw.eds.length === 0) return failed(`${SHOWCASES_FILE} lists no ED`);
  const problems: string[] = [];
  const seen = new Set<string>();
  const eds: ShowcaseEd[] = [];
  raw.eds.forEach((e: unknown, i: number) => {
    if (!isRecord(e) || typeof e.ed !== "string" || e.ed.trim() === "") {
      problems.push(`entry ${i + 1}: no ED ID`);
      return;
    }
    const ed = e.ed;
    if (e.city !== "manhattan" && e.city !== "boston") {
      problems.push(`ED ${ed}: the city must be "manhattan" or "boston"`);
      return;
    }
    if (seen.has(ed)) {
      problems.push(`ED ${ed}: listed twice`);
      return;
    }
    seen.add(ed);
    if (!index.has(e.city, ed)) {
      problems.push(`ED ${ed}: not in the Page_Index for ${e.city}`);
      return;
    }
    eds.push({ city: e.city, ed, showcase: typeof e.showcase === "string" ? e.showcase : "" });
  });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: eds };
}

/**
 * Requirement 13.5: the file exists, parses, lists 1 to 60 Pages, lists no Page twice (same ED ID and image file
 * name) and lists only Pages that are in the Page_Index and belong to a Showcase_ED. Every offending Page is named.
 */
export function checkShowcasePages(text: string | null, index: PageIndex, eds: readonly ShowcaseEd[]): Checked<Page[]> {
  if (text === null) return failed(`${SHOWCASE_PAGES_FILE} does not exist or cannot be read`);
  const parsed = parseJson(text);
  if (!parsed.ok) return failed(`${SHOWCASE_PAGES_FILE} is not valid JSON`);
  const raw = parsed.value;
  if (!isRecord(raw) || raw.schema_version !== 1 || !Array.isArray(raw.pages)) {
    return failed(`${SHOWCASE_PAGES_FILE} must be an object with "schema_version": 1 and a "pages" list`);
  }
  if (raw.pages.length < MIN_SHOWCASE_PAGES || raw.pages.length > MAX_SHOWCASE_PAGES) {
    return failed(`${SHOWCASE_PAGES_FILE} lists ${raw.pages.length} Pages; ${MIN_SHOWCASE_PAGES} to ${MAX_SHOWCASE_PAGES} are allowed`);
  }
  const showcaseEds = new Set(eds.map((e) => e.ed));
  const problems: string[] = [];
  const seen = new Set<string>();
  const pages: Page[] = [];
  raw.pages.forEach((p: unknown, i: number) => {
    if (!isRecord(p) || typeof p.ed !== "string" || typeof p.file !== "string" || p.ed === "" || p.file === "") {
      problems.push(`entry ${i + 1}: needs a non-empty "ed" and "file"`);
      return;
    }
    const where = `ED ${p.ed} ${p.file}`;
    const id = JSON.stringify([p.ed, p.file]);
    if (seen.has(id)) {
      problems.push(`${where}: listed twice`);
      return;
    }
    seen.add(id);
    const page = index.page(p.ed, p.file);
    if (page === undefined) {
      problems.push(`${where}: not in the Page_Index`);
      return;
    }
    if (!showcaseEds.has(p.ed)) {
      problems.push(`${where}: its ED is not a Showcase_ED`);
      return;
    }
    pages.push(page);
  });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: pages };
}

// ---------- selection (Requirements 13.4, 13.7, 13.8) ----------

export interface Selection {
  /** Pages that were candidates: every Page of the Showcase_EDs (scan) or every listed Page (read). */
  candidates: number;
  /** Pages with no cached result under the current model and Prompt_Version. */
  selected: Page[];
  /** Read stage only: Pages with no cached Page_Scan, left out of the selection. */
  scanMissing: Page[];
}

/** Scan stage: every Page of every Showcase_ED that has no Page_Scan in the cache. */
export async function selectScanPages(eds: readonly ShowcaseEd[], index: PageIndex, cache: ReaderCache): Promise<Selection> {
  const all: Page[] = eds.flatMap((e) => index.pages(e.city, e.ed));
  const selected: Page[] = [];
  for (let i = 0; i < all.length; i += CACHE_READ_CHUNK) {
    const chunk = all.slice(i, i + CACHE_READ_CHUNK);
    const found = await cache.getScans(chunk);
    chunk.forEach((p, k) => {
      if (found[k] === null) selected.push(p);
    });
  }
  return { candidates: all.length, selected, scanMissing: [] };
}

/** Read stage: listed Pages with no Household_Reading; Pages without a Page_Scan are reported as "scan missing". */
export async function selectReadPages(listed: readonly Page[], cache: ReaderCache): Promise<Selection> {
  const selected: Page[] = [];
  const scanMissing: Page[] = [];
  for (const page of listed) {
    if ((await cache.getReading(page)) !== null) continue;
    if ((await cache.getScan(page)) === null) scanMissing.push(page);
    else selected.push(page);
  }
  return { candidates: listed.length, selected, scanMissing };
}

// ---------- the batch record (data/cache/preread_batches.json) ----------

interface RecordedBatch {
  id: string;
  indexes: number[];
  collected: boolean;
}

interface RecordedRun {
  stage: Stage;
  model: string;
  prompt_version: string;
  selection_hash: string;
  created_at: string;
  /** `index` of a batch item is the position in this list (the `p<index>` custom_id). */
  pages: { ed: string; file: string }[];
  batches: RecordedBatch[];
}

interface BatchRecord {
  schema_version: 1;
  runs: RecordedRun[];
}

function parseBatchRecord(text: string): BatchRecord {
  const bad = (): never => {
    throw new Error("unexpected layout");
  };
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw) || raw.schema_version !== 1 || !Array.isArray(raw.runs)) return bad();
  const runs = raw.runs.map((r: unknown): RecordedRun => {
    if (!isRecord(r) || (r.stage !== "scan" && r.stage !== "read")) return bad();
    if (typeof r.model !== "string" || typeof r.prompt_version !== "string" || typeof r.selection_hash !== "string") return bad();
    if (typeof r.created_at !== "string" || !Array.isArray(r.pages) || !Array.isArray(r.batches)) return bad();
    const pages = r.pages.map((p: unknown) => {
      if (!isRecord(p) || typeof p.ed !== "string" || typeof p.file !== "string") return bad();
      return { ed: p.ed, file: p.file };
    });
    const batches = r.batches.map((b: unknown): RecordedBatch => {
      if (!isRecord(b) || typeof b.id !== "string" || typeof b.collected !== "boolean" || !Array.isArray(b.indexes)) return bad();
      const indexes = b.indexes.map((n: unknown) => (typeof n === "number" && Number.isInteger(n) && n >= 0 && n < pages.length ? n : bad()));
      return { id: b.id, indexes, collected: b.collected };
    });
    return {
      stage: r.stage,
      model: r.model,
      prompt_version: r.prompt_version,
      selection_hash: r.selection_hash,
      created_at: r.created_at,
      pages,
      batches,
    };
  });
  return { schema_version: 1, runs };
}

/** Writes the record through a temp file and a rename. Runs with nothing left to collect are dropped. */
async function saveBatchRecord(file: string, record: BatchRecord): Promise<void> {
  const keep: BatchRecord = {
    schema_version: 1,
    runs: record.runs.filter((r) => r.batches.some((b) => !b.collected)),
  };
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(keep, null, 2)}\n`);
  try {
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

function selectionHash(stage: Stage, spec: ReaderRequestSpec, pages: readonly { ed: string; file: string }[]): string {
  const h = createHash("sha256");
  h.update(`${stage}\n${spec.model}\n${spec.promptVersion}\n`);
  for (const p of pages) h.update(`${p.ed}/${p.file}\n`);
  return h.digest("hex").slice(0, 16);
}

const pageId = (p: { ed: string; file: string }): string => JSON.stringify([p.ed, p.file]);

// ---------- the command ----------

export interface PrereadOptions {
  stage: Stage;
  /** The repository root: `data/ref/*.json` are read from it and `data/cache/preread_batches.json` is written in it. */
  repoRoot: string;
  /** The confirm-spend flag. */
  confirmSpend: boolean;
  /** The Reader_Cache store, or null when the Upstash pair is not configured (the command then exits 1). */
  kv: KvStore | null;
  /** The Anthropic key, from the environment of the run. Blank or absent: the command stops before any call. */
  apiKey: string | undefined;
  /** Builds the batch client from the key. Only main() passes the real one. */
  makeBatchClient: (apiKey: string) => BatchClient;
  /** S3 fetch (the global `fetch` in main()). */
  fetch: FetchLike;
  pageIndex: PageIndex;
  log: (line: string) => void;
  cacheLogger?: CacheLogger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  maxWaitMs?: number;
}

interface PageFailure {
  ed: string;
  file: string;
  type: string;
}

/**
 * The whole command. Returns the exit code: 0 for a dry run, nothing to do, or every selected Page written;
 * 1 for an invalid input, a missing store or key, a rejected submission, a Page that failed, or a run that did
 * not finish (a re-run resumes it).
 */
export async function runPreread(opts: PrereadOptions): Promise<number> {
  const { log, stage, pageIndex } = opts;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const spec = specOf(stage);
  const readText = (rel: string): Promise<string | null> => readFile(path.join(opts.repoRoot, rel), "utf8").then((t) => t, () => null);

  // 1. showcases.json (Requirements 13.1, 13.2).
  const showcases = checkShowcases(await readText(SHOWCASES_FILE), pageIndex);
  if (!showcases.ok) return refuse(log, SHOWCASES_FILE, showcases.problems);
  const eds = showcases.value;

  // 2. The counts against 21 and 20, and the warning (Requirements 13.3, 13.17).
  log(`Preread stage: ${stage} (model ${spec.model}, Prompt_Version ${spec.promptVersion})`);
  for (const city of CITY_ORDER) {
    const n = eds.filter((e) => e.city === city).length;
    log(`${CITY_LABEL[city]} Showcase_EDs: ${n} (expected ${EXPECTED_ED_COUNTS[city]})`);
  }
  for (const city of CITY_ORDER) {
    const n = eds.filter((e) => e.city === city).length;
    if (n !== EXPECTED_ED_COUNTS[city]) {
      log(`WARNING: ${CITY_LABEL[city]} has ${n} Showcase_EDs, expected ${EXPECTED_ED_COUNTS[city]}. Continuing`);
    }
  }

  // 3. showcase_pages.json, read stage only (Requirements 13.5, 13.6).
  let listed: Page[] = [];
  if (stage === "read") {
    const pages = checkShowcasePages(await readText(SHOWCASE_PAGES_FILE), pageIndex, eds);
    if (!pages.ok) return refuse(log, SHOWCASE_PAGES_FILE, pages.problems);
    listed = pages.value;
  }

  // 4. The cache store. Its credentials are never printed.
  if (opts.kv === null) {
    log("cannot run: the Upstash store is not configured in the environment (both the URL and the token are needed). Nothing was read or written");
    return 1;
  }
  const kv = opts.kv;
  const cache = createReaderCache(kv, opts.cacheLogger ?? consoleCacheLogger);

  // 5. The batch record of earlier runs.
  const recordFile = path.join(opts.repoRoot, BATCH_RECORD_FILE);
  const recordText = await readFile(recordFile, "utf8").then((t) => t, () => null);
  let record: BatchRecord = { schema_version: 1, runs: [] };
  if (recordText !== null) {
    try {
      record = parseBatchRecord(recordText);
    } catch {
      log(`cannot run: ${BATCH_RECORD_FILE} cannot be read. Fix or remove it (it lists batches that may still hold paid results). Nothing was submitted`);
      return 1;
    }
  }

  // 6. Selection (Requirements 13.4, 13.7, 13.8).
  const selection = stage === "scan" ? await selectScanPages(eds, pageIndex, cache) : await selectReadPages(listed, cache);
  const { selected, scanMissing } = selection;

  // Pages that an earlier, unfinished batch of this stage, model and Prompt_Version already covers.
  const resumable = record.runs.filter((r) => r.stage === stage && r.model === spec.model && r.prompt_version === spec.promptVersion);
  const pending = new Set<string>();
  for (const run of resumable) {
    for (const b of run.batches) if (!b.collected) for (const i of b.indexes) pending.add(pageId(run.pages[i]));
  }
  const alreadySubmitted = selected.filter((p) => pending.has(pageId(p)));
  const fresh = selected.filter((p) => !pending.has(pageId(p)));

  // 7. The count and the estimate, before anything else is done (Requirement 13.9).
  const cachedAlready = selection.candidates - selected.length - scanMissing.length;
  log(`candidate Pages: ${selection.candidates}; already cached: ${cachedAlready}; scan missing: ${scanMissing.length}`);
  log(`selected pages: ${selected.length}`);
  const t = ESTIMATE_TOKENS[stage];
  log(
    `estimated cost: ${usd(estimateMicro(stage, selected.length))} at the Batch_Price (50% of the normal price): ` +
      `${selected.length} pages x $${(perPageMicro(stage) / 1e6).toFixed(6)} (${t.input} in / ${t.output} out tokens per page)`,
  );
  if (alreadySubmitted.length > 0) {
    log(
      `${alreadySubmitted.length} of these are in a batch submitted by an earlier run (collected without new spend); ` +
        `new submission: ${fresh.length} pages, ${usd(estimateMicro(stage, fresh.length))}`,
    );
  }
  for (const p of scanMissing) log(`scan missing: ED ${p.ed} ${p.file}`);

  // 8. Nothing to do (Requirement 13.14), or a dry run (Requirement 13.10).
  if (selected.length === 0) {
    log('no Page needs work: every candidate Page is already cached or was skipped as "scan missing". No call was made');
    return 0;
  }
  if (!opts.confirmSpend) {
    log(`dry run: nothing was submitted and nothing was written. Add ${CONFIRM_FLAG} to submit these pages`);
    return 0;
  }

  // 9. The key (Requirement 13.18). Its value is never printed.
  const apiKey = (opts.apiKey ?? "").trim();
  if (apiKey === "") {
    log("cannot run: the Anthropic API key is missing from the environment. No call was made and nothing was written");
    return 1;
  }

  // 10. A store that drops writes would waste the paid results: check one write before spending.
  if (!(await storeAcceptsWrites(kv, now()))) {
    log("cannot run: the cache store did not return a test write. Nothing was submitted. Check the Upstash configuration");
    return 1;
  }

  let client: BatchClient;
  try {
    client = opts.makeBatchClient(apiKey);
  } catch (e) {
    log(`cannot run: the batch client could not be built: ${describeCause(e, [apiKey])}`);
    return 1;
  }

  const failures: PageFailure[] = [];
  const state = { written: 0, costMicro: 0, noUsage: 0, unfinished: false };
  const fail = (ref: { ed: string; file: string }, type: string): void => {
    failures.push({ ed: ref.ed, file: ref.file, type });
  };

  // 11. Submit the Pages no earlier batch covers (Requirement 13.11). Rejection: nothing is written (13.18).
  let newRun: RecordedRun | null = null;
  if (fresh.length > 0) {
    const refs = fresh.map((p) => ({ ed: p.ed, file: p.file }));
    newRun = {
      stage,
      model: spec.model,
      prompt_version: spec.promptVersion,
      selection_hash: selectionHash(stage, spec, refs),
      created_at: new Date(now()).toISOString(),
      pages: refs,
      batches: [],
    };
    const run = newRun;
    const persist = async (): Promise<void> => {
      await saveBatchRecord(recordFile, { schema_version: 1, runs: [...record.runs.filter((r) => r !== run), run] });
    };
    for (let g = 0; g < fresh.length; g += SUBMIT_GROUP_PAGES) {
      const items = await prepareGroup(fresh, g, stage, opts.fetch, fail);
      if (items.length === 0) continue;
      let handles;
      try {
        handles = await client.submit(spec, items);
      } catch (e) {
        const accepted = e instanceof BatchError ? e.submitted : [];
        for (const h of accepted) run.batches.push({ id: h.id, indexes: [...h.indexes], collected: false });
        if (run.batches.length > 0) await persist().catch(() => undefined);
        log(`submission failed: ${e instanceof BatchError ? e.message : describeCause(e, [apiKey])}`);
        log("nothing was written to the Reader_Cache" + (run.batches.length > 0 ? `; ${run.batches.length} batch(es) were accepted before the failure and are recorded in ${BATCH_RECORD_FILE}, so a re-run resumes them` : ""));
        return 1;
      }
      for (const h of handles) run.batches.push({ id: h.id, indexes: [...h.indexes], collected: false });
      try {
        await persist();
      } catch {
        log(`WARNING: ${BATCH_RECORD_FILE} could not be written; batch IDs: ${handles.map((h) => h.id).join(", ")}`);
      }
      log(`submitted ${items.length} pages in ${handles.length} batch(es): ${handles.map((h) => h.id).join(", ")}`);
    }
  }

  // 12. Poll and collect every unfinished batch of this stage: the resumed ones and the new ones.
  const toCollect: Array<{ run: RecordedRun; batch: RecordedBatch }> = [];
  for (const run of newRun === null ? resumable : [...resumable, newRun]) {
    for (const batch of run.batches) if (!batch.collected) toCollect.push({ run, batch });
  }
  const persistAll = (): Promise<void> => saveBatchRecord(recordFile, { schema_version: 1, runs: newRun === null ? record.runs : [...record.runs.filter((r) => r !== newRun), newRun] });

  const collectBatch = async (it: { run: RecordedRun; batch: RecordedBatch }): Promise<void> => {
    const { run, batch } = it;
    const expected = new Set(batch.indexes);
    const seen = new Set<number>();
    let cacheFailed = false;
    try {
      for await (const r of client.results(batch.id)) {
        if (r.index === null || !expected.has(r.index) || seen.has(r.index)) continue;
        seen.add(r.index);
        const ref = run.pages[r.index];
        const outcome = await storeResult(stage, spec, cache, ref, r, state);
        if (outcome === null) state.written += 1;
        else {
          fail(ref, outcome);
          if (outcome === "cache write failed") cacheFailed = true;
        }
      }
    } catch (e) {
      log(`reading the results of batch ${batch.id} failed: ${e instanceof BatchError ? e.message : describeCause(e, [apiKey])}`);
      state.unfinished = true;
      return;
    }
    for (const i of batch.indexes) if (!seen.has(i)) fail(run.pages[i], "no result in the batch");
    if (cacheFailed) {
      state.unfinished = true; // not marked collected: a re-run reads the results again
      return;
    }
    batch.collected = true;
    try {
      await persistAll();
    } catch {
      log(`WARNING: ${BATCH_RECORD_FILE} could not be updated`);
    }
  };

  let waiting = toCollect;
  const startedAt = now();
  const interval = opts.pollIntervalMs ?? POLL_INTERVAL_MS;
  const maxWait = opts.maxWaitMs ?? MAX_WAIT_MS;
  let errorRounds = 0;
  while (waiting.length > 0) {
    const still: typeof waiting = [];
    let anyError = false;
    for (const it of waiting) {
      let poll: BatchPoll;
      try {
        poll = await client.poll(it.batch.id);
      } catch (e) {
        anyError = true;
        log(`polling batch ${it.batch.id} failed: ${e instanceof BatchError ? e.message : describeCause(e, [apiKey])}`);
        still.push(it);
        continue;
      }
      if (poll.done) await collectBatch(it);
      else still.push(it);
    }
    errorRounds = anyError ? errorRounds + 1 : 0;
    waiting = still;
    if (waiting.length === 0) break;
    if (errorRounds >= MAX_POLL_ERROR_ROUNDS || now() - startedAt >= maxWait) {
      log(`stopped waiting for ${waiting.length} batch(es): ${waiting.map((w) => w.batch.id).join(", ")}. Re-run the command to resume`);
      state.unfinished = true;
      break;
    }
    log(`waiting for ${waiting.length} batch(es); next check in ${Math.round(interval / 1000)} s`);
    await sleep(interval);
  }

  // 13. The report (Requirement 13.13).
  log("--- report ---");
  log(`Pages selected: ${selected.length}`);
  log(`Pages written to the Reader_Cache: ${state.written}`);
  log(`Pages failed: ${failures.length}`);
  log(`Pages skipped as "scan missing": ${scanMissing.length}`);
  log(
    `actual cost: ${usd(state.costMicro)} at the Batch_Price, from the reported token usage` +
      (state.noUsage > 0 ? ` (${state.noUsage} result(s) reported no usage and are not counted)` : ""),
  );
  for (const f of failures) log(`FAILED: ED ${f.ed} ${f.file}: ${f.type}`);
  for (const p of scanMissing) log(`SKIPPED (scan missing): ED ${p.ed} ${p.file}`);
  if (state.unfinished) log(`the run did not finish; batches that still hold results stay in ${BATCH_RECORD_FILE}. Re-run the command to resume`);
  return failures.length === 0 && !state.unfinished ? 0 : 1;
}

function refuse(log: (line: string) => void, file: string, problems: readonly string[]): number {
  log(`cannot start: ${file} is not valid`);
  for (const p of problems) log(`  ${p}`);
  log("no Claude API call was made and nothing was written to the Reader_Cache");
  return 1;
}

/** One write and read-back on a throwaway key, so a store that drops writes is found before any money is spent. */
async function storeAcceptsWrites(kv: KvStore, nowMs: number): Promise<boolean> {
  const key = `${KEY_PREFIX}preread:probe`;
  const value = `probe-${nowMs}`;
  try {
    await kv.set(key, value, 60);
    return (await kv.get(key)) === value;
  } catch {
    return false;
  }
}

/** Fetches and crops one group of Pages with the runtime code. A Page that cannot be turned into images is a failure. */
async function prepareGroup(
  fresh: readonly Page[],
  start: number,
  stage: Stage,
  fetchFn: FetchLike,
  fail: (ref: { ed: string; file: string }, type: string) => void,
): Promise<BatchItem[]> {
  const group = fresh.slice(start, start + SUBMIT_GROUP_PAGES);
  const items: BatchItem[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const k = next++;
      if (k >= group.length) return;
      const page = group[k];
      const r = await fetchPage(page, { fetch: fetchFn });
      if (!r.ok) {
        fail(page, `image not fetched (${r.reason})`);
        continue;
      }
      try {
        items.push({ index: start + k, images: stage === "scan" ? await scanImages(r.bytes) : await readImages(r.bytes) });
      } catch {
        fail(page, "image not decodable");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCH_PARALLEL, group.length) }, worker));
  return items.sort((a, b) => a.index - b.index);
}

/**
 * Parses one batch result and writes it to the cache under the runtime key. Returns null when the Page was
 * written, else the failure type. Nothing is written for a failed result (Requirement 13.12).
 */
async function storeResult(
  stage: Stage,
  spec: ReaderRequestSpec,
  cache: ReaderCache,
  ref: { ed: string; file: string },
  r: BatchResultItem,
  state: { costMicro: number; noUsage: number },
): Promise<string | null> {
  if (r.type !== "succeeded") return r.type === "errored" ? `errored${r.errorType === undefined ? "" : ` (${r.errorType})`}` : r.type;
  if (r.usage === null) state.noUsage += 1;
  else {
    try {
      state.costMicro += usageCostMicro(spec.model, r.usage, true);
    } catch {
      state.noUsage += 1;
    }
  }
  if (stage === "scan") {
    const scan = parseScan(r.text, r.stopReason);
    if (scan === null) return r.stopReason === "max_tokens" ? "cut off at the output limit" : "does not parse against the schema";
    await cache.putScan(ref, scan);
    return (await cache.getScan(ref)) === null ? "cache write failed" : null;
  }
  const reading = parseReading(r.text, r.stopReason);
  if (reading === null) return r.stopReason === "max_tokens" ? "cut off at the output limit" : "does not parse against the schema";
  await cache.putReading(ref, postProcess(reading));
  return (await cache.getReading(ref)) === null ? "cache write failed" : null;
}

// ---------------------------------------------------------------------------------------------
// Command line

export interface Args {
  stage: Stage;
  confirmSpend: boolean;
}

export function parseArgs(argv: readonly string[]): Args | string {
  let stage: Stage | null = null;
  let confirmSpend = false;
  for (const a of argv) {
    if (a === CONFIRM_FLAG) confirmSpend = true;
    else if (a === "scan" || a === "read") {
      if (stage !== null) return `only one stage can be given, got "${stage}" and "${a}"`;
      stage = a;
    } else return `unknown argument: ${a}. Usage: preread <scan|read> [${CONFIRM_FLAG}]`;
  }
  return stage === null ? `missing stage. Usage: preread <scan|read> [${CONFIRM_FLAG}]` : { stage, confirmSpend };
}

/** The SDK is loaded on the first call, so building this object costs nothing and makes no request. */
function lazyBatchSdk(apiKey: string): AnthropicBatchSdkLike {
  type Loaded = { messages: { batches: AnthropicBatchSdkLike["messages"]["batches"] } };
  let loaded: Promise<Loaded> | null = null;
  const sdk = (): Promise<Loaded> => {
    loaded ??= import("@anthropic-ai/sdk").then((mod) => {
      const Ctor = (mod.default ?? (mod as unknown as { Anthropic: typeof mod.default }).Anthropic) as unknown as new (o: {
        apiKey: string;
        maxRetries: number;
      }) => Loaded;
      // maxRetries 0: a retried submission could create a second, paid batch. Polling failures are retried by the loop.
      return new Ctor({ apiKey, maxRetries: 0 });
    });
    return loaded;
  };
  return {
    messages: {
      batches: {
        create: async (params) => (await sdk()).messages.batches.create(params),
        retrieve: async (id) => (await sdk()).messages.batches.retrieve(id),
        results: async (id) => (await sdk()).messages.batches.results(id),
      },
    },
  };
}

/**
 * The only place that reads the environment and builds the real Upstash binding and the real batch client.
 * Loads app/.env.local through Next's own env loader. No value is printed.
 */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    console.error(args);
    return 2;
  }
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  nextEnv.loadEnvConfig(fileURLToPath(new URL("../", import.meta.url)));
  const env = process.env;

  let pageIndex: PageIndex;
  try {
    pageIndex = await createPageIndexLoader({ path: path.join(repoRoot, PAGE_INDEX_FILE) })();
  } catch {
    console.error(`cannot start: ${PAGE_INDEX_FILE} cannot be read`);
    return 1;
  }
  const creds = upstashCredentials(env);
  let kv: KvStore | null = null;
  if (creds !== null) {
    try {
      kv = new UpstashKv(creds.url, creds.token);
    } catch {
      kv = null; // a malformed URL or token: reported as "not configured", with no value
    }
  }
  return runPreread({
    stage: args.stage,
    repoRoot,
    confirmSpend: args.confirmSpend,
    kv,
    apiKey: env.ANTHROPIC_API_KEY,
    makeBatchClient: (key) => anthropicBatchClient(lazyBatchSdk(key), { redact: [key] }),
    fetch: (url, init) => fetch(url, init),
    pageIndex,
    log: (line) => console.log(line),
  });
}

// Runs only when this file is the entry point, never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`preread crashed: ${e instanceof Error ? e.name : "unknown error"}`);
      process.exitCode = 2;
    },
  );
}
