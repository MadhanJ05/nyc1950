// Request handlers of the page reader: Request in, Response out.
// Spec: .kiro/specs/page-reader/design.md, sections 1, 9, 16 and 17; requirements 1.2, 1.3, 6.9, 8.3, 8.5-8.8, 12.7, 18.1, 18.9-18.15.
//
// No environment access and no data of its own: every dependency arrives in `ReaderDeps`, and the route files
// (task 9.2) are the only reader files that read the process environment. The handlers never throw.
//
// HTTP
//   POST lookup, scan, read   200 JSON; 400 `invalid_request`; 503 `reader_unavailable`; 500 `internal`.
//                             Every one has `Cache-Control: no-store`.
//   GET line crop             200 `image/jpeg` with 30-day headers when `g` is the current Geometry_Version and
//                             `no-store` otherwise; 404 `not_found` (bad line, unknown page or
//                             suppressed line, all with the same body and no S3 request); 502 `source_unavailable`
//                             (S3 failed or took over 8 s) with `no-store`; 503 `reader_unavailable` when the
//                             Page_Index or the Suppression_List cannot be loaded (nothing is served unchecked).
//
// Errors carry fixed messages. A body or a log line never holds an error message, a person value, the address,
// a header or a secret.
//
//   GET header crop           Same status rules as the line crop: 200 `image/jpeg` with 30-day headers; 404 `not_found`
//                             (unknown page, or a header on the Suppression_List, no S3 request);
//                             502 `source_unavailable` with `no-store`; 503 when the Suppression_List cannot be
//                             loaded. No model call.
//
// `handleRead` starts the household read and the header read of each Page together (Req 18.1, 18.11). A header that
// fails or is refused adds its notice and changes nothing else (Req 18.9, 18.10).

import type { KvStore, ReaderCache } from "./cache";
import { headerSuppressionKey, renderLineCrop, suppressionKey, type LineCropRender, type SuppressionSet } from "./evidence";
import { admitLookup } from "./lookupLimit";
import { readHeader, type ReadHeaderResult } from "./header";
import { ensurePageGeometry } from "./geometryOps";
import { BOX_HEADER, fetchPage, makeCrop, type FetchLike } from "./images";
import { GEOMETRY_VERSION } from "./lineGeometry";
import { isPageSize, maskRects, renderPage, renderStrip, suppressedLinesOf, headerSuppressed, withheld } from "../images/pageImage";
import {
  assembleResult,
  loadLookup,
  loadLookupInputs,
  progress,
  planOf,
  scannedEds,
  startLookup,
  stopFromCounters,
  stopNotice,
  type KnownStreetSets,
  type LookupCounters,
  type LookupStop,
  type ReadingCoverageSource,
} from "./lookup";
import type { AliasIndex } from "./match";
import type { CallGuard, GuardStop, ModelClient } from "./model";
import { ReaderUnavailableError, isReaderUnavailable, type PageIndex } from "./pageIndex";
import { createAttemptLedger, createDeadline, type PageOpDeps } from "./pageOps";
import { readPage } from "./read";
import { safeLog, type LogEvent, type ReaderLogger } from "./log";
import { scanPage } from "./scan";
import { knownStreetsFor, type KnownStreetsLoader } from "./streetNames";
import type { LookupRecord, Notice, ReadResponse, ScanResponse } from "./types";
import { peekLookupId, validateLookupRequest, validateReadRequest, validateScanRequest } from "./validate";

// ---------- constants ----------

/** Request bodies are small (16 file names, or an address). Anything larger is refused unread. */
export const MAX_BODY_BYTES = 8192;
/** A line crop may be kept by the CDN for 30 days (Req 8.3). */
export const LINE_CROP_CACHE_CONTROL = "public, max-age=2592000, s-maxage=2592000, immutable";
/** A Header_Crop may be kept by the CDN for 30 days (Req 18.13). Same value as the line crop. */
export const HEADER_CROP_CACHE_CONTROL = LINE_CROP_CACHE_CONTROL;
/** The S3 fetch of a line crop or header crop request gives up after this long (Req 8.6, 18.15). */
export const LINE_FETCH_TIMEOUT_MS = 8000;

const LINE_RE = /^([1-9]|[12]\d|30)$/;

// ---------- dependencies ----------

export interface ReaderDeps {
  /** Rejects with `ReaderUnavailableError` when the Page_Index file is missing or unparseable (Req 2.4). */
  pageIndex: () => Promise<PageIndex>;
  aliases: () => Promise<AliasIndex>;
  /**
   * The Known_Street_Set of an ED (`loadKnownStreets`), or `null` when it cannot be built. Absent in tests that do not
   * bind it: then no snap and no log. `knownStreetsFor` (streetNames.ts) adds the once-per-ED-per-Lookup log.
   */
  knownStreets?: KnownStreetsLoader;
  /** Loaded fresh for every result, so a removal is honored on the next request. A failure serves nothing. */
  suppressions: () => Promise<SuppressionSet>;
  /** Reader_Cache (Upstash in the routes, MemoryKv in tests). */
  cache: ReaderCache;
  /** Lookup store, attempt ledger and counters. */
  store: KvStore;
  /** Null when no API key is configured: cached pages are served and nothing else is attempted. */
  model: ModelClient | null;
  /** The page cap reported to the client with every Lookup (Req 23.6); `bindReader` sets it from the limits. Default 200. */
  pageCap?: number;
  /** The guard of one Lookup: `createCostGuard` (cost.ts) bound to the lookup's Id, the limits and the store. */
  createGuard: (lookupId: string) => CallGuard;
  /** The image fetcher (S3). The global `fetch` fits. */
  fetch: FetchLike;
  /** Milliseconds. */
  now: () => number;
  log: ReaderLogger;
  /** A fresh 22-character base64url Lookup_Id. Default: 128 random bits. */
  randomId?: () => string;
  /**
   * `REMOVAL_HASH_SECRET`, trimmed: the key of the Client_Key HMAC. `bindReader` always sets the field: a string, or
   * `null` when the variable is unset or blank, and then a New_Lookup is answered 503 `reader_unavailable` (experience
   * Req 29.5; a Cache_Served_Lookup never needs it). Absent (`undefined`) means no limiter is configured: only
   * `ReaderDeps` built by hand (tests that do not test the limit) leave it out, and no New_Lookup is counted or refused.
   */
  secret?: string | null;
  /** What the Client_Key is made of. Default: the caller's address. Fixture_Mode replaces it with a fixed value per street. */
  limitIdentity?: (req: Request, streetKey: string) => string;
  /**
   * The coverage of a cached Household_Reading that is not the Household_Crop (nyc-map Req 1.2). Only Fixture_Mode binds
   * it (the Household_Fixture's transcribed lines). Absent: every reading covers lines 1 to 30.
   */
  readingCoverage?: ReadingCoverageSource;
}

// ---------- responses ----------

export type ErrorCode = "invalid_request" | "rate_limited" | "reader_unavailable" | "source_unavailable" | "not_found" | "withheld" | "internal";

/** Fixed texts, so no error message (and nothing it might contain) reaches a client. */
const MESSAGES: Record<ErrorCode, string> = {
  invalid_request: "The request is not valid.",
  rate_limited: "Too many requests right now. Please wait a minute and try again.",
  reader_unavailable: "The page reader is not available right now. Please try again later.",
  source_unavailable: "The census page image could not be loaded right now. Please try again later.",
  not_found: "No such page or line.",
  withheld: "This page is withheld at the request of a person on it.",
  internal: "Something went wrong. Please try again.",
};

export interface ErrorBody {
  error: ErrorCode;
  message: string;
  invalid_fields?: string[];
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } as const;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function errorResponse(code: ErrorCode, status: number, invalid_fields?: string[]): Response {
  const body: ErrorBody = { error: code, message: MESSAGES[code] };
  if (invalid_fields) body.invalid_fields = invalid_fields;
  return json(body, status);
}

/**
 * The 503 `reader_unavailable` response with its fixed message. Used by the route files when the reader cannot be
 * bound (task 9.2: a misconfigured store, or no durable store on Vercel). It names no value and no variable.
 */
export function readerUnavailableResponse(): Response {
  return errorResponse("reader_unavailable", 503);
}

const log = (deps: ReaderDeps, e: LogEvent): void => safeLog(deps.log, e);

/** The response for an error that escaped a handler: 503 for an unavailable reader, 500 otherwise. */
function fromError(deps: ReaderDeps, err: unknown, ctx: Pick<LogEvent, "lookup_id"> = {}): Response {
  if (isReaderUnavailable(err)) {
    log(deps, { code: "reader_unavailable", ...ctx });
    return errorResponse("reader_unavailable", 503);
  }
  log(deps, { code: "internal_error", ...ctx }); // the error and its message are never logged
  return errorResponse("internal", 500);
}

function rejected(deps: ReaderDeps, fields: string[], ctx: Pick<LogEvent, "lookup_id"> = {}): Response {
  log(deps, { code: "invalid_request", count: fields.length, ...ctx });
  return errorResponse("invalid_request", 400, fields);
}

function notFound(deps: ReaderDeps): Response {
  log(deps, { code: "not_found" }); // no parameter of the request is logged
  return errorResponse("not_found", 404);
}

// ---------- request body ----------

type Body = { ok: true; value: unknown } | { ok: false };

/** `application/json` only: a cross-origin form post cannot start a lookup (no preflight-free request). */
function isJsonContentType(h: string | null): boolean {
  return h !== null && h.split(";")[0].trim().toLowerCase() === "application/json";
}

/** The body bytes, or null when the body is over `MAX_BODY_BYTES`. Reads no more than the limit. */
async function readLimited(req: Request): Promise<Uint8Array | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) return null;
  if (req.body === null) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

async function parseBody(req: Request): Promise<Body> {
  if (!isJsonContentType(req.headers.get("content-type"))) return { ok: false };
  try {
    const bytes = await readLimited(req);
    if (bytes === null) return { ok: false };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

// ---------- shared helpers ----------

/** Runs a loader of static data. Any failure makes the reader unavailable (nothing is served unchecked). */
async function staticData<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (e) {
    if (isReaderUnavailable(e)) throw e;
    throw new ReaderUnavailableError("Reader data could not be loaded.", { cause: e });
  }
}

/**
 * The Known_Street_Set loader of one request of a Lookup (requirement 22.7, 22.10). Called with the loaded inputs, it
 * returns the set of every ED that has a scanned Page, loading each ED once per request (`knownStreetsFor` logs
 * `street_names_unavailable` once per ED per Lookup). A set that cannot be loaded is `null`: no snap for that ED, no
 * error. Without `deps.knownStreets` it is empty and nothing is snapped. Every `progress` and `assembleResult` of the
 * request must use the same sets, so that the scan, the read plan and the result agree.
 */
function knownSetsOf(
  deps: ReaderDeps,
  record: LookupRecord,
): (inputs: Parameters<typeof scannedEds>[1]) => Promise<KnownStreetSets> {
  const byEd = new Map<string, Promise<Awaited<ReturnType<typeof knownStreetsFor>>>>();
  return async (inputs) => {
    const out = new Map<string, Awaited<ReturnType<typeof knownStreetsFor>>>();
    if (deps.knownStreets === undefined) return out;
    for (const ed of scannedEds(record, inputs)) {
      let p = byEd.get(ed);
      if (p === undefined) {
        p = knownStreetsFor(deps, record.id, record.request.city, ed);
        byEd.set(ed, p);
      }
      out.set(ed, await p);
    }
    return out;
  };
}

/** Stops that the guard can report. A deadline is not a stop: the next request tries again. */
const isStop = (s: string): s is GuardStop =>
  s === "budget" || s === "cap_pages" || s === "cap_calls" || s === "unavailable";

/**
 * The stop in force for a response. A stop seen in this request wins, then a stop stored in the counters
 * (task 8 sets them), then `unavailable` when there is no model client. With no model client nothing that
 * is not already cached can be scanned or read, so the scan counts as finished.
 */
function effectiveStop(deps: ReaderDeps, counters: LookupCounters, observed: LookupStop | null): LookupStop | null {
  return observed ?? stopFromCounters(counters) ?? (deps.model === null ? "unavailable" : null);
}

function noticesOf(stop: LookupStop | null): Notice[] {
  const n = stopNotice(stop);
  return n === null ? [] : [n];
}

/** The model-call dependencies of one request: its own attempt ledger, guard, image memo and clock. */
function pageOpDeps(deps: ReaderDeps, lookupId: string): PageOpDeps {
  return {
    cache: deps.cache,
    model: deps.model,
    guard: deps.createGuard(lookupId),
    fetch: deps.fetch,
    attempts: createAttemptLedger(deps.store, lookupId),
    now: deps.now,
    imageMemo: new Map(),
  };
}

/**
 * The ED a scan request is judged against. `LookupStarted.next` is computed before the cache is looked at, so
 * a client on a warm lookup (or one that sends a batch late) names the Pages of an ED that is already complete.
 * Such a request is valid and free: those Pages are cached, or have used up their attempts. So the request is
 * judged against the ED of its first Page when that ED is one the scan has reached (`scope`: the EDs up to and
 * including the current one). A Page of an ED the scan has not reached stays invalid (Req 1.4, 6.9), and so does
 * a request that mixes EDs (the validator checks every Page against this one ED). Null when the first Page
 * is in no ED of the scope.
 */
function edOfRequest(record: LookupRecord, scope: readonly string[], body: unknown): string | null {
  const pages = typeof body === "object" && body !== null ? (body as { pages?: unknown }).pages : undefined;
  const first = Array.isArray(pages) ? pages[0] : undefined;
  if (typeof first !== "string") return null;
  for (const ed of scope) {
    if (record.eds.find((e) => e.ed === ed)?.pages.some((p) => p.file === first)) return ed;
  }
  return null;
}

/**
 * Adds the notices of the header reads to the response notices, without duplicates (Req 18.9, 18.10): a header
 * the guard refused adds the notice of its refusal, a header that failed twice adds `header_failed`. A deadline
 * is not a failure: the next request tries again.
 */
function withHeaderNotices(base: Notice[], headers: readonly ReadHeaderResult[]): Notice[] {
  const out = [...base];
  const add = (n: Notice | null): void => {
    if (n !== null && !out.includes(n)) out.push(n);
  };
  for (const h of headers) {
    if (h.state === "failed") add("header_failed");
    else if (h.state === "unread" && isStop(h.stop)) add(stopNotice(h.stop));
  }
  return out;
}

function firstStop(results: readonly ({ state: string; stop?: string } | undefined)[]): LookupStop | null {
  for (const r of results) {
    if ((r?.state === "unscanned" || r?.state === "unread") && r.stop !== undefined && isStop(r.stop)) return r.stop;
  }
  return null;
}

// ---------- POST /api/reader/lookup ----------

/**
 * Starts a Lookup: validates the request, stores the Lookup record and returns the Lookup_Id, the candidate EDs
 * with their Pages and the first scan batch. Makes no S3 request and no model call (Req 1.3). A request that
 * fails validation changes nothing and gets no Lookup_Id (Req 1.2).
 */
export async function handleLookup(req: Request, deps: ReaderDeps): Promise<Response> {
  const t0 = deps.now();
  try {
    const body = await parseBody(req);
    if (!body.ok) return rejected(deps, ["house_number", "street", "city", "eds"]);
    const pageIndex = await staticData(deps.pageIndex);
    const v = validateLookupRequest(body.value, pageIndex);
    if (!v.ok) return rejected(deps, v.invalid_fields);

    // New_Lookup limit (experience Req 29): before anything is stored, fetched or paid for.
    const aliases = await staticData(deps.aliases);
    const admission = await admitLookup(req, v.value, deps, {
      pageIndex,
      aliases,
      known: (record, inputs) => knownSetsOf(deps, record)(inputs),
    });
    if (admission === "rate_limited") {
      log(deps, { code: "rate_limited" });
      return errorResponse("rate_limited", 429);
    }
    if (admission === "unavailable") {
      log(deps, { code: "reader_unavailable" });
      return errorResponse("reader_unavailable", 503);
    }

    let started;
    try {
      ({ started } = await startLookup(v.value, {
        store: deps.store,
        pageIndex,
        now: deps.now,
        randomId: deps.randomId,
        pageCap: deps.pageCap,
      }));
    } catch (e) {
      // The Lookup record could not be stored: no Lookup_Id is issued.
      throw new ReaderUnavailableError("The lookup could not be stored.", { cause: e });
    }
    // `UpstashKv.set` swallows write errors (Req 10.8), so a failed write of the Lookup record would not throw
    // above, and the client would get a Lookup_Id that every later scan rejects as `invalid_request`. One read
    // back (a single GET) turns that into an honest 503 now: no Lookup_Id is issued without a stored record.
    if ((await loadLookup(deps.store, started.lookup_id)) === null) {
      throw new ReaderUnavailableError("The lookup could not be stored.");
    }
    if (started.page_cap < started.total_pages) {
      log(deps, { code: "cap_below_candidates", lookup_id: started.lookup_id, count: started.page_cap, total: started.total_pages });
    }
    log(deps, { code: "lookup_started", lookup_id: started.lookup_id, count: started.eds.length, ms: deps.now() - t0 });
    return json(started, 200);
  } catch (err) {
    return fromError(deps, err);
  }
}

// ---------- POST /api/reader/scan ----------

/**
 * Scans up to 16 Pages of the Lookup's current ED, then returns the recomputed progress. The response holds
 * `result` (and `read_plan` when there is a Line_Match) only when the scan is finished.
 * A request that names no issued Lookup_Id, or Pages outside the current ED, changes nothing (Req 6.9).
 */
export async function handleScan(req: Request, deps: ReaderDeps): Promise<Response> {
  const deadline = createDeadline(deps.now);
  let lookupId: string | undefined;
  try {
    const body = await parseBody(req);
    if (!body.ok) return rejected(deps, ["lookup_id", "pages"]);
    const id = peekLookupId(body.value);
    const record = id === null ? null : await loadLookup(deps.store, id);
    if (record === null) {
      const v = validateScanRequest(body.value, { record: null, currentEd: null });
      return rejected(deps, v.ok ? ["lookup_id"] : v.invalid_fields);
    }
    lookupId = record.id;

    const aliases = await staticData(deps.aliases);
    const knownOf = knownSetsOf(deps, record);
    const inputs = await loadLookupInputs(record, deps);
    // Validation uses the stored stops only: with no model client the pages are still valid to request.
    const before = progress(record, inputs, aliases, { known: await knownOf(inputs) });
    const currentEd = edOfRequest(record, before.scope, body.value) ?? before.next?.ed ?? null;
    const v = validateScanRequest(body.value, { record, currentEd });
    if (!v.ok || currentEd === null) return rejected(deps, v.ok ? ["pages"] : v.invalid_fields, { lookup_id: record.id });

    const pageIndex = await staticData(deps.pageIndex);
    const opDeps = pageOpDeps(deps, record.id);
    const results = await Promise.all(
      v.value.pages.map((file) => {
        const page = pageIndex.page(currentEd, file);
        if (page === undefined) throw new Error("page missing from the Page_Index");
        return scanPage(page, opDeps, deadline);
      }),
    );

    const after = await loadLookupInputs(record, deps);
    const stop = effectiveStop(deps, after.counters, firstStop(results));
    const known = await knownOf(after);
    const state = progress(record, after, aliases, { stop, known });
    const response: ScanResponse = {
      lookup_id: record.id,
      progress: state.progress,
      next: state.next,
      notices: noticesOf(state.stop),
    };
    if (state.progress.finished) {
      const suppressions = await staticData(deps.suppressions);
      const assembled = await assembleResult(
        record,
        {
          cache: deps.cache,
          store: deps.store,
          pageIndex,
          aliases,
          known,
          suppressions,
          stop,
          onEvidenceInvalid: (i) => log(deps, { code: "evidence_invalid", lookup_id: record.id, ed: i.ed, file: i.file }),
          readingCoverage: deps.readingCoverage,
        },
        { inputs: after },
      );
      if (assembled.readPlan.length > 0) response.read_plan = assembled.readPlan;
      response.result = assembled.result;
    }
    log(deps, {
      code: "scan_request",
      lookup_id: record.id,
      ed: currentEd,
      count: v.value.pages.length,
      ms: deps.now() - deadline.t0,
    });
    return json(response, 200);
  } catch (err) {
    return fromError(deps, err, lookupId ? { lookup_id: lookupId } : {});
  }
}

// ---------- POST /api/reader/read ----------

/**
 * Reads the households of up to 4 Pages of the Lookup's read plan, then returns the whole Lookup so far.
 * A request before the scan has finished with a Line_Match, or one that names a Page outside the read plan,
 * changes nothing (Req 6.9).
 */
export async function handleRead(req: Request, deps: ReaderDeps): Promise<Response> {
  const deadline = createDeadline(deps.now);
  let lookupId: string | undefined;
  try {
    const body = await parseBody(req);
    if (!body.ok) return rejected(deps, ["lookup_id", "pages"]);
    const id = peekLookupId(body.value);
    const record = id === null ? null : await loadLookup(deps.store, id);
    if (record === null) {
      const v = validateReadRequest(body.value, { record: null, readPlan: null });
      return rejected(deps, v.ok ? ["lookup_id"] : v.invalid_fields);
    }
    lookupId = record.id;

    const aliases = await staticData(deps.aliases);
    const inputs = await loadLookupInputs(record, deps);
    const known = await knownSetsOf(deps, record)(inputs);
    const stop0 = effectiveStop(deps, inputs.counters, null);
    const state = progress(record, inputs, aliases, { stop: stop0, known });
    const plan = planOf(record, inputs, state, aliases, known);
    const v = validateReadRequest(body.value, {
      record,
      readPlan: plan.length > 0 ? plan.map((p) => p.file) : null,
    });
    if (!v.ok) return rejected(deps, v.invalid_fields, { lookup_id: record.id });

    const pageIndex = await staticData(deps.pageIndex);
    // Loaded before any paid work: an unreadable Suppression_List makes the reader unavailable, and no call is spent on a result that cannot be shown.
    const suppressions = await staticData(deps.suppressions);
    const opDeps = pageOpDeps(deps, record.id);
    // The household read and the header read of a Page start together and share one image fetch (Req 18.11).
    // A header never throws into the request: any surprise is a failed header.
    const both = await Promise.all(
      v.value.pages.map((file) => {
        const planned = plan.find((p) => p.file === file);
        const page = planned === undefined ? undefined : pageIndex.page(planned.ed, file);
        if (page === undefined) throw new Error("page missing from the Page_Index");
        return Promise.all([
          readPage(page, opDeps, deadline),
          readHeader(page, opDeps, deadline).catch((): ReadHeaderResult => ({ state: "failed" })),
        ]).then(async (pair) => {
          // After both have settled, for a Page that has a reading to show: its Page_Geometry, from the bytes they
          // fetched or from one extra fetch when both came from the cache (Req 19.11). A Page with no reading (no
          // model client, a stop, a failure) has no Evidence to place, so it costs no fetch. It never throws and
          // changes nothing else (Req 19.12).
          if (pair[0].state === "read") {
            await ensurePageGeometry(
              page,
              { cache: deps.cache, fetch: deps.fetch, now: deps.now, log: deps.log },
              deadline,
              opDeps.imageMemo,
            );
          }
          return pair;
        });
      }),
    );
    const results = both.map(([r]) => r);
    const headers = both.map(([, h]) => h);

    const stop = effectiveStop(deps, inputs.counters, firstStop(results));
    const assembled = await assembleResult(record, {
      cache: deps.cache,
      store: deps.store,
      pageIndex,
      aliases,
      known,
      suppressions,
      stop,
      onEvidenceInvalid: (i) => log(deps, { code: "evidence_invalid", lookup_id: record.id, ed: i.ed, file: i.file }),
      readingCoverage: deps.readingCoverage,
    });

    // Pages still to read: in the plan, no reading yet and not failed. With a stop in force that blocks reads
    // no call can be made, so nothing is left to ask for (the segments stay `pending` and the notice says
    // why). A `cap_pages` stop only ends scanning: household reads count calls, not pages (Req 11.6, 18.10).
    const pending = new Set<string>();
    for (const m of assembled.result.matches) {
      for (const s of m.segments) if (s.status === "pending") pending.add(s.file);
    }
    for (const n of assembled.result.search_report?.nearby ?? []) if (n.line_status === "pending") pending.add(n.file);
    const readsBlocked = assembled.state.stop !== null && assembled.state.stop !== "cap_pages";
    const remaining = readsBlocked ? [] : assembled.readPlan.filter((f) => pending.has(f));

    const response: ReadResponse = {
      lookup_id: record.id,
      remaining,
      notices: withHeaderNotices(noticesOf(assembled.state.stop), headers),
      result: assembled.result,
    };
    log(deps, { code: "read_request", lookup_id: record.id, count: v.value.pages.length, ms: deps.now() - deadline.t0 });
    return json(response, 200);
  } catch (err) {
    return fromError(deps, err, lookupId ? { lookup_id: lookupId } : {});
  }
}

// ---------- GET /api/reader/line/:ed/:file/:line ----------

export interface LineCropParams {
  ed: string;
  file: string;
  line: string;
  /**
   * The `g` query parameter of the request: the Geometry_Version the URL was built with. The route file passes it
   * through. Missing, empty or different is never an error; it only decides the caching headers (Req 8.3, 19.13).
   * When it is left out, the handler reads `g` from the request URL.
   */
  g?: string | null;
}

/** The `g` of a Line_Crop request: `params.g` when given, else the `g` query parameter of the request URL. */
function requestedGeometryVersion(req: Request, params: LineCropParams): string | null {
  if (params.g !== undefined) return params.g;
  try {
    return new URL(req.url).searchParams.get("g");
  } catch {
    return null;
  }
}

/**
 * The Line_Crop of one line of one Page (Req 8.3-8.8, 19.1, 19.9, 19.13). Makes no model call.
 *
 * Order of the checks:
 * 1. 404, with no S3 request: the line is not an integer 1-30, the ED or Page is not in the Page_Index, or the
 *    (ED, file, line) is on the Suppression_List. All three give the same body.
 * 2. `g` is compared with the current Geometry_Version, case-sensitively. Missing, empty or different is not an error.
 * 3. One S3 request, 8 s, no retry. 502 `source_unavailable` with `no-store`, and nothing stored: the fetch failed,
 *    the image could not be decoded, or the band box is empty. A later request can try again.
 * 4. 200 `image/jpeg`: the crop is cut at the Line_Band computed from the image just fetched (never from the
 *    Page_Geometry cache), so the bytes are a pure function of the image, the line and the Geometry_Version. The
 *    30-day caching headers are sent only when `g` is the current Geometry_Version, `no-store` otherwise.
 *    A `line_geometry` event (ED, file, source, rules located, ms) is logged.
 */
export async function handleLineCrop(req: Request, deps: ReaderDeps, params: LineCropParams): Promise<Response> {
  try {
    if (typeof params.line !== "string" || !LINE_RE.test(params.line)) return notFound(deps);
    const line = Number(params.line);

    const pageIndex = await staticData(deps.pageIndex);
    const page = pageIndex.page(String(params.ed), String(params.file));
    if (page === undefined) return notFound(deps);

    const suppressions = await staticData(deps.suppressions);
    if (suppressions.has(suppressionKey(page.ed, page.file, line))) return notFound(deps);

    const currentVersion = requestedGeometryVersion(req, params) === GEOMETRY_VERSION;

    const fetched = await fetchPage(page, { fetch: deps.fetch, timeoutMs: LINE_FETCH_TIMEOUT_MS, maxAttempts: 1 });
    let crop: LineCropRender | null = null;
    let ms = 0;
    if (fetched.ok) {
      const t0 = deps.now();
      try {
        crop = await renderLineCrop(fetched.bytes, line);
      } catch {
        crop = null;
      }
      ms = deps.now() - t0;
    }
    if (crop === null) {
      log(deps, { code: "source_unavailable", ed: page.ed, file: page.file });
      return errorResponse("source_unavailable", 502);
    }
    log(deps, { code: "line_geometry", ed: page.ed, file: page.file, source: crop.geometry.source, count: crop.rules, ms });
    log(deps, { code: "line_crop", ed: page.ed, file: page.file });
    return new Response(crop.jpeg as BodyInit, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": currentVersion ? LINE_CROP_CACHE_CONTROL : "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return fromError(deps, err);
  }
}

/** 410 `withheld`: a Withheld_Page. `no-store`, so no cache keeps the answer, and no image. */
function withheldResponse(deps: ReaderDeps): Response {
  log(deps, { code: "withheld" });
  return errorResponse("withheld", 410);
}

// ---------- GET /api/reader/strip/:ed/:file ----------

export interface StripParams {
  ed: string;
  file: string;
  /** The `g` and `s` of the request URL. */
  g?: string | null;
  s?: string | null;
  /** The current Geometry_Version and Suppression_List version, for the caching decision. */
  current: { g: string; s: string };
}

export const STRIP_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * The Strip_Image of one Page (experience Req 7). Makes no model call.
 *
 * 404 `not_found` with no S3 request: the ED or file is not in the Page_Index.
 * 503: the Suppression_List cannot be loaded (no image is served without it).
 * 410 `withheld` with `no-store` and no S3 request: the Page is a Withheld_Page.
 * 502 `source_unavailable` with `no-store`: the fetch failed, took over 8 s or the image cannot be decoded.
 * 200 `image/jpeg` otherwise, immutable only when `g` and `s` are the current versions, else `no-store`.
 */
export async function handleStrip(_req: Request, deps: ReaderDeps, params: StripParams): Promise<Response> {
  try {
    const pageIndex = await staticData(deps.pageIndex);
    const page = pageIndex.page(String(params.ed), String(params.file));
    if (page === undefined) return notFound(deps);

    const suppressions = await staticData(deps.suppressions);
    const geometry = await deps.cache.getGeometry(page);
    if (withheld(page, suppressions, geometry)) return withheldResponse(deps);

    const fetched = await fetchPage(page, { fetch: deps.fetch, timeoutMs: LINE_FETCH_TIMEOUT_MS, maxAttempts: 1 });
    let jpeg: Uint8Array | null = null;
    if (fetched.ok) {
      try {
        jpeg = await renderStrip(fetched.bytes, geometry, suppressedLinesOf(page, suppressions), headerSuppressed(page, suppressions));
      } catch {
        jpeg = null;
      }
    }
    if (jpeg === null) {
      log(deps, { code: "source_unavailable", ed: page.ed, file: page.file });
      return errorResponse("source_unavailable", 502);
    }
    log(deps, { code: "strip", ed: page.ed, file: page.file });
    const current = params.g === params.current.g && params.s === params.current.s;
    return new Response(jpeg as BodyInit, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": current ? STRIP_CACHE_CONTROL : "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return fromError(deps, err);
  }
}

// ---------- GET /api/reader/page/:ed/:file?size=&g=&s= ----------

export interface PageImageParams {
  ed: string;
  file: string;
  /** The `size` of the request URL: `thumb`, `preview` or `full`. */
  size?: string | null;
  g?: string | null;
  s?: string | null;
  current: { g: string; s: string };
}

/**
 * The Page_Image of one Page (experience Req 12). Makes no model call.
 *
 * 404 `not_found` with no S3 request: the ED or file is not in the Page_Index, or the size is unknown.
 * 503: the Suppression_List cannot be loaded.
 * 410 `withheld` with `no-store` and no S3 request, for every size: the Page is a Withheld_Page.
 * 502 `source_unavailable` with `no-store`: the fetch failed, took over 8 s or the image cannot be decoded.
 * 200 `image/jpeg` otherwise, immutable only when `g` and `s` are the current versions, else `no-store`.
 */
export async function handlePageImage(_req: Request, deps: ReaderDeps, params: PageImageParams): Promise<Response> {
  try {
    const pageIndex = await staticData(deps.pageIndex);
    const page = pageIndex.page(String(params.ed), String(params.file));
    const size = params.size;
    if (page === undefined || !isPageSize(size)) return notFound(deps);

    const suppressions = await staticData(deps.suppressions);
    const geometry = await deps.cache.getGeometry(page);
    if (withheld(page, suppressions, geometry)) return withheldResponse(deps);

    const fetched = await fetchPage(page, { fetch: deps.fetch, timeoutMs: LINE_FETCH_TIMEOUT_MS, maxAttempts: 1 });
    let jpeg: Uint8Array | null = null;
    if (fetched.ok) {
      try {
        jpeg = await renderPage(fetched.bytes, size, (W, H) => maskRects(page, suppressions, geometry, W, H));
      } catch {
        jpeg = null;
      }
    }
    if (jpeg === null) {
      log(deps, { code: "source_unavailable", ed: page.ed, file: page.file });
      return errorResponse("source_unavailable", 502);
    }
    log(deps, { code: "page_image", ed: page.ed, file: page.file });
    const current = params.g === params.current.g && params.s === params.current.s;
    return new Response(jpeg as BodyInit, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": current ? STRIP_CACHE_CONTROL : "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return fromError(deps, err);
  }
}

// ---------- GET /api/reader/header/:ed/:file ----------

export interface HeaderCropParams {
  ed: string;
  file: string;
}

/**
 * The Header_Crop of one Page (Req 18.13-18.15): the same image the Header_Model saw (`BOX_HEADER`, grayscale).
 * Makes no model call.
 *
 * 404, with no S3 request: the ED or Page is not in the Page_Index, or the header of the Page is on the
 * Suppression_List (an entry without a line; a person entry does not apply).
 * 410 `withheld` with `no-store` and no S3 request: the Page is a Withheld_Page.
 * 502 `source_unavailable` with `no-store`: the S3 fetch failed or took over 8 s (no retry), or the image
 * could not be decoded. A later request can try again.
 * 200 `image/jpeg` with 30-day caching headers otherwise. The bytes are a pure function of the page image.
 */
export async function handleHeaderCrop(_req: Request, deps: ReaderDeps, params: HeaderCropParams): Promise<Response> {
  try {
    const pageIndex = await staticData(deps.pageIndex);
    const page = pageIndex.page(String(params.ed), String(params.file));
    if (page === undefined) return notFound(deps);

    // A header on the Suppression_List is a 404 with no S3 request (Req 18.19). A person entry does not apply.
    const suppressions = await staticData(deps.suppressions);
    if (suppressions.has(headerSuppressionKey(page.ed, page.file))) return notFound(deps);

    // No image derived from a Withheld_Page is served, the Header_Crop included: 410 with no S3 request.
    if (withheld(page, suppressions, await deps.cache.getGeometry(page))) return withheldResponse(deps);

    const fetched = await fetchPage(page, { fetch: deps.fetch, timeoutMs: LINE_FETCH_TIMEOUT_MS, maxAttempts: 1 });
    let jpeg: Uint8Array | null = null;
    if (fetched.ok) {
      try {
        jpeg = (await makeCrop(fetched.bytes, BOX_HEADER)).jpeg;
      } catch {
        jpeg = null;
      }
    }
    if (jpeg === null) {
      log(deps, { code: "source_unavailable", ed: page.ed, file: page.file });
      return errorResponse("source_unavailable", 502);
    }
    log(deps, { code: "header_crop", ed: page.ed, file: page.file });
    return new Response(jpeg as BodyInit, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": HEADER_CROP_CACHE_CONTROL,
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return fromError(deps, err);
  }
}
