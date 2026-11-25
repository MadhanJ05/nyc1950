// Upstash Redis KvStore over the REST API, using `fetch` only (no npm dependency).
// Spec: .kiro/specs/page-reader/design.md sections 11 and "Why the Lookup state is cache-backed";
// requirements 10.4, 10.7, 10.8.
//
// Same REST style as the resolver's `UpstashGeocodeCache` (resolver/cache/upstash.ts): one command is a
// POST of a JSON array to the base URL with a bearer token, one transaction is a POST of an array of
// commands to `<base>/multi-exec`. The 3 s timeout applies to each request.
//
// Failure rules:
//   get, mget       a store error is a miss (null, or all nulls).               Req 10.7
//   set             a store error is logged as `cache_write_failed` with the key only and swallowed. Req 10.8
//   incrBy, hincrBy a store error throws: a counter that cannot be moved must stop the call it guards.
//   hgetall         a store error throws; its callers already treat that as "no data" or fail closed.
//
// Namespace: every key must start with `rd:v1:` (never `geo:v1:`, the resolver's prefix). A key outside
// that prefix is a programming error: the call rejects before any request is made. Req 10.4.
//
// Secrets: this file never reads the process environment; the route file passes the credentials in. The
// token and URL appear in no error message, log event or return value. Errors carry a fixed reason code
// only: never a URL, key, value, response body or the message of an underlying error.
import { UPSTASH_TOKEN_VAR, UPSTASH_URL_VAR, UpstashConfigError } from "../../resolver/cache/upstash";
import { KEY_PREFIX, type KvStore } from "../cache";
import { consoleLogger, safeLog, type ReaderLogger } from "../log";

export type UpstashKvReason =
  | "http_error"
  | "network_error"
  | "timeout"
  | "bad_response"
  | "command_error"
  | "bad_argument"
  | "key_outside_namespace";

/** Thrown by incrBy, hincrBy and hgetall, and by any call with a bad key or argument. Message = reason. */
export class UpstashKvError extends Error {
  constructor(
    readonly reason: UpstashKvReason,
    /** HTTP status, for `http_error` only. */
    readonly status?: number,
  ) {
    super(reason); // reason only: never a URL, key, value, token or upstream message
    this.name = "UpstashKvError";
  }
}

export interface UpstashKvOptions {
  /** Defaults to the global `fetch`. Injectable so tests never touch the network. */
  fetch?: typeof fetch;
  /** Per-request timeout. Default 3000 ms. */
  timeoutMs?: number;
  /** Receives `cache_write_failed` (key only). Default: the reader's console logger. */
  logger?: ReaderLogger;
}

/** One reply of a pipeline or transaction: `{ result }` or `{ error }`. */
type Reply = { result?: unknown; error?: unknown };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function validateConfig(url: string | undefined, token: string | undefined): { base: string; token: string } {
  const missing: string[] = [];
  if (url === undefined || url.trim() === "") missing.push(UPSTASH_URL_VAR);
  if (token === undefined || token.trim() === "") missing.push(UPSTASH_TOKEN_VAR);
  if (missing.length > 0) {
    throw new UpstashConfigError(`Upstash reader store is not configured: set ${missing.join(" and ")}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url!.trim());
  } catch {
    throw new UpstashConfigError(`${UPSTASH_URL_VAR} is not a valid URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new UpstashConfigError(`${UPSTASH_URL_VAR} must be an http(s) URL`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new UpstashConfigError(`${UPSTASH_URL_VAR} must not contain credentials`);
  }
  return { base: parsed.toString().replace(/\/+$/, ""), token: token!.trim() };
}

/** Namespaces this store may touch: the reader cache and the removal requests (`lib/removal/store.ts`). Never `geo:v1:`. */
const ALLOWED_PREFIXES = [KEY_PREFIX, "rm:v1:"] as const;

function checkKey(key: unknown): asserts key is string {
  if (typeof key !== "string" || !ALLOWED_PREFIXES.some((p) => key.startsWith(p))) throw new UpstashKvError("key_outside_namespace");
}

function checkInt(n: unknown): asserts n is number {
  if (typeof n !== "number" || !Number.isInteger(n)) throw new UpstashKvError("bad_argument");
}

/** Whole seconds for EX / EXPIRE. Redis rejects 0 and negatives, so the value is at least 1. */
function ttlArg(ttlSec: number): string {
  if (typeof ttlSec !== "number" || !Number.isFinite(ttlSec)) throw new UpstashKvError("bad_argument");
  return String(Math.max(1, Math.ceil(ttlSec)));
}

export class UpstashKv implements KvStore {
  private readonly base: string;
  private readonly token: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly logger: ReaderLogger;

  /** Throws UpstashConfigError (naming variables, never values) when `url` or `token` is missing or malformed. */
  constructor(url: string | undefined, token: string | undefined, opts: UpstashKvOptions = {}) {
    const cfg = validateConfig(url, token);
    this.base = cfg.base;
    this.token = cfg.token;
    this.doFetch = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.logger = opts.logger ?? consoleLogger;
  }

  /** POST `body` to `url` and return the parsed JSON. Throws UpstashKvError with a fixed reason. */
  private async post(url: string, body: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await this.doFetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const name = (err as { name?: unknown } | null)?.name;
      throw new UpstashKvError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error");
    }
    if (!res.ok) throw new UpstashKvError("http_error", res.status);
    try {
      return await res.json();
    } catch {
      throw new UpstashKvError("bad_response");
    }
  }

  /** One command. Returns the `result` member of the reply. */
  private async command(args: string[]): Promise<unknown> {
    const body = await this.post(this.base, args);
    if (!isRecord(body)) throw new UpstashKvError("bad_response");
    if ("error" in body) throw new UpstashKvError("command_error");
    if (!("result" in body)) throw new UpstashKvError("bad_response");
    return body.result;
  }

  /** Several commands in one MULTI/EXEC. Returns the `result` of each, in order. */
  private async transaction(commands: string[][]): Promise<unknown[]> {
    const body = await this.post(`${this.base}/multi-exec`, commands);
    if (!Array.isArray(body) || body.length !== commands.length) throw new UpstashKvError("bad_response");
    return body.map((r: unknown) => {
      if (!isRecord(r)) throw new UpstashKvError("bad_response");
      const reply = r as Reply;
      if ("error" in reply) throw new UpstashKvError("command_error");
      if (!("result" in reply)) throw new UpstashKvError("bad_response");
      return reply.result;
    });
  }

  /** Counter command, with an EXPIRE in the same transaction when `ttlSec` is given. Returns the integer. */
  private async counter(args: string[], ttlSec: number | undefined, keyIndex: number): Promise<number> {
    let result: unknown;
    if (ttlSec === undefined) {
      result = await this.command(args);
    } else {
      const expire = ["EXPIRE", args[keyIndex], ttlArg(ttlSec)];
      [result] = await this.transaction([args, expire]);
    }
    if (typeof result !== "number" || !Number.isSafeInteger(result)) throw new UpstashKvError("bad_response");
    return result;
  }

  async get(key: string): Promise<string | null> {
    checkKey(key);
    try {
      const result = await this.command(["GET", key]);
      return typeof result === "string" ? result : null; // a non-string reply is a miss as well
    } catch {
      return null; // Req 10.7
    }
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    for (const k of keys) checkKey(k);
    if (keys.length === 0) return [];
    const misses = keys.map(() => null);
    try {
      const result = await this.command(["MGET", ...keys]);
      if (!Array.isArray(result) || result.length !== keys.length) return misses;
      return result.map((v: unknown) => (typeof v === "string" ? v : null));
    } catch {
      return misses; // Req 10.7
    }
  }

  async set(key: string, value: string, ttlSec?: number): Promise<void> {
    checkKey(key);
    try {
      const args = ["SET", key, value];
      if (ttlSec !== undefined) args.push("EX", ttlArg(ttlSec));
      await this.command(args);
    } catch {
      safeLog(this.logger, { code: "cache_write_failed", key }); // key only, never the value (Req 10.8)
    }
  }

  async incrBy(key: string, by: number, ttlSec?: number): Promise<number> {
    checkKey(key);
    checkInt(by);
    return this.counter(["INCRBY", key, String(by)], ttlSec, 1);
  }

  async hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number> {
    checkKey(key);
    checkInt(by);
    if (typeof field !== "string") throw new UpstashKvError("bad_argument");
    return this.counter(["HINCRBY", key, field, String(by)], ttlSec, 1);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    checkKey(key);
    const result = await this.command(["HGETALL", key]);
    const out: Record<string, string> = Object.create(null) as Record<string, string>;
    if (result === null) return {};
    if (Array.isArray(result)) {
      // REST default: a flat [field, value, field, value, ...] list.
      if (result.length % 2 !== 0) throw new UpstashKvError("bad_response");
      for (let i = 0; i < result.length; i += 2) {
        const f = result[i];
        const v = result[i + 1];
        if (typeof f !== "string" || typeof v !== "string") throw new UpstashKvError("bad_response");
        out[f] = v;
      }
    } else if (isRecord(result)) {
      for (const [f, v] of Object.entries(result)) {
        if (typeof v !== "string") throw new UpstashKvError("bad_response");
        out[f] = v;
      }
    } else {
      throw new UpstashKvError("bad_response");
    }
    return { ...out };
  }
}
