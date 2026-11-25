// NYC_Boston_Paid_Eval: records the live scan of the 2 NYC_Boston_Key pages (Manhattan ED 31-533 sheet 7 and
// Boston ED 15-1029 image 10) so the Reader_Harness can score the Manhattan and Boston reading format offline.
// Spec: .kiro/specs/page-reader/design.md section 20.4; requirements 15.10 to 15.17.
//
// PAID. THE OWNER OR COORDINATOR RUNS THIS EXPLICITLY, never an agent, hook, test or CI:
//
//     npm --prefix app run record:nyc-boston -- --confirm-spend
//
// It calls the live Scan_Model (claude-haiku-5-5) on 2 pages, about $0.0015 for the two calls and at most about
// $0.0030 with one retry each (the estimate is printed first, from the Price_Table). Without --confirm-spend it prints the
// plan and the estimate, then REFUSES: exit 1, no network request, no file written. It needs the Anthropic API key
// variable in the environment of the run (see main() at the end); the key is never printed.
//
// What it does with --confirm-spend:
//   - fetches the 2 page images from the public S3 bucket, then calls the runtime `scanPage` (the same prompt,
//     schema, Address_Crop + Street_Crop two-image request and retry rule) on those 2 pages only. No Read_Model and
//     no Header_Model call;
//   - writes ONE new file, tests/baselines/pages_haiku_nyc_boston.json, with an exclusive create, so an existing
//     recording is never overwritten. If that file already exists it makes no call and writes nothing;
//   - hard stop on spend: at most 4 model calls in total (2 pages x 1 try + 1 retry).
//
// Importing this module has no side effects: main() runs only when this file is the entry point. Tests call
// `runRecordNycBoston` with a mock model client and a mock fetch; the money guard stays active in every test.
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { createReaderCache } from "../src/lib/reader/cache";
import { costMicro, usageCostMicro, worstMicro } from "../src/lib/reader/cost";
import type { FetchLike } from "../src/lib/reader/images";
import { MemoryKv } from "../src/lib/reader/kv/memory";
import { anthropicClient, type CallGuard, type ModelClient, type ModelResult } from "../src/lib/reader/model";
import { createPageIndexLoader, type Page, type PageIndex } from "../src/lib/reader/pageIndex";
import { createDeadline, createLocalAttemptLedger, type PageOpDeps } from "../src/lib/reader/pageOps";
import { SCAN_MODEL, SCAN_PROMPT_VERSION } from "../src/lib/reader/prompts";
import { scanPage } from "../src/lib/reader/scan";
import {
  NYC_KEY_FILE,
  NYC_RECORDINGS_FILE,
  NYC_RECORDINGS_SCHEMA_VERSION,
  NycBostonInputError,
  adaptNycBostonPage,
  cityOfState,
  nycBostonSummaryLines,
  parseNycBostonKey,
  parseNycBostonRecordings,
  loadNycContexts,
  scoreNycBoston,
  serializeNycBostonRecordings,
  sha256Hex,
  type NycBostonKey,
  type NycBostonRecordingPage,
  type NycBostonRecordings,
} from "./reader-eval/nycBoston";

/** Hard stop on spend: 2 pages x (1 try + 1 retry). */
export const MAX_MODEL_CALLS = 4;
/** Tokens of one scan call at the measured counts (2,700 in / 900 out) plus about 250 for the Street_Crop. */
export const ESTIMATE_TOKENS = { input: 2950, output: 900 } as const;
const MAX_ROUNDS = 2;

const usd = (micro: number): string => `$${(micro / 1e6).toFixed(4)}`;

export interface RecordOptions {
  repoRoot: string;
  /** The `--confirm-spend` flag. */
  confirmSpend: boolean;
  /** The key of the model API, from the environment of the run. Blank or absent: the command stops before any call. */
  apiKey: string | undefined;
  /** S3 fetch (the global `fetch` in main()). */
  fetch: FetchLike;
  /** Builds the model client from the key. Only main() passes the real client. */
  makeClient: (apiKey: string) => ModelClient;
  pageIndex: PageIndex;
  log: (line: string) => void;
  now?: () => number;
  /** Where the interpretation context of the final scoring is read from (offline). Default `<repoRoot>/data`. */
  dataRoot?: string;
}

/** A model client that remembers what its calls returned, so the raw response can be recorded. */
function capturing(inner: ModelClient): ModelClient & { last: ModelResult | null } {
  const c: ModelClient & { last: ModelResult | null } = {
    last: null,
    async call(req, timeoutMs) {
      const r = await inner.call(req, timeoutMs);
      c.last = r;
      return r;
    },
  };
  return c;
}

/** The local CallGuard: at most MAX_MODEL_CALLS calls, every call booked at its usage cost (worst case if unknown). */
function localGuard(state: { calls: number; costMicro: number }): CallGuard {
  return {
    async admitPage() {
      return null;
    },
    async admitCall(info) {
      if (state.calls >= MAX_MODEL_CALLS) return { ok: false, stop: "cap_calls" };
      state.calls += 1;
      return {
        ok: true,
        ticket: worstMicro(info.model, info.imageWidth, info.imageHeight, info.maxTokens, info.extraImages),
      };
    },
    async settle(ticket, report) {
      const worst = typeof ticket === "number" ? ticket : 0;
      state.costMicro += report.usage === null ? worst : usageCostMicro(report.model, report.usage);
    },
  };
}

/** Resolves the key pages to Page_Index pages. Throws NycBostonInputError naming the page. */
function resolvePages(key: NycBostonKey, index: PageIndex): Record<string, Page> {
  const out: Record<string, Page> = {};
  for (const [tag, k] of Object.entries(key)) {
    const page = index.pages(cityOfState(k.state), k.ed).find((p) => p.image_index === k.idx);
    if (page === undefined) throw new NycBostonInputError(`ED ${k.ed} image ${k.idx} (page ${tag}) is not in the Page_Index`);
    if (k.file !== undefined && page.file !== k.file) {
      throw new NycBostonInputError(`ED ${k.ed} page ${tag}: the key names file ${k.file}, the Page_Index has ${page.file} at image ${k.idx}`);
    }
    out[tag] = page;
  }
  return out;
}

/**
 * The whole command. Returns the exit code: 0 both pages recorded (or both already recorded), 1 refused, key
 * missing, input error, a failed page or an incomplete existing file.
 */
export async function runRecordNycBoston(opts: RecordOptions): Promise<number> {
  const { log } = opts;
  const now = opts.now ?? Date.now;
  const keyFile = path.join(opts.repoRoot, NYC_KEY_FILE);
  const recFile = path.join(opts.repoRoot, NYC_RECORDINGS_FILE);

  // 1. Inputs: the key and the Page_Index pages. No network.
  let keyBytes: Buffer;
  let key: NycBostonKey;
  let pages: Record<string, Page>;
  try {
    keyBytes = await readFile(keyFile);
    key = parseNycBostonKey(keyBytes.toString("utf8"));
    pages = resolvePages(key, opts.pageIndex);
  } catch (e) {
    log(`cannot start: ${e instanceof NycBostonInputError ? e.message : `cannot read the NYC_Boston_Key ${NYC_KEY_FILE}`}`);
    return 1;
  }
  const tags = Object.keys(key);
  const existing = await readFile(recFile).then((b) => b, () => null);

  // 2. The plan and the estimate, before anything else (Req 15.10).
  const planned = existing === null ? tags.length : 0;
  const perCall = costMicro(SCAN_MODEL, ESTIMATE_TOKENS.input, ESTIMATE_TOKENS.output);
  log(`NYC_Boston_Paid_Eval: scan model ${SCAN_MODEL}, scan Prompt_Version ${SCAN_PROMPT_VERSION}`);
  log(`planned model calls: ${planned} (one per page without a recording; at most ${MAX_MODEL_CALLS} with retries)`);
  log(
    `estimated cost: ${usd(planned * perCall)} (about ${usd(perCall)} per page at ${ESTIMATE_TOKENS.input} in / ` +
      `${ESTIMATE_TOKENS.output} out tokens, Street_Crop included); at most ${usd(planned * perCall * 2)} with one retry per page`,
  );

  // 3. Refuse without the flag (Req 15.11): no network, no file.
  if (!opts.confirmSpend) {
    log("refusing: --confirm-spend is required to make the live model calls. Nothing was fetched or written");
    return 1;
  }

  // 4. The key (Req 15.12). Its value is never printed.
  const apiKey = (opts.apiKey ?? "").trim();
  if (apiKey === "") {
    log("cannot run: the Anthropic API key is missing from the environment. No call was made");
    return 1;
  }

  // 5. An existing recordings file: no call, nothing written (Req 15.15).
  if (existing !== null) {
    let recs: NycBostonRecordings | null = null;
    try {
      recs = parseNycBostonRecordings(existing.toString("utf8"), key);
    } catch (e) {
      log(`cannot use the existing ${NYC_RECORDINGS_FILE}: ${e instanceof Error ? e.message : "unreadable"}`);
      return 1;
    }
    let complete = true;
    for (const tag of tags) {
      if (recs.pages[tag] !== undefined) log(`page ${tag} (ED ${key[tag].ed}): recording exists`);
      else {
        complete = false;
        log(`page ${tag} (ED ${key[tag].ed}): missing from the existing file; remove the file by hand to re-record both pages`);
      }
    }
    return complete ? 0 : 1;
  }

  // 6. Scan the pages with the runtime path (Req 15.13).
  const spend = { calls: 0, costMicro: 0 };
  const guard = localGuard(spend);
  const results: Record<string, NycBostonRecordingPage> = {};
  const failed: string[] = [];

  await Promise.all(
    tags.map(async (tag) => {
      const page = pages[tag];
      const client = capturing(opts.makeClient(apiKey));
      const deps: PageOpDeps = {
        cache: createReaderCache(new MemoryKv()),
        model: client,
        guard,
        fetch: opts.fetch,
        attempts: createLocalAttemptLedger(),
        now,
      };
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const r = await scanPage(page, deps, createDeadline(now));
        if (r.state === "scanned") {
          const last = client.last;
          if (last === null || last.text === null) break;
          results[tag] = {
            ed: page.ed,
            file: page.file,
            image_index: page.image_index,
            response_text: last.text,
            stop_reason: last.stopReason,
            usage: last.usage === null ? null : { input: last.usage.input, output: last.usage.output },
            cost_micro: last.usage === null ? 0 : usageCostMicro(SCAN_MODEL, last.usage),
          };
          return;
        }
        if (r.state === "fetch_failed" || r.state === "scan_failed") break;
        // "unscanned": the deadline stopped a retry (or the guard stopped it). One more round with a fresh deadline.
        if (r.stop !== "deadline") break;
      }
      failed.push(tag);
    }),
  );

  // 7. Write the NEW file with an exclusive create (Req 15.14, 15.15), then report.
  const recorded = Object.keys(results);
  if (recorded.length > 0) {
    const file: NycBostonRecordings = {
      schema_version: NYC_RECORDINGS_SCHEMA_VERSION,
      key_sha256: sha256Hex(keyBytes),
      scan_model: SCAN_MODEL,
      scan_prompt_version: SCAN_PROMPT_VERSION,
      pages: Object.fromEntries(tags.filter((t) => results[t] !== undefined).map((t) => [t, results[t]])),
    };
    const text = serializeNycBostonRecordings(file);
    await writeNewFile(recFile, text);
    log(`wrote ${NYC_RECORDINGS_FILE} (${recorded.length} of ${tags.length} pages)`);
    if (recorded.length === tags.length) {
      try {
        const written = parseNycBostonRecordings(text, key);
        const scans = Object.fromEntries(tags.map((t) => [t, adaptNycBostonPage(written.pages[t], t, key[t].ed)]));
        const ctxOf = await loadNycContexts(key, opts.dataRoot ?? path.join(opts.repoRoot, "data"));
        for (const line of nycBostonSummaryLines(scoreNycBoston(key, scans, ctxOf), written, SCAN_PROMPT_VERSION)) log(line);
      } catch (e) {
        log(`recorded, but a response could not be scored: ${e instanceof Error ? e.message : "unknown error"}`);
      }
    }
  }
  log(`model calls made: ${spend.calls}; actual cost: ${usd(spend.costMicro)}`);
  for (const tag of failed) log(`page ${tag} (ED ${key[tag].ed}): FAILED after its retry; nothing was recorded for it`);
  return failed.length === 0 ? 0 : 1;
}

/** Writes `text` to a temp file, then hard-links it to `file`: an existing `file` is never overwritten (EEXIST). */
async function writeNewFile(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text, { flag: "wx" });
  try {
    await link(tmp, file);
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------------
// Command line

export interface Args {
  confirmSpend: boolean;
}

export function parseArgs(argv: readonly string[]): Args | string {
  const out: Args = { confirmSpend: false };
  for (const a of argv) {
    if (a === "--confirm-spend") out.confirmSpend = true;
    else return `unknown argument: ${a}. Supported: --confirm-spend`;
  }
  return out;
}

/**
 * KEY SOURCE: added by the coordinator (the workspace guard keeps agents from writing key-reading code). Loads
 * app/.env.local via Next's own env loader and reads the key from the environment; it is never printed or logged.
 */
function readApiKey(): string | undefined {
  nextEnv.loadEnvConfig(fileURLToPath(new URL("../", import.meta.url)));
  return process.env.ANTHROPIC_API_KEY;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    console.error(args);
    return 2;
  }
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const pageIndex = await createPageIndexLoader({ path: path.join(repoRoot, "data", "ref", "page_index.json") })();
  return runRecordNycBoston({
    repoRoot,
    confirmSpend: args.confirmSpend,
    apiKey: readApiKey(),
    fetch: (url, init) => fetch(url, init),
    makeClient: (key) => anthropicClient(key),
    pageIndex,
    log: (line) => console.log(line),
  });
}

// Runs only when this file is the entry point (`tsx scripts/record-nyc-boston.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`record-nyc-boston crashed: ${e instanceof Error ? e.message : "unknown error"}`);
      process.exitCode = 2;
    },
  );
}
