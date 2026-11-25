// The model-call boundary of the page reader: interfaces only.
// Spec: .kiro/specs/page-reader/design.md, sections 5 and 7; requirements 4.3, 11.1, 11.2, 16.3.
//
// The only SDK use is `anthropicClient` below, and it loads `@anthropic-ai/sdk` lazily on the first call.
// Everything that makes a model call receives a `ModelClient` as an argument, so tests pass a mock (or call
// `anthropicClient` with a fake SDK object) and the money guard (app/tests/setup/noAnthropic.ts) stays active.

import { EFFORT, type ReaderCallKind, type ReaderRequestSpec } from "./prompts";

export interface ModelRequest {
  model: string;
  maxTokens: number;
  prompt: string;
  schema: object;
  /**
   * The crops, never a whole page (Req 3.4, 3.5), in order: one image block each, before the prompt text. A scan
   * sends the Address_Crop then the Street_Crop; a read or a header sends one crop.
   */
  imagesJpeg: readonly Uint8Array[];
}

/**
 * Token usage of one call, as the API reports it. `input` counts only the tokens that were not read from or
 * written to the prompt cache, as in the API. The two cache fields are absent unless prompt caching is in use;
 * the cost code prices them (cache write 1.25x input, cache read 0.1x input) so spend is never under-counted.
 */
export interface ModelUsage {
  input: number;
  output: number;
  /** Tokens read from the prompt cache (`cache_read_input_tokens`). */
  cacheRead?: number;
  /** Tokens written to the prompt cache (`cache_creation_input_tokens`). */
  cacheWrite?: number;
}

export interface ModelResult {
  text: string | null;
  stopReason: string | null;
  /** Null when the call ended without usage (a timeout, for example). */
  usage: ModelUsage | null;
  error?: "timeout" | "network" | "api";
}

export interface ModelClient {
  /** Never throws: every failure is a `ModelResult` with `error` set. */
  call(req: ModelRequest, timeoutMs: number): Promise<ModelResult>;
}

/**
 * Sends the crops with the prompt, schema, model and token limit of `spec`.
 * Never throws. A client that throws anyway is reported as a `network` error with no usage.
 */
export async function callStructured(
  client: ModelClient,
  spec: Pick<ReaderRequestSpec, "model" | "maxTokens" | "prompt" | "schema">,
  imagesJpeg: readonly Uint8Array[],
  timeoutMs: number,
): Promise<ModelResult> {
  try {
    return await client.call(
      {
        model: spec.model,
        maxTokens: spec.maxTokens,
        prompt: spec.prompt,
        schema: spec.schema,
        imagesJpeg,
      },
      timeoutMs,
    );
  } catch {
    return { text: null, stopReason: null, usage: null, error: "network" };
  }
}

// ---------- Anthropic SDK binding ----------

/** The slice of a `messages.create` request that the reader sends. */
export interface SdkMessageParams {
  model: string;
  max_tokens: number;
  output_config: { effort: typeof EFFORT; format: { type: "json_schema"; schema: object } };
  messages: Array<{
    role: "user";
    content: Array<
      | { type: "image"; source: { type: "base64"; media_type: "image/jpeg"; data: string } }
      | { type: "text"; text: string }
    >;
  }>;
}

export interface SdkRequestOptions {
  maxRetries: number;
  timeout: number;
  signal: AbortSignal;
}

/** The slice of a `messages.create` response that the reader reads. */
export interface SdkMessage {
  content?: unknown;
  stop_reason?: unknown;
  usage?: unknown;
}

/** What `anthropicClient` needs from the SDK: a fake object with this shape replaces the SDK in tests. */
export interface AnthropicSdkLike {
  messages: {
    create(params: SdkMessageParams, options: SdkRequestOptions): PromiseLike<SdkMessage>;
  };
}

export interface AnthropicClientOptions {
  /** Replaces the real SDK client. Tests always pass this. */
  sdk?: AnthropicSdkLike;
}

function isRealNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

function mapUsage(usage: unknown): ModelResult["usage"] {
  if (usage === null || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  if (!isRealNumber(u.input_tokens) || !isRealNumber(u.output_tokens)) return null;
  const out: ModelUsage = { input: u.input_tokens, output: u.output_tokens };
  // Cache fields are optional. A field that is present with a value we cannot read makes the whole usage
  // unreadable (null), so the cost code books the worst case instead of under-counting.
  for (const [field, key] of [
    ["cache_read_input_tokens", "cacheRead"],
    ["cache_creation_input_tokens", "cacheWrite"],
  ] as const) {
    const v = u[field];
    if (v === undefined || v === null) continue;
    if (!isRealNumber(v)) return null;
    out[key] = v;
  }
  return out;
}

function mapText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (block !== null && typeof block === "object") {
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
    }
  }
  return parts.length > 0 ? parts.join("") : null;
}

/**
 * The `messages.create` parameters for one request: one image block per crop, then the prompt text, with the
 * schema as structured output. The live client and the Message Batches binding (app/scripts/preread/batch.ts)
 * both build their requests here, so a batch request cannot drift from a runtime request.
 */
export function sdkMessageParams(req: ModelRequest): SdkMessageParams {
  return {
    model: req.model,
    max_tokens: req.maxTokens,
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: req.schema } },
    messages: [
      {
        role: "user",
        content: [
          ...req.imagesJpeg.map((jpeg) => ({
            type: "image" as const,
            source: {
              type: "base64" as const,
              media_type: "image/jpeg" as const,
              data: Buffer.from(jpeg).toString("base64"),
            },
          })),
          { type: "text" as const, text: req.prompt },
        ],
      },
    ],
  };
}

/** Maps an SDK message (a live reply or a succeeded batch result) to the reader's `ModelResult` fields. */
export function mapSdkMessage(message: SdkMessage | null | undefined): ModelResult {
  const m = message ?? {};
  return {
    text: mapText(m.content),
    stopReason: typeof m.stop_reason === "string" ? m.stop_reason : null,
    usage: mapUsage(m.usage),
  };
}

/** Maps a thrown SDK error to a ModelResult error kind. Reads only the error's name and status, never its message. */
function mapError(err: unknown, abortedByUs: boolean): NonNullable<ModelResult["error"]> {
  if (abortedByUs) return "timeout";
  if (err !== null && typeof err === "object") {
    const e = err as { name?: unknown; status?: unknown };
    if (e.name === "APIConnectionTimeoutError" || e.name === "TimeoutError") return "timeout";
    if (typeof e.status === "number") return "api";
  }
  return "network";
}

/**
 * The real `ModelClient`: one `messages.create` call per `call`, with `output_config` (effort "low", JSON schema),
 * a user message of one image block per crop and one text block, `maxRetries: 0` (our own retry and cost accounting own
 * retries) and an abort timeout.
 *
 * Never throws. Usage comes only from a response that carries it, so a timeout or a failed call has `usage: null`.
 * The returned value holds no error text, and the key is used only to build the SDK client, so it cannot leak
 * into a result. This function logs nothing.
 */
export function anthropicClient(apiKey: string, options: AnthropicClientOptions = {}): ModelClient {
  let sdkPromise: Promise<AnthropicSdkLike> | null = null;

  const getSdk = (): Promise<AnthropicSdkLike> => {
    if (options.sdk) return Promise.resolve(options.sdk);
    if (sdkPromise === null) {
      sdkPromise = import("@anthropic-ai/sdk")
        .then((mod) => {
          const Ctor = (mod.default ?? (mod as unknown as { Anthropic: typeof mod.default }).Anthropic) as new (o: {
            apiKey: string;
            maxRetries: number;
          }) => unknown;
          return new Ctor({ apiKey, maxRetries: 0 }) as AnthropicSdkLike;
        })
        .catch((e: unknown) => {
          sdkPromise = null; // a failed load is retried on the next call
          throw e;
        });
    }
    return sdkPromise;
  };

  return {
    async call(req: ModelRequest, timeoutMs: number): Promise<ModelResult> {
      const controller = new AbortController();
      let abortedByUs = false;
      const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 1;
      const timer = setTimeout(() => {
        abortedByUs = true;
        controller.abort();
      }, ms);
      try {
        if (typeof apiKey !== "string" || apiKey.length === 0) {
          return { text: null, stopReason: null, usage: null, error: "api" };
        }
        let sdk: AnthropicSdkLike;
        try {
          sdk = await getSdk();
        } catch {
          return { text: null, stopReason: null, usage: null, error: "api" };
        }
        const params = sdkMessageParams(req);
        // The call is raced against our own abort, so an SDK that ignores the signal cannot outlive the deadline.
        const aborted = new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
        const pending = Promise.resolve(
          sdk.messages.create(params, { maxRetries: 0, timeout: ms, signal: controller.signal }),
        );
        pending.catch(() => undefined); // a late failure after the abort must not become an unhandled rejection
        const message = await Promise.race([pending, aborted]);
        if (abortedByUs) return { text: null, stopReason: null, usage: null, error: "timeout" };
        return mapSdkMessage(message);
      } catch (err) {
        return { text: null, stopReason: null, usage: null, error: mapError(err, abortedByUs) };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// ---------- CallGuard ----------

/** Why a guard refused work. `unavailable` means no model client is configured. */
export type GuardStop = "cap_pages" | "cap_calls" | "budget" | "unavailable";

/** What the guard is told about a call that is about to start. */
export interface CallInfo {
  kind: ReaderCallKind;
  model: string;
  maxTokens: number;
  /** Size of the first crop that will be sent, for the worst-case estimate. */
  imageWidth: number;
  imageHeight: number;
  /** Sizes of the further crops of the same call (the scan's Street_Crop), counted in the estimate. */
  extraImages?: readonly { width: number; height: number }[];
}

/** How a call ended, as reported to the guard. */
export type CallOutcome =
  | "ok"
  | "invalid_output"
  | "max_tokens"
  | "timeout"
  | "network"
  | "api";

export interface CallReport {
  kind: ReaderCallKind;
  model: string;
  usage: ModelUsage | null;
  outcome: CallOutcome;
}

export type CallAdmission = { ok: true; ticket: unknown } | { ok: false; stop: GuardStop };

/**
 * The injected dependency through which every model call is checked before it starts and reported after it
 * ends (Req 4.3, 11.1-11.3, 11.6). The implementation is `createCostGuard` in cost.ts (Spend_Ledger and
 * Lookup_Caps); tests may pass a recording guard instead.
 */
export interface CallGuard {
  /**
   * Called once per page and request, before any S3 fetch, when the page needs a model call.
   * An implementation that counts pages against the Lookup_Caps must be idempotent per (kind, ed, file),
   * because the same page can be admitted again in a later request. Null means allowed.
   */
  admitPage(info: { kind: ReaderCallKind; ed: string; file: string }): Promise<GuardStop | null>;
  /** Called before every call, retries included. The returned ticket is passed back to `settle`. */
  admitCall(info: CallInfo): Promise<CallAdmission>;
  /** Called after every admitted call ends, whether it succeeded or failed. */
  settle(ticket: unknown, report: CallReport): Promise<void>;
}

/** Classifies a finished call for the guard. */
export function callOutcome(result: ModelResult, parsed: boolean): CallOutcome {
  if (result.error) return result.error;
  if (result.stopReason === "max_tokens") return "max_tokens";
  return parsed ? "ok" : "invalid_output";
}
