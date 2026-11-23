// Upstash Redis GeocodeCache over the REST API, using `fetch` only (no npm dependency).
// Spec: .kiro/specs/district-resolver/design.md section 3.3 (key prefix `geo:v1:`, no expiry;
// `get` errors are a miss, `put` errors are logged without values and ignored).
//
// Credentials: UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN. Only the route handler
// should read them (requirement 19.9) and pass the result of `upstashCacheFromEnv` to the
// resolver. Neither the token nor the URL appears in any error, log line or return value.
import {
  isGeographiesEntry,
  type GeocodeCache,
  type GeographiesEntry,
} from "../geocodeCache";

export const UPSTASH_KEY_PREFIX = "geo:v1:";
export const UPSTASH_URL_VAR = "UPSTASH_REDIS_REST_URL";
export const UPSTASH_TOKEN_VAR = "UPSTASH_REDIS_REST_TOKEN";

/** Thrown for missing or malformed configuration. The message names variables, never values. */
export class UpstashConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpstashConfigError";
  }
}

export type UpstashFailureReason =
  | "http_error"
  | "network_error"
  | "timeout"
  | "bad_response"
  | "bad_value";

/** What the binding reports when a store call fails. Contains no key, value, URL or token. */
export interface UpstashFailure {
  op: "get" | "put";
  reason: UpstashFailureReason;
  /** HTTP status, for `http_error` only. */
  status?: number;
}

export interface UpstashCacheOptions {
  /** Defaults to the global `fetch`. Injectable so tests never touch the network. */
  fetch?: typeof fetch;
  /** Per-request timeout. Default 3000 ms. */
  timeoutMs?: number;
  /** Called for every swallowed failure. Default: console.warn of a fixed-format line. */
  onError?: (failure: UpstashFailure) => void;
}

function defaultOnError(f: UpstashFailure): void {
  console.warn(`upstash geocode cache ${f.op} failed: ${f.reason}${f.status ? ` (${f.status})` : ""}`);
}

function validateConfig(url: string | undefined, token: string | undefined): { base: string; token: string } {
  const missing: string[] = [];
  if (url === undefined || url.trim() === "") missing.push(UPSTASH_URL_VAR);
  if (token === undefined || token.trim() === "") missing.push(UPSTASH_TOKEN_VAR);
  if (missing.length > 0) {
    throw new UpstashConfigError(`Upstash geocode cache is not configured: set ${missing.join(" and ")}`);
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

class RequestFailed extends Error {
  constructor(readonly failure: Omit<UpstashFailure, "op">) {
    super(failure.reason); // reason only: never a URL, key, value or token
    this.name = "RequestFailed";
  }
}

export class UpstashGeocodeCache implements GeocodeCache {
  private readonly base: string;
  private readonly token: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly onError: (f: UpstashFailure) => void;

  /** Throws UpstashConfigError when `url` or `token` is missing or malformed. */
  constructor(url: string | undefined, token: string | undefined, opts: UpstashCacheOptions = {}) {
    const cfg = validateConfig(url, token);
    this.base = cfg.base;
    this.token = cfg.token;
    this.doFetch = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.onError = opts.onError ?? defaultOnError;
  }

  /** One Redis command through the REST API. Returns the `result` member of the reply. */
  private async command(args: string[]): Promise<unknown> {
    let res: Response;
    try {
      res = await this.doFetch(this.base, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const name = (err as { name?: unknown } | null)?.name;
      throw new RequestFailed({ reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error" });
    }
    if (!res.ok) throw new RequestFailed({ reason: "http_error", status: res.status });
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new RequestFailed({ reason: "bad_response" });
    }
    if (typeof body !== "object" || body === null || !("result" in body) || "error" in body) {
      throw new RequestFailed({ reason: "bad_response" });
    }
    return (body as { result: unknown }).result;
  }

  private report(op: "get" | "put", err: unknown): void {
    const failure: Omit<UpstashFailure, "op"> =
      err instanceof RequestFailed ? err.failure : { reason: "network_error" };
    this.onError({ op, ...failure });
  }

  /** A store error, a missing key and an invalid stored value all return null (a miss). */
  async get(key: string): Promise<GeographiesEntry | null> {
    let result: unknown;
    try {
      result = await this.command(["GET", UPSTASH_KEY_PREFIX + key]);
    } catch (err) {
      this.report("get", err);
      return null;
    }
    if (result === null) return null;
    let value: unknown;
    try {
      value = typeof result === "string" ? JSON.parse(result) : undefined;
    } catch {
      value = undefined;
    }
    if (!isGeographiesEntry(value)) {
      this.onError({ op: "get", reason: "bad_value" });
      return null;
    }
    return value;
  }

  /** Never throws: a failed write is reported through `onError` and the lookup continues. */
  async put(key: string, entry: GeographiesEntry): Promise<void> {
    try {
      await this.command(["SET", UPSTASH_KEY_PREFIX + key, JSON.stringify(entry)]);
    } catch (err) {
      this.report("put", err);
    }
  }
}

/**
 * Builds the binding from environment variables (`process.env` by default).
 * Throws UpstashConfigError naming the missing variables. For the route handler only.
 */
export function upstashCacheFromEnv(
  env: Record<string, string | undefined> = process.env,
  opts: UpstashCacheOptions = {},
): UpstashGeocodeCache {
  return new UpstashGeocodeCache(env[UPSTASH_URL_VAR], env[UPSTASH_TOKEN_VAR], opts);
}
