// Paid_Eval: re-records the Answer_Key pages with the LIVE models, through the runtime `scanPage` and `readPage`, and
// scores the new outputs as the Reader_Harness scores the committed ones.
// Spec: .kiro/specs/page-reader/design.md sections 14 and 20.5; requirements 15.1 to 15.8.
//
// PAID. THE OWNER OR COORDINATOR RUNS THIS EXPLICITLY, never an agent, hook, test or CI:
//
//     npm --prefix app run paid:eval-reader                                          # plan and estimate only, exit 0
//     npm --prefix app run paid:eval-reader -- --confirm-spend                       # the paid run
//     npm --prefix app run paid:eval-reader -- --confirm-spend --update-recordings   # the paid run, then replace the
//                                                                                    # committed recordings
//
// It is a separate file, not a flag of `eval-reader.ts`: the harness runs after every change and never calls the
// Anthropic API (design section 20.5). This file is the only code of the Reader_Harness family that can build the
// real client, and only `main()` does it.
//
// What it does:
//   1. Prints the planned calls, the Prompt_Version of each call type and the estimate (from the Price_Table).
//      Without --confirm-spend it stops there with exit 0, having made no call and written no file.
//      --update-recordings without --confirm-spend exits 1 for the same reason.
//   2. With --confirm-spend and an API key in the environment, calls `scanPage` (Address_Crop + Street_Crop, the
//      runtime SCAN_REQUEST) on every page of the house-number Answer_Key and `readPage` (the runtime READ_REQUEST)
//      on every page of the household Answer_Key. The Reader_Cache is a FileKv in `tests/results/tmp/`, one new file per
//      run, so nothing touches a shared cache and every planned page is a live call.
//   3. Writes each raw output to `tests/results/paid_eval/<run id>/` as it arrives (`scan/<tag>.json`,
//      `read/<tag>.json`), then the combined `pages_haiku_strip.json` and `households_sonnet.json` (the committed
//      recordings' names and shape, plus the raw response text) and `summary.json`. Files are created, never
//      overwritten, so an earlier paid run is never lost.
//   4. Prints the actual cost from the reported token usage, and scores the new outputs: house numbers (scan) and
//      surname / given-name Close_Match (read), next to the harness floors.
//   5. On any failure after the retry: the outputs already written stay, the failed pages are listed, the cost so far
//      is printed, exit 1, and the committed recordings are not touched.
//   6. Only with BOTH flags and no failed call: replaces `tests/baselines/pages_haiku_strip.json` and
//      `households_sonnet.json` with this run's outputs (temp file + rename). Run `npm --prefix app run eval:reader`
//      afterwards; `--update-baseline` there is a separate, explicit step.
//
// Hard stop on spend: at most two model calls per planned page (one try plus one retry), and no new call once the
// booked cost reaches twice the estimate.
//
// Importing this module has no side effects. `main()` runs only when this file is the entry point. Tests call
// `runPaidEval` with a mock client factory, a mock fetch and a temporary repository root; the money guard stays active.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { createReaderCache } from "../src/lib/reader/cache";
import { costMicro, usageCostMicro } from "../src/lib/reader/cost";
import type { FetchLike } from "../src/lib/reader/images";
import { FileKv } from "../src/lib/reader/kv/file";
import { anthropicClient, type CallGuard, type ModelClient, type ModelResult } from "../src/lib/reader/model";
import type { Page } from "../src/lib/reader/pageIndex";
import { createDeadline, createLocalAttemptLedger, type PageOpDeps } from "../src/lib/reader/pageOps";
import { READ_MODEL, READ_PROMPT_VERSION, SCAN_MODEL, SCAN_PROMPT_VERSION } from "../src/lib/reader/prompts";
import { readPage } from "../src/lib/reader/read";
import { scanPage } from "../src/lib/reader/scan";
import { GATED, HOUSEHOLD_RECORDINGS, SCAN_RECORDINGS } from "./eval-reader";
import { AdapterError, adaptHousehold, adaptScan, parseReadingValueForEval } from "./reader-eval/adapter";
import {
  scoreHouseNumbers,
  scoreHouseholds,
  type Fraction,
  type HouseNumbersKey,
  type HouseholdsKey,
} from "./reader-eval/score";

/** The Answer_Keys, relative to the repository root. */
export const HOUSE_KEY_FILE = "tests/fixtures/house_numbers_key.json";
export const HOUSEHOLDS_KEY_FILE = "tests/fixtures/households_key.json";
/** The committed recordings that `--update-recordings` replaces: the ones made with the runtime models. */
export const SCAN_RECORDING_FILE = SCAN_RECORDINGS.haiku_strip;
export const READ_RECORDING_FILE = HOUSEHOLD_RECORDINGS.sonnet;
/** Output root of the real run (gitignored). */
export const PAID_EVAL_DIR = "tests/results/paid_eval";
/** Scratch for the run's FileKv (gitignored). */
export const PAID_EVAL_TMP_DIR = "tests/results/tmp";

/**
 * Tokens of one call, for the estimate. Scan: the measured Haiku input of the Address_Crop (about 2,700) plus about 250
 * for the Street_Crop, and the mean measured output of the 29 Haiku recordings (1,311, rounded up). Read: the measured
 * Sonnet means of the 3 household recordings (5,545 in, 2,006 out, rounded up).
 */
export const SCAN_ESTIMATE_TOKENS = { input: 2950, output: 1350 } as const;
export const READ_ESTIMATE_TOKENS = { input: 5600, output: 2050 } as const;
/** One try plus one retry per planned page. */
export const CALLS_PER_PAGE_LIMIT = 2;
/** Pages processed at the same time. */
export const DEFAULT_CONCURRENCY = 4;
const MAX_ROUNDS = 2;
/** Name of the environment variable that holds the key. Only its value is secret; it is never printed. */
const KEY_VARIABLE = "ANTHROPIC_API_KEY";

const usd = (micro: number): string => `$${(micro / 1e6).toFixed(4)}`;
const ratioText = (f: Fraction): string => `${f.correct}/${f.scored} = ${f.scored === 0 ? "n/a" : (f.correct / f.scored).toFixed(3)}`;

// ---------------------------------------------------------------------------------------------
// Plan and estimate (pure)

export interface Plan {
  scanPages: number;
  readPages: number;
  plannedCalls: number;
  maxCalls: number;
  scanPerCallMicro: number;
  readPerCallMicro: number;
  estimateMicro: number;
  /** The estimate with one retry per page; also the spend stop. */
  maxSpendMicro: number;
  lines: string[];
}

export function buildPlan(scanPages: number, readPages: number): Plan {
  const scanPerCallMicro = costMicro(SCAN_MODEL, SCAN_ESTIMATE_TOKENS.input, SCAN_ESTIMATE_TOKENS.output);
  const readPerCallMicro = costMicro(READ_MODEL, READ_ESTIMATE_TOKENS.input, READ_ESTIMATE_TOKENS.output);
  const plannedCalls = scanPages + readPages;
  const estimateMicro = scanPages * scanPerCallMicro + readPages * readPerCallMicro;
  const maxCalls = plannedCalls * CALLS_PER_PAGE_LIMIT;
  const maxSpendMicro = estimateMicro * 2;
  const lines = [
    "Paid_Eval: re-records the Answer_Key pages with the live models through the runtime scan and read functions",
    `model call type scan: ${scanPages} pages, model ${SCAN_MODEL}, Prompt_Version ${SCAN_PROMPT_VERSION}, two images per call`,
    `model call type read: ${readPages} pages, model ${READ_MODEL}, Prompt_Version ${READ_PROMPT_VERSION}, one image per call`,
    `planned model calls: ${plannedCalls} (${scanPages} scan + ${readPages} read; at most ${maxCalls} with one retry per page)`,
    `estimated cost: ${usd(estimateMicro)} (scan ${scanPages} x ${usd(scanPerCallMicro)} at ${SCAN_ESTIMATE_TOKENS.input} in / ` +
      `${SCAN_ESTIMATE_TOKENS.output} out tokens, read ${readPages} x ${usd(readPerCallMicro)} at ${READ_ESTIMATE_TOKENS.input} in / ` +
      `${READ_ESTIMATE_TOKENS.output} out tokens); at most ${usd(maxSpendMicro)} with one retry per page, which is also the spend stop`,
  ];
  return { scanPages, readPages, plannedCalls, maxCalls, scanPerCallMicro, readPerCallMicro, estimateMicro, maxSpendMicro, lines };
}

// ---------------------------------------------------------------------------------------------
// Inputs

/** An input is missing or unusable. The message names it. */
export class PaidEvalInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaidEvalInputError";
  }
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

async function readJson(file: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new PaidEvalInputError(`cannot read ${what}: ${file}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new PaidEvalInputError(`${what} is not valid JSON: ${file}`);
  }
}

/** The sheets of an Answer_Key file: every entry that is not a `_` note. */
function sheetsOf<T>(raw: unknown, what: string): Record<string, T> {
  if (!isRecord(raw)) throw new PaidEvalInputError(`${what} is not an object`);
  return Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith("_"))) as Record<string, T>;
}

/** The NARA metadata file of a sheet tag (`il_01` -> `il.json`). Only the two states of the Answer_Keys. */
const STATE_OF_TAG: Record<string, string> = { il: "il.json", mi: "mi.json" };

/**
 * Resolves each key sheet to its Page (ED, file, S3 folder, image index) from the NARA metadata that
 * `data/fetch_data.sh` downloads (`data/nara/<state>.json`). The Page_Index of the app covers Manhattan and Boston
 * only, so the Chicago and Detroit pages come from the metadata, as `pipeline/lib.py` reads them.
 */
async function resolvePages(repoRoot: string, tags: readonly string[], key: HouseNumbersKey): Promise<Record<string, Page>> {
  const meta = new Map<string, Map<string, { folder: string; files: string[] }>>();
  const out: Record<string, Page> = {};
  for (const tag of tags) {
    const state = STATE_OF_TAG[tag.split("_")[0]];
    if (state === undefined) throw new PaidEvalInputError(`sheet ${tag}: no NARA metadata file is known for it`);
    let eds = meta.get(state);
    if (eds === undefined) {
      const file = path.join(repoRoot, "data", "nara", state);
      const raw = await readJson(file, "NARA metadata (run data/fetch_data.sh)");
      eds = new Map();
      const cities = isRecord(raw) && Array.isArray(raw["county/city"]) ? (raw["county/city"] as unknown[]) : [];
      for (const c of cities) {
        const list = isRecord(c) && Array.isArray(c.enumeration) ? (c.enumeration as unknown[]) : [];
        for (const e of list) {
          if (!isRecord(e) || typeof e.ed !== "string" || !isRecord(e.schedule_image)) continue;
          const si = e.schedule_image;
          if (typeof si.folder === "string" && Array.isArray(si.files) && si.files.every((f) => typeof f === "string")) {
            eds.set(e.ed, { folder: si.folder, files: si.files as string[] });
          }
        }
      }
      meta.set(state, eds);
    }
    const k = key[tag];
    const si = eds.get(k.ed);
    const file = si?.files[k.idx];
    if (si === undefined || file === undefined || !Number.isInteger(k.idx) || k.idx < 1) {
      throw new PaidEvalInputError(`ED ${k.ed} image ${k.idx} (sheet ${tag}) is not in the NARA metadata ${state}`);
    }
    out[tag] = { ed: k.ed, file, folder: si.folder, image_index: k.idx };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Model client capture and the local guard

/** Wraps a client and remembers every result, so the accepted call's raw text and the page's cost can be recorded. */
function capturing(inner: ModelClient): ModelClient & { results: ModelResult[] } {
  const c: ModelClient & { results: ModelResult[] } = {
    results: [],
    async call(req, timeoutMs) {
      const r = await inner.call(req, timeoutMs);
      c.results.push(r);
      return r;
    },
  };
  return c;
}

interface Spend {
  calls: number;
  /** Cost of the calls that reported their usage. */
  costMicro: number;
  /** Calls that ended without usage (a timeout, a network error): not priced, counted at their worst case for the stop. */
  unreportedCalls: number;
  unreportedWorstMicro: number;
}

/**
 * The local CallGuard: at most `maxCalls` calls, and no new call once the cost so far reaches `maxSpendMicro`. The
 * cost so far is the priced usage of the calls that reported it plus, for a call that ended without usage, the price
 * of a full `maxTokens` reply (its worst case), so a run of failing calls stops early instead of running to the cap.
 */
function localGuard(state: Spend, maxCalls: number, maxSpendMicro: number): CallGuard {
  return {
    async admitPage() {
      return null;
    },
    async admitCall(info) {
      if (state.calls >= maxCalls) return { ok: false, stop: "cap_calls" };
      if (state.costMicro + state.unreportedWorstMicro >= maxSpendMicro) return { ok: false, stop: "budget" };
      state.calls += 1;
      return { ok: true, ticket: costMicro(info.model, 0, info.maxTokens) };
    },
    async settle(ticket, report) {
      if (report.usage === null) {
        state.unreportedCalls += 1;
        state.unreportedWorstMicro += typeof ticket === "number" ? ticket : 0;
      } else {
        state.costMicro += usageCostMicro(report.model, report.usage);
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The run

export interface PaidEvalArgs {
  confirmSpend: boolean;
  updateRecordings: boolean;
}

export interface PaidEvalDeps {
  /** The repository root. Keys, NARA metadata and every output path are under it. */
  repoRoot: string;
  /** The process environment (main() passes `process.env`). Only the key variable is read. */
  env: Readonly<Record<string, string | undefined>>;
  /** S3 fetch (the global `fetch` in main()). */
  fetch: FetchLike;
  /** Builds the model client from the key. Only main() passes the real client. */
  makeClient: (apiKey: string) => ModelClient;
  /** The clock, in milliseconds. */
  now: () => number;
  log: (line: string) => void;
  /** Pages in flight at once. Default 4. */
  concurrency?: number;
}

type Kind = "scan" | "read";
interface Task {
  kind: Kind;
  tag: string;
  page: Page;
}
interface Failure {
  kind: Kind;
  tag: string;
  ed: string;
  reason: string;
}

/** The run id used in file names: the clock as a file-name-safe ISO time. */
const runIdOf = (nowMs: number): string => new Date(nowMs).toISOString().replace(/[:.]/g, "-");

/** Creates a new file; never overwrites. Returns false (and logs) when it cannot be written. */
async function createFile(file: string, text: string, log: (line: string) => void): Promise<boolean> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, { flag: "wx" });
    return true;
  } catch (e) {
    log(`cannot write ${file}: ${e instanceof Error ? e.message : "unknown error"}`);
    return false;
  }
}

/** Replaces `file` with `text` through a temp file in the same directory and a rename. */
async function replaceFile(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

const json = (v: unknown): string => JSON.stringify(v, null, 1);

/**
 * The whole command. Returns the exit code: 0 plan printed without confirmation, or the run finished with every call
 * succeeded; 1 `--update-recordings` without `--confirm-spend`, key missing, input error or a failed page.
 */
export async function runPaidEval(args: PaidEvalArgs, deps: PaidEvalDeps): Promise<number> {
  const { log, now, repoRoot } = deps;

  // 1. The Answer_Keys (read only). No network, no write.
  let houseKey: HouseNumbersKey;
  let hhKey: HouseholdsKey;
  try {
    houseKey = sheetsOf<HouseNumbersKey[string]>(await readJson(path.join(repoRoot, HOUSE_KEY_FILE), "house-number Answer_Key"), "house-number Answer_Key");
    hhKey = sheetsOf<HouseholdsKey[string]>(await readJson(path.join(repoRoot, HOUSEHOLDS_KEY_FILE), "household Answer_Key"), "household Answer_Key");
  } catch (e) {
    log(`cannot start: ${e instanceof PaidEvalInputError ? e.message : "an Answer_Key cannot be read"}`);
    return 1;
  }
  const scanTags = Object.keys(houseKey);
  const readTags = Object.keys(hhKey);

  // 2. The plan and the estimate, before anything else (Req 15.1).
  const plan = buildPlan(scanTags.length, readTags.length);
  for (const line of plan.lines) log(line);

  // 3. Without --confirm-spend: stop here (Req 15.2, 15.8). No call, no file.
  if (!args.confirmSpend) {
    if (args.updateRecordings) {
      log("--update-recordings needs --confirm-spend. Nothing was fetched, called or written; the committed recordings are unchanged");
      return 1;
    }
    log("not confirmed: add --confirm-spend to make the live model calls. Nothing was fetched, called or written");
    return 0;
  }

  // 4. The key (Req 15.3). Its value is never printed.
  const apiKey = (deps.env[KEY_VARIABLE] ?? "").trim();
  if (apiKey === "") {
    log("cannot run: the Anthropic API key is missing from the environment. No call was made");
    return 1;
  }

  // 5. Resolve the pages (no network).
  let pages: Record<string, Page>;
  try {
    pages = await resolvePages(repoRoot, scanTags, houseKey);
    for (const tag of readTags) {
      if (pages[tag] === undefined) throw new PaidEvalInputError(`household sheet ${tag} is not a sheet of the house-number Answer_Key`);
    }
  } catch (e) {
    log(`cannot start: ${e instanceof PaidEvalInputError ? e.message : "the page list cannot be built"}`);
    return 1;
  }

  // 6. The live run through the runtime functions (Req 15.4).
  const startedAt = now();
  const runId = runIdOf(startedAt);
  const runDir = path.join(repoRoot, PAID_EVAL_DIR, runId);
  const spend: Spend = { calls: 0, costMicro: 0, unreportedCalls: 0, unreportedWorstMicro: 0 };
  const guard = localGuard(spend, plan.maxCalls, plan.maxSpendMicro);
  const cache = createReaderCache(new FileKv(path.join(repoRoot, PAID_EVAL_TMP_DIR, `paid-eval-${runId}.kv.json`)));
  const attempts = createLocalAttemptLedger();
  const base = deps.makeClient(apiKey);

  const scanRecords: Record<string, Record<string, unknown>> = {};
  const readRecords: Record<string, Record<string, unknown>> = {};
  const failed: Failure[] = [];

  const tasks: Task[] = [
    ...scanTags.map((tag): Task => ({ kind: "scan", tag, page: pages[tag] })),
    ...readTags.map((tag): Task => ({ kind: "read", tag, page: pages[tag] })),
  ];

  const runTask = async (t: Task): Promise<void> => {
    const client = capturing(base);
    const pageDeps: PageOpDeps = { cache, model: client, guard, fetch: deps.fetch, attempts, now };
    const t0 = now();
    let reason = "";
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const deadline = createDeadline(now);
      let stop: string | null = null;
      let ok = false;
      let cached = false;
      let state: string;
      if (t.kind === "scan") {
        const r = await scanPage(t.page, pageDeps, deadline);
        state = r.state;
        ok = r.state === "scanned";
        cached = r.state === "scanned" && r.cached;
        if (r.state === "unscanned") stop = r.stop;
      } else {
        const r = await readPage(t.page, pageDeps, deadline);
        state = r.state;
        ok = r.state === "read";
        cached = r.state === "read" && r.cached;
        if (r.state === "unread") stop = r.stop;
      }
      if (ok) {
        const last = client.results[client.results.length - 1];
        if (cached || last === undefined || last.text === null) {
          reason = "accepted without a raw response";
          break;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(last.text);
        } catch {
          reason = "the accepted response is not JSON";
          break;
        }
        const payload = isRecord(parsed) ? parsed[t.kind === "scan" ? "entries" : "persons"] : undefined;
        if (!Array.isArray(payload)) {
          reason = "the accepted response has no list of entries";
          break;
        }
        const pageCostMicro = client.results.reduce((sum, r) => sum + (r.usage === null ? 0 : usageCostMicro(t.kind === "scan" ? SCAN_MODEL : READ_MODEL, r.usage)), 0);
        const record: Record<string, unknown> = {
          ed: t.page.ed,
          file: t.page.file,
          image_index: t.page.image_index,
          model: t.kind === "scan" ? SCAN_MODEL : READ_MODEL,
          prompt_version: t.kind === "scan" ? SCAN_PROMPT_VERSION : READ_PROMPT_VERSION,
          [t.kind === "scan" ? "entries" : "persons"]: payload,
          secs: Math.round(((now() - t0) / 1000) * 100) / 100,
          in: last.usage?.input ?? 0,
          out: last.usage?.output ?? 0,
          cost: pageCostMicro / 1e6,
          stop: last.stopReason,
          model_calls: client.results.length,
          ...(last.usage === null ? { usage_missing: true } : {}),
          response_text: last.text,
        };
        const written = await createFile(path.join(runDir, t.kind, `${t.tag}.json`), json(record), log);
        if (!written) {
          reason = "the output could not be written";
          break;
        }
        (t.kind === "scan" ? scanRecords : readRecords)[t.tag] = record;
        return;
      }
      if (state === "fetch_failed") reason = "the page image could not be fetched";
      else if (state === "scan_failed" || state === "read_failed") reason = "the model call failed after its retry";
      else reason = `stopped before it finished (${stop ?? "unknown"})`;
      // "unscanned"/"unread" because of the request deadline: one more round with a fresh deadline.
      if (stop !== "deadline") break;
    }
    failed.push({ kind: t.kind, tag: t.tag, ed: t.page.ed, reason });
  };

  const queue = [...tasks];
  const workers = Array.from({ length: Math.max(1, Math.min(deps.concurrency ?? DEFAULT_CONCURRENCY, tasks.length)) }, async () => {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) await runTask(t);
  });
  await Promise.all(workers);

  // 7. Combined files and summary (new files only).
  const ordered = <T>(tags: readonly string[], rec: Record<string, T>): Record<string, T> =>
    Object.fromEntries(tags.filter((t) => rec[t] !== undefined).map((t) => [t, rec[t]]));
  const scanOut = ordered(scanTags, scanRecords);
  const readOut = ordered(readTags, readRecords);
  if (Object.keys(scanOut).length > 0) await createFile(path.join(runDir, SCAN_RECORDING_FILE), json(scanOut), log);
  if (Object.keys(readOut).length > 0) await createFile(path.join(runDir, READ_RECORDING_FILE), json(readOut), log);
  failed.sort((a, b) => (a.kind === b.kind ? (a.tag < b.tag ? -1 : 1) : a.kind < b.kind ? -1 : 1));
  const rel = (f: string): string => path.relative(repoRoot, f).split(path.sep).join("/");
  log(`wrote raw outputs to ${rel(runDir)}/ (${Object.keys(scanOut).length} of ${scanTags.length} scan pages, ${Object.keys(readOut).length} of ${readTags.length} read pages)`);

  // 8. Cost, then failures (Req 15.5, 15.6).
  log(`model calls made: ${spend.calls}; actual cost: ${usd(spend.costMicro)}`);
  if (spend.unreportedCalls > 0) {
    log(`${spend.unreportedCalls} call(s) ended without reported usage and are not in that figure (at most ${usd(spend.unreportedWorstMicro)} if billed in full)`);
  }
  for (const f of failed) log(`FAILED ${f.kind} page ${f.tag} (ED ${f.ed}): ${f.reason}; nothing was recorded for it`);

  // 9. Score the new outputs as the harness does (Req 15.5).
  await scoreOutputs();

  await createFile(
    path.join(runDir, "summary.json"),
    json({
      run_id: runId,
      scan_model: SCAN_MODEL,
      scan_prompt_version: SCAN_PROMPT_VERSION,
      read_model: READ_MODEL,
      read_prompt_version: READ_PROMPT_VERSION,
      planned_calls: plan.plannedCalls,
      model_calls_made: spend.calls,
      estimate_micro: plan.estimateMicro,
      actual_cost_micro: spend.costMicro,
      unreported_calls: spend.unreportedCalls,
      unreported_worst_micro: spend.unreportedWorstMicro,
      update_recordings_requested: args.updateRecordings,
      recorded: { scan: Object.keys(scanOut), read: Object.keys(readOut) },
      failed,
    }),
    log,
  );

  // 10. The committed recordings (Req 15.6, 15.7).
  const complete = failed.length === 0 && Object.keys(scanOut).length === scanTags.length && Object.keys(readOut).length === readTags.length;
  if (args.updateRecordings) {
    if (complete) {
      const dir = path.join(repoRoot, "tests", "baselines");
      await replaceFile(path.join(dir, SCAN_RECORDING_FILE), json(scanOut));
      await replaceFile(path.join(dir, READ_RECORDING_FILE), json(readOut));
      log(`replaced the committed recordings tests/baselines/${SCAN_RECORDING_FILE} and tests/baselines/${READ_RECORDING_FILE}`);
      log("next: npm --prefix app run eval:reader (free); --update-baseline there is a separate, explicit step");
    } else {
      log("the committed recordings are unchanged: --update-recordings replaces them only when every call succeeded");
    }
  } else if (complete) {
    log("the committed recordings are unchanged (pass --update-recordings together with --confirm-spend to replace them)");
  }
  return complete ? 0 : 1;

  /** Prints the harness measures for the pages that were recorded. A page that failed is not scored. */
  async function scoreOutputs(): Promise<void> {
    try {
      const scanDone = scanTags.filter((t) => scanRecords[t] !== undefined);
      if (scanDone.length > 0) {
        const scans = Object.fromEntries(scanDone.map((t) => [t, adaptScan(scanRecords[t], { ed: houseKey[t].ed, page: t })]));
        const house = scoreHouseNumbers(houseKey, scans, { tags: scanDone }).counts;
        const g = GATED.find((x) => x.id === "haiku_house");
        log(
          `scored scan [${SCAN_MODEL}] house numbers: ${ratioText({ correct: house.house_ok, scored: house.house_entries })} | ` +
            `floor ${g === undefined ? "none" : g.floor.correct / g.floor.scored} | ${scanDone.length} of ${scanTags.length} pages`,
        );
        log(`       units: ${ratioText({ correct: house.unit_ok, scored: house.entries })} | missed lines: ${house.missed} | extra lines: ${house.extra}`);
      } else {
        log("scored scan: no page was recorded");
      }
      const readDone = readTags.filter((t) => readRecords[t] !== undefined);
      if (readDone.length > 0) {
        const readings = Object.fromEntries(
          readDone.map((t) => {
            const ref = { ed: houseKey[t].ed, page: t };
            const parsed = parseReadingValueForEval(adaptHousehold(readRecords[t], ref));
            if (parsed === null) throw new AdapterError(ref, "the household reading does not pass the reading parser");
            return [t, parsed];
          }),
        );
        const hh = scoreHouseholds(hhKey, readings, { tags: readDone });
        for (const [id, field] of [["sonnet_surname_close", "surname_close"], ["sonnet_given_close", "given_close"]] as const) {
          const g = GATED.find((x) => x.id === id);
          log(
            `scored read [${READ_MODEL}] ${field.replace("_", " ")}: ${ratioText(hh.fields[field])} | ` +
              `floor ${g === undefined ? "none" : g.floor.correct / g.floor.scored} | ${readDone.length} of ${readTags.length} pages`,
          );
        }
        log(`       missed persons: ${hh.missed_persons}`);
      } else {
        log("scored read: no page was recorded");
      }
    } catch (e) {
      log(`recorded, but the outputs could not be scored: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Command line

export function parseArgs(argv: readonly string[]): PaidEvalArgs | string {
  const out: PaidEvalArgs = { confirmSpend: false, updateRecordings: false };
  for (const a of argv) {
    if (a === "--confirm-spend") out.confirmSpend = true;
    else if (a === "--update-recordings") out.updateRecordings = true;
    else return `unknown argument: ${a}. Supported: --confirm-spend, --update-recordings`;
  }
  return out;
}

/**
 * Entry point only. This is the one place that builds the real Anthropic client (`anthropicClient`), and it does so
 * lazily through `makeClient`, after `runPaidEval` has printed the plan, seen `--confirm-spend` and found a key.
 * Loads `app/.env.local` with Next's own env loader first (values already in the environment win).
 */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    console.error(args);
    return 2;
  }
  nextEnv.loadEnvConfig(fileURLToPath(new URL("../", import.meta.url)));
  return runPaidEval(args, {
    repoRoot: fileURLToPath(new URL("../../", import.meta.url)),
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    makeClient: (key) => anthropicClient(key),
    now: Date.now,
    log: (line) => console.log(line),
  });
}

// Runs only when this file is the entry point (`tsx scripts/paid-eval-reader.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`paid-eval-reader crashed: ${e instanceof Error ? e.message : "unknown error"}`);
      process.exitCode = 2;
    },
  );
}
