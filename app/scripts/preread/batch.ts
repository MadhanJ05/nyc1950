// Batch client of the Showcase_Preread: submit, poll and stream results of Anthropic Message Batches.
// Spec: .kiro/specs/page-reader/design.md section 13; requirements 13.11, 13.12, 13.18.
//
// The binding is built ONLY from an injected SDK object (`AnthropicBatchSdkLike`). This module never builds a
// client, never loads the SDK package and never reads the environment, so tests pass a fake and the money guard
// (app/tests/setup/noAnthropic.ts) stays active. The caller (the preread command, a later task) owns the key.
//
// Request shape: the same `sdkMessageParams` the live client uses (model.ts), with the runtime prompt, schema,
// model and token limit of a `ReaderRequestSpec` (prompts.ts) and the runtime crops:
//   - scan:  image 1 the Address_Crop, image 2 the Street_Crop (`scanImages`, from `makeScanCrops`);
//   - read:  image 1 the Household_Crop (`readImages`, `makeCrop(bytes, BOX_TOP)`).
// `custom_id` is `p<index>` where `index` is the position in the caller's selection list, so a result maps back to
// its page and a re-run of the same selection reproduces the same IDs.
//
// Chunking: a submission is split, in order, into batches whose JSON body is at most MAX_BATCH_BYTES (200 MB;
// the API limit is 256 MB) and at most MAX_BATCH_REQUESTS requests. A single request that cannot fit is refused
// before anything is submitted.
//
// Failure text: a rejected submission, poll or result stream becomes a `BatchError` whose message holds the HTTP
// status, the error name and a redacted, truncated message. The original error object is never attached (it can
// carry request headers), and key-shaped text and any caller-supplied secret are replaced by "[redacted]".

import { makeCrop, makeScanCrops, BOX_TOP } from "../../src/lib/reader/images";
import { mapSdkMessage, sdkMessageParams, type ModelUsage, type SdkMessage, type SdkMessageParams } from "../../src/lib/reader/model";
import type { ReaderRequestSpec } from "../../src/lib/reader/prompts";

/** At most 200 MB of request body per batch (the API accepts up to 256 MB). Decimal MB, the stricter reading. */
export const MAX_BATCH_BYTES = 200_000_000;
/** The API accepts at most 100,000 requests per batch. */
export const MAX_BATCH_REQUESTS = 100_000;
/** `{"requests":[` plus `]}`, rounded up. */
const ENVELOPE_BYTES = 16;
const MAX_CAUSE_CHARS = 300;

// ---------- Types ----------

/** One page to send: `index` is its position in the caller's selection list (the `p<index>` custom_id). */
export interface BatchItem {
  index: number;
  /** The crops, in order: a scan sends [Address_Crop, Street_Crop], a read [Household_Crop]. */
  images: readonly Uint8Array[];
}

export interface BatchHandle {
  /** The batch ID the API issued. */
  id: string;
  /** The `index` of every item in this batch, in submission order. */
  indexes: readonly number[];
  /** Estimated JSON body size in bytes. */
  bytes: number;
}

export type BatchStatus = "in_progress" | "canceling" | "ended";

export interface BatchCounts {
  processing: number;
  succeeded: number;
  errored: number;
  canceled: number;
  expired: number;
}

export interface BatchPoll {
  id: string;
  status: BatchStatus;
  /** True when the batch has ended and its results can be read. */
  done: boolean;
  counts: BatchCounts;
}

export type BatchResultItem =
  | {
      customId: string;
      /** The selection index, or null for a custom_id that is not `p<index>`. */
      index: number | null;
      type: "succeeded";
      text: string | null;
      stopReason: string | null;
      usage: ModelUsage | null;
    }
  | {
      customId: string;
      index: number | null;
      type: "errored" | "canceled" | "expired";
      /** The API's error type for an `errored` result (for example `overloaded_error`), when it gave one. */
      errorType?: string;
    };

export interface BatchClient {
  /**
   * Submits `items` as one or more batches (chunked), all with the runtime request `spec`.
   * Resolves with one handle per batch, in order. Throws `BatchError` and submits nothing when the input is
   * invalid or a request cannot fit in one batch. When a later batch is rejected, the error lists the earlier,
   * accepted ones in `submitted`.
   */
  submit(spec: ReaderRequestSpec, items: readonly BatchItem[]): Promise<BatchHandle[]>;
  poll(batchId: string): Promise<BatchPoll>;
  /** Streams the results of an ended batch in the API's order (not the request order). Throws `BatchError`. */
  results(batchId: string): AsyncIterable<BatchResultItem>;
}

export type BatchErrorKind = "invalid_input" | "rejected" | "api";

export class BatchError extends Error {
  readonly kind: BatchErrorKind;
  /** Batches accepted before this error, so that the caller can record them and resume. */
  readonly submitted: readonly BatchHandle[];
  constructor(kind: BatchErrorKind, message: string, submitted: readonly BatchHandle[] = []) {
    super(message);
    this.name = "BatchError";
    this.kind = kind;
    this.submitted = submitted;
  }
}

// ---------- SDK slice ----------

export interface BatchCreateRequest {
  custom_id: string;
  params: SdkMessageParams;
}

/** The slice of a Message Batch the client reads. */
export interface SdkBatch {
  id?: unknown;
  processing_status?: unknown;
  request_counts?: unknown;
}

export type SdkBatchResult =
  | { type: "succeeded"; message: SdkMessage }
  | { type: "errored"; error?: unknown }
  | { type: "canceled" }
  | { type: "expired" };

export interface SdkBatchResponse {
  custom_id?: unknown;
  result?: unknown;
}

/** What the binding needs from the SDK: a fake object with this shape replaces the SDK in tests. */
export interface AnthropicBatchSdkLike {
  messages: {
    batches: {
      create(params: { requests: BatchCreateRequest[] }): PromiseLike<SdkBatch>;
      retrieve(batchId: string): PromiseLike<SdkBatch>;
      results(batchId: string): PromiseLike<AsyncIterable<SdkBatchResponse>>;
    };
  };
}

export interface BatchClientOptions {
  /** Body limit per batch, default MAX_BATCH_BYTES. Tests lower it. */
  maxBytes?: number;
  /** Request limit per batch, default MAX_BATCH_REQUESTS. */
  maxRequests?: number;
  /** Exact secret strings (for example the key) to remove from any failure text, besides key-shaped text. */
  redact?: readonly string[];
}

// ---------- Runtime crops ----------

/** The two images of a scan request: the Address_Crop, then the Street_Crop (the runtime `scanPage` order). */
export async function scanImages(pageBytes: Uint8Array): Promise<Uint8Array[]> {
  const { address, street } = await makeScanCrops(pageBytes);
  return [address.jpeg, street.jpeg];
}

/** The one image of a read request: the Household_Crop. */
export async function readImages(pageBytes: Uint8Array): Promise<Uint8Array[]> {
  return [(await makeCrop(pageBytes, BOX_TOP)).jpeg];
}

// ---------- Request building ----------

export const customIdOf = (index: number): string => `p${index}`;

/** The selection index of a `p<index>` custom_id, or null. */
export function indexOfCustomId(customId: string): number | null {
  const m = /^p(0|[1-9][0-9]{0,8})$/.exec(customId);
  return m === null ? null : Number(m[1]);
}

/** One batch request: runtime prompt, schema, model and token limit, with the item's images. */
export function buildBatchRequest(spec: ReaderRequestSpec, item: BatchItem): BatchCreateRequest {
  return {
    custom_id: customIdOf(item.index),
    params: sdkMessageParams({
      model: spec.model,
      maxTokens: spec.maxTokens,
      prompt: spec.prompt,
      schema: spec.schema,
      imagesJpeg: item.images,
    }),
  };
}

const base64Length = (n: number): number => 4 * Math.ceil(n / 3);

/**
 * The exact JSON size of one request inside the body, plus the comma: the request is serialized once with empty
 * image data, and the base64 length of each image is added. No base64 text is built, so planning a large
 * selection holds no extra copy of the images.
 */
function requestBytes(spec: ReaderRequestSpec, item: BatchItem): number {
  const skeleton = buildBatchRequest(spec, { index: item.index, images: item.images.map(() => new Uint8Array(0)) });
  let n = Buffer.byteLength(JSON.stringify(skeleton)) + 1;
  for (const img of item.images) n += base64Length(img.length);
  return n;
}

// ---------- Failure text ----------

const KEY_SHAPED = /sk-[A-Za-z0-9_-]{6,}/g;
const KEY_HEADER = /x-api-key["']?\s*[:=]\s*["']?[^\s"',}]+/gi;

function redactText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length > 0) out = out.split(s).join("[redacted]");
  return out.replace(KEY_HEADER, "[redacted]").replace(KEY_SHAPED, "[redacted]");
}

/** `status`, `name` and a redacted, truncated `message` of a thrown value. Never the error object itself. */
export function describeCause(err: unknown, secrets: readonly string[] = []): string {
  const parts: string[] = [];
  if (err !== null && typeof err === "object") {
    const e = err as { name?: unknown; status?: unknown; message?: unknown };
    if (typeof e.status === "number" && Number.isFinite(e.status)) parts.push(`HTTP ${Math.trunc(e.status)}`);
    if (typeof e.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(e.name)) parts.push(e.name);
    if (typeof e.message === "string" && e.message.trim() !== "") {
      const msg = redactText(e.message.trim().replace(/\s+/g, " "), secrets);
      parts.push(msg.length > MAX_CAUSE_CHARS ? `${msg.slice(0, MAX_CAUSE_CHARS)}...` : msg);
    }
  }
  return parts.length > 0 ? parts.join(": ") : "unknown error";
}

// ---------- Response parsing ----------

const STATUSES: readonly BatchStatus[] = ["in_progress", "canceling", "ended"];

function count(x: unknown): number {
  return typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.trunc(x) : 0;
}

function parseBatch(raw: SdkBatch | null | undefined): { id: string; status: BatchStatus; counts: BatchCounts } | null {
  if (raw === null || typeof raw !== "object") return null;
  if (typeof raw.id !== "string" || raw.id === "") return null;
  const status = STATUSES.find((s) => s === raw.processing_status);
  if (status === undefined) return null;
  const rc = (raw.request_counts !== null && typeof raw.request_counts === "object" ? raw.request_counts : {}) as Record<string, unknown>;
  return {
    id: raw.id,
    status,
    counts: {
      processing: count(rc.processing),
      succeeded: count(rc.succeeded),
      errored: count(rc.errored),
      canceled: count(rc.canceled),
      expired: count(rc.expired),
    },
  };
}

function errorTypeOf(error: unknown): string | undefined {
  // `{ type: "error", error: { type: "overloaded_error", message } }`: keep only the type, never the message.
  let node: unknown = error;
  for (let depth = 0; depth < 3 && node !== null && typeof node === "object"; depth++) {
    const o = node as { type?: unknown; error?: unknown };
    if (typeof o.type === "string" && o.type !== "error" && /^[a-z_]{1,60}$/.test(o.type)) return o.type;
    node = o.error;
  }
  return undefined;
}

function parseResponse(raw: SdkBatchResponse): BatchResultItem | null {
  if (raw === null || typeof raw !== "object" || typeof raw.custom_id !== "string") return null;
  const customId = raw.custom_id;
  const index = indexOfCustomId(customId);
  // A result with a custom_id but no readable outcome is reported as an error, never dropped, so that the page
  // is listed as failed (Req 13.12) instead of silently missing.
  const unreadable: BatchResultItem = { customId, index, type: "errored", errorType: "unreadable_result" };
  const r = raw.result as { type?: unknown; message?: SdkMessage; error?: unknown } | null | undefined;
  if (r === null || r === undefined || typeof r !== "object") return unreadable;
  switch (r.type) {
    case "succeeded": {
      const m = mapSdkMessage(r.message);
      return { customId, index, type: "succeeded", text: m.text, stopReason: m.stopReason, usage: m.usage };
    }
    case "errored": {
      const errorType = errorTypeOf(r.error);
      return errorType === undefined ? { customId, index, type: "errored" } : { customId, index, type: "errored", errorType };
    }
    case "canceled":
    case "expired":
      return { customId, index, type: r.type };
    default:
      return unreadable;
  }
}

// ---------- Binding ----------

/** The Message Batches binding. `sdk` is required: this function builds no client of its own. */
export function anthropicBatchClient(sdk: AnthropicBatchSdkLike, options: BatchClientOptions = {}): BatchClient {
  const maxBytes = options.maxBytes ?? MAX_BATCH_BYTES;
  const maxRequests = options.maxRequests ?? MAX_BATCH_REQUESTS;
  const secrets = options.redact ?? [];
  const cause = (e: unknown): string => describeCause(e, secrets);

  function plan(spec: ReaderRequestSpec, items: readonly BatchItem[]): Array<{ items: BatchItem[]; bytes: number }> {
    const seen = new Set<number>();
    for (const item of items) {
      if (!Number.isInteger(item.index) || item.index < 0 || item.index > 999_999_999) {
        throw new BatchError("invalid_input", `batch item index ${String(item.index)} is not a non-negative integer`);
      }
      if (seen.has(item.index)) throw new BatchError("invalid_input", `batch item index ${item.index} appears twice`);
      seen.add(item.index);
      if (item.images.length === 0) throw new BatchError("invalid_input", `batch item ${item.index} has no image`);
    }
    const chunks: Array<{ items: BatchItem[]; bytes: number }> = [];
    let cur: { items: BatchItem[]; bytes: number } | null = null;
    for (const item of items) {
      const size = requestBytes(spec, item);
      if (size + ENVELOPE_BYTES > maxBytes) {
        throw new BatchError(
          "invalid_input",
          `batch item ${item.index} is ${size + ENVELOPE_BYTES} bytes, over the ${maxBytes} byte limit of one batch`,
        );
      }
      if (cur === null || cur.bytes + size > maxBytes || cur.items.length >= maxRequests) {
        cur = { items: [], bytes: ENVELOPE_BYTES };
        chunks.push(cur);
      }
      cur.items.push(item);
      cur.bytes += size;
    }
    return chunks;
  }

  return {
    async submit(spec, items) {
      const chunks = plan(spec, items); // validates everything before the first submission
      const handles: BatchHandle[] = [];
      for (const chunk of chunks) {
        let created: SdkBatch;
        try {
          created = await sdk.messages.batches.create({ requests: chunk.items.map((it) => buildBatchRequest(spec, it)) });
        } catch (e) {
          throw new BatchError(
            "rejected",
            `the Message Batches API rejected the submission of batch ${handles.length + 1} of ${chunks.length}: ${cause(e)}`,
            handles,
          );
        }
        const parsed = parseBatch(created);
        if (parsed === null) {
          throw new BatchError("api", `the Message Batches API gave no usable batch for batch ${handles.length + 1} of ${chunks.length}`, handles);
        }
        handles.push({ id: parsed.id, indexes: chunk.items.map((it) => it.index), bytes: chunk.bytes });
      }
      return handles;
    },

    async poll(batchId) {
      let raw: SdkBatch;
      try {
        raw = await sdk.messages.batches.retrieve(batchId);
      } catch (e) {
        throw new BatchError("api", `polling the batch failed: ${cause(e)}`);
      }
      const parsed = parseBatch(raw);
      if (parsed === null) throw new BatchError("api", "polling the batch gave an unreadable status");
      return { ...parsed, done: parsed.status === "ended" };
    },

    results(batchId) {
      return {
        async *[Symbol.asyncIterator]() {
          let stream: AsyncIterable<SdkBatchResponse>;
          try {
            stream = await sdk.messages.batches.results(batchId);
          } catch (e) {
            throw new BatchError("api", `reading the batch results failed: ${cause(e)}`);
          }
          try {
            for await (const raw of stream) {
              const item = parseResponse(raw);
              if (item !== null) yield item;
            }
          } catch (e) {
            if (e instanceof BatchError) throw e;
            throw new BatchError("api", `reading the batch results failed: ${cause(e)}`);
          }
        },
      };
    },
  };
}
