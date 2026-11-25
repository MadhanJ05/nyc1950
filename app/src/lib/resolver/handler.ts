// HTTP layer of the Runtime_Resolver: Request in, Response out. No environment access here
// (the route handler is the only place that reads env, requirement 19.9) and no data of its own:
// everything it needs arrives in `ResolverDeps`.
// Spec: .kiro/specs/district-resolver/design.md section 4 (requirements 19.1-19.10).
//
// Status -> HTTP:
//   confident | candidates | multi_place | street_position | not_placed | not_covered -> 200, the ResolveResponse
//   invalid_request (also: non-JSON, body over 4 KB, wrong content type)     -> 400, a ResolveResponse
//   geocoder_unavailable                                                     -> 503, the ResolveResponse
//   DatasetError | CoverageTableError | ResponseTooLargeError | any other throw -> 500, {"error": {code, message}}
//   method other than POST                                                   -> 405, {"error": {"code": "method_not_allowed"}}
// A 500 body never has `candidates`, and its message is a fixed string (never an error message, which
// could carry a file path).
//
// Logging: one JSON line per request with the HTTP code, the Status, the elapsed milliseconds and an
// error code. Never the address, the city, the ZIP, a header, an error message or a credential.
import { CoverageTableError } from "./coverage";
import { DatasetError } from "./dataset";
import { resolve, type ResolverDeps } from "./resolve";
import { ResponseTooLargeError } from "./shape";
import type { ResolveResponse } from "./types";
import { invalidRequestResponse } from "./validate";

/** 4 KB request body limit (design section 4). The limit is on bytes; exactly 4,096 is accepted. */
export const MAX_BODY_BYTES = 4096;

export type ErrorCode =
  | "dataset_unavailable"
  | "coverage_unavailable"
  | "response_too_large"
  | "internal_error"
  | "method_not_allowed";

/** Fixed texts, so no error message (and nothing it might contain) reaches a client. */
const ERROR_MESSAGES: Record<Exclude<ErrorCode, "method_not_allowed">, string> = {
  dataset_unavailable: "The district data could not be loaded. Please try again.",
  coverage_unavailable: "The coverage table could not be loaded. Please try again.",
  response_too_large: "The result was too large to return.",
  internal_error: "Something went wrong. Please try again.",
};

export interface LogEntry {
  event: "resolve";
  http: number;
  /** The ResolveResponse status; null for a 405 or a 500. */
  status: string | null;
  ms: number;
  /** A fixed error code, or null on success. */
  code: string | null;
}

export interface HandlerOptions {
  /** Default: one JSON line on stdout. */
  log?: (entry: LogEntry) => void;
  /** Clock in ms for the timing field. Default: performance.now. */
  now?: () => number;
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } as const;

function json(body: unknown, http: number, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status: http, headers: { ...JSON_HEADERS, ...extra } });
}

function errorBody(code: Exclude<ErrorCode, "method_not_allowed">): { error: { code: string; message: string } } {
  return { error: { code, message: ERROR_MESSAGES[code] } };
}

/** HTTP code for a ResolveResponse status. */
export function httpFor(status: ResolveResponse["status"]): number {
  if (status === "invalid_request") return 400;
  if (status === "geocoder_unavailable") return 503;
  return 200;
}

/** 405 for every method but POST. */
export function methodNotAllowed(opts: HandlerOptions = {}): Response {
  const log = opts.log ?? defaultLog;
  log({ event: "resolve", http: 405, status: null, ms: 0, code: "method_not_allowed" });
  return json({ error: { code: "method_not_allowed" } }, 405, { allow: "POST" });
}

function defaultLog(e: LogEntry): void {
  console.log(JSON.stringify(e));
}

/** True for `application/json`, optionally with parameters such as `; charset=utf-8`. */
function isJsonContentType(h: string | null): boolean {
  if (h === null) return false;
  return h.split(";")[0].trim().toLowerCase() === "application/json";
}

/**
 * The body bytes, or null when the body is over `MAX_BODY_BYTES`. A declared Content-Length over
 * the limit is refused without reading; otherwise the stream is read only until the limit is passed.
 */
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

type ParsedBody = { ok: true; value: unknown } | { ok: false };

async function parseBody(req: Request): Promise<ParsedBody> {
  if (!isJsonContentType(req.headers.get("content-type"))) return { ok: false };
  let bytes: Uint8Array | null;
  try {
    bytes = await readLimited(req);
  } catch {
    return { ok: false };
  }
  if (bytes === null) return { ok: false };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function errorCodeFor(err: unknown): Exclude<ErrorCode, "method_not_allowed"> {
  if (err instanceof DatasetError) return "dataset_unavailable";
  if (err instanceof CoverageTableError) return "coverage_unavailable";
  if (err instanceof ResponseTooLargeError) return "response_too_large";
  return "internal_error";
}

/**
 * Handle one POST /api/resolve request. Never throws.
 *
 * The caller (the route handler) supplies the bound dependencies, so the credentials of the geocode
 * cache stay in the route handler (19.9). A dataset or coverage failure is a 500 with no Candidates
 * and no Status, so it can never read as `not_placed` or `not_covered` (19.10, 10.14).
 */
export async function handleResolve(req: Request, deps: ResolverDeps, opts: HandlerOptions = {}): Promise<Response> {
  const now = opts.now ?? (() => performance.now());
  const log = opts.log ?? defaultLog;
  const t0 = now();
  const finish = (http: number, status: string | null, code: string | null): void => {
    log({ event: "resolve", http, status, ms: Math.round(now() - t0), code });
  };

  const body = await parseBody(req);
  if (!body.ok) {
    finish(400, "invalid_request", "invalid_body");
    return json(invalidRequestResponse(["address", "city", "zip"]), 400);
  }

  let response: ResolveResponse;
  try {
    response = await resolve(body.value, deps);
  } catch (err) {
    const code = errorCodeFor(err);
    finish(500, null, code);
    return json(errorBody(code), 500);
  }

  const http = httpFor(response.status);
  finish(http, response.status, null);
  return json(response, http);
}

/**
 * Wraps a loader so a successful result is kept and a failure is retried on the next call (19.10).
 * Concurrent callers share one load.
 */
export function onceOnSuccess<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (pending === null) {
      const attempt = load();
      pending = attempt;
      attempt.catch(() => {
        if (pending === attempt) pending = null;
      });
    }
    return pending;
  };
}
