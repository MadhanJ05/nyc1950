// The Message Batches client of the Showcase_Preread (page-reader task 17.1), tested with a fake SDK object only.
//
// Requirements: 13.11 (same models, crops, prompts, schemas as the runtime), 13.12 (failed results are reported),
// 13.18 (a rejected submission surfaces its cause, never the key).
// No network and no real SDK client: the binding is built from an injected `{ messages: { batches } }`. The money
// guard (tests/setup/noAnthropic.ts) stays active.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  BatchError,
  MAX_BATCH_BYTES,
  anthropicBatchClient,
  buildBatchRequest,
  customIdOf,
  indexOfCustomId,
  readImages,
  scanImages,
  type AnthropicBatchSdkLike,
  type BatchCreateRequest,
  type BatchItem,
  type SdkBatch,
  type SdkBatchResponse,
} from "../../scripts/preread/batch";
import { BOX_STRIP, BOX_STREET, BOX_TOP, makeCrop, makeScanCrops, makeStreetCrop } from "../../src/lib/reader/images";
import { anthropicClient, callStructured, type AnthropicSdkLike, type SdkMessageParams } from "../../src/lib/reader/model";
import { HEADER_REQUEST, READ_REQUEST, SCAN_REQUEST } from "../../src/lib/reader/prompts";
import { pendingAnthropicAttempts } from "../setup/noAnthropic";

const KEY = "sk-ant-api03-FAKE-SECRET-KEY-0123456789";
const b64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");

const batch = (id: string, status = "in_progress", counts: Record<string, number> = {}): SdkBatch => ({
  id,
  processing_status: status,
  request_counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0, ...counts },
});

interface FakeOptions {
  failOnCall?: number; // 1-based create call that rejects
  error?: Error;
  retrieve?: (id: string) => SdkBatch;
  results?: (id: string) => AsyncIterable<SdkBatchResponse> | Promise<never>;
}

function fakeSdk(opts: FakeOptions = {}) {
  const creates: BatchCreateRequest[][] = [];
  const sdk: AnthropicBatchSdkLike = {
    messages: {
      batches: {
        async create(params) {
          creates.push(params.requests);
          if (opts.failOnCall === creates.length) throw opts.error ?? new Error("rejected");
          return batch(`msgbatch_${creates.length}`);
        },
        async retrieve(id) {
          return opts.retrieve ? opts.retrieve(id) : batch(id);
        },
        async results(id) {
          if (!opts.results) throw new Error("no results configured");
          return await (opts.results(id) as AsyncIterable<SdkBatchResponse>);
        },
      },
    },
  };
  return { sdk, creates };
}

function apiError(status: number, message: string): Error {
  const e = new Error(message) as Error & { status: number };
  e.name = "BadRequestError";
  e.status = status;
  return e;
}

async function pageJpeg(width = 600, height = 800): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: { r: 200, g: 180, b: 150 } } })
    .jpeg({ quality: 70 })
    .toBuffer();
  return new Uint8Array(buf);
}

const bytesOf = (n: number, fill = 1): Uint8Array => new Uint8Array(n).fill(fill);
const item = (index: number, size: number): BatchItem => ({ index, images: [bytesOf(size)] });

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe("request shape (Req 13.11)", () => {
  it("builds a scan request from the runtime prompt, schema, model and the two scan crops, custom_id p<index>", async () => {
    const page = await pageJpeg();
    const images = await scanImages(page);
    const { sdk, creates } = fakeSdk();
    const handles = await anthropicBatchClient(sdk).submit(SCAN_REQUEST, [{ index: 7, images }]);

    expect(handles).toHaveLength(1);
    expect(handles[0]).toMatchObject({ id: "msgbatch_1", indexes: [7] });
    expect(creates).toHaveLength(1);
    expect(creates[0]).toHaveLength(1);
    const req = creates[0][0];
    expect(req.custom_id).toBe("p7");
    expect(req.params).toStrictEqual({
      model: "claude-haiku-5-5",
      max_tokens: 16000,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCAN_REQUEST.schema } },
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64(images[0]) } },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64(images[1]) } },
            { type: "text", text: SCAN_REQUEST.prompt },
          ],
        },
      ],
    });
  });

  it("sends exactly what the runtime client sends for the same request (no drift between live and batch)", async () => {
    const images = await scanImages(await pageJpeg());
    const live: SdkMessageParams[] = [];
    const liveSdk: AnthropicSdkLike = {
      messages: {
        async create(params) {
          live.push(params);
          return { content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
        },
      },
    };
    await callStructured(anthropicClient(KEY, { sdk: liveSdk }), SCAN_REQUEST, images, 1000);
    expect(buildBatchRequest(SCAN_REQUEST, { index: 0, images }).params).toStrictEqual(live[0]);
    expect(live).toHaveLength(1);
  });

  it("scan images are the runtime Address_Crop then Street_Crop", async () => {
    const page = await pageJpeg(1000, 1400);
    const [address, street] = await scanImages(page);
    const runtime = await makeScanCrops(page);
    expect(b64(address)).toBe(b64(runtime.address.jpeg));
    expect(b64(street)).toBe(b64(runtime.street.jpeg));
    expect(b64(street)).toBe(b64((await makeStreetCrop(page)).jpeg));
    expect(b64(address)).toBe(b64((await makeCrop(page, BOX_STRIP)).jpeg));
    // The street crop is the rotated, thin one: wider than tall, unlike the address crop.
    const a = await sharp(address).metadata();
    const s = await sharp(street).metadata();
    expect(a.height).toBeGreaterThan(a.width ?? 0);
    expect(s.width).toBeGreaterThan(s.height ?? 0);
    expect(BOX_STREET[2]).toBeLessThan(BOX_STRIP[2]);
  });

  it("builds a read request from the runtime read prompt, Sonnet and the one Household_Crop", async () => {
    const page = await pageJpeg();
    const images = await readImages(page);
    expect(images).toHaveLength(1);
    expect(b64(images[0])).toBe(b64((await makeCrop(page, BOX_TOP)).jpeg));

    const { sdk, creates } = fakeSdk();
    await anthropicBatchClient(sdk).submit(READ_REQUEST, [{ index: 0, images }]);
    const params = creates[0][0].params;
    expect(params.model).toBe("claude-sonnet-5-5");
    expect(params.max_tokens).toBe(8000);
    expect(params.output_config).toStrictEqual({
      effort: "low",
      format: { type: "json_schema", schema: READ_REQUEST.schema },
    });
    expect(params.messages[0].content.map((b) => b.type)).toEqual(["image", "text"]);
    expect(params.messages[0].content[1]).toEqual({ type: "text", text: READ_REQUEST.prompt });
  });

  it("uses the model, schema and limit of whichever runtime spec it is given", () => {
    const req = buildBatchRequest(HEADER_REQUEST, { index: 3, images: [bytesOf(4)] });
    expect(req.custom_id).toBe("p3");
    expect(req.params.model).toBe(HEADER_REQUEST.model);
    expect(req.params.max_tokens).toBe(HEADER_REQUEST.maxTokens);
  });

  it("maps custom_ids both ways and rejects other shapes", () => {
    expect(customIdOf(0)).toBe("p0");
    expect(customIdOf(1198)).toBe("p1198");
    expect(indexOfCustomId("p0")).toBe(0);
    expect(indexOfCustomId("p1198")).toBe(1198);
    for (const bad of ["", "p", "p01", "p-1", "q3", "p1x", "P3", "3"]) expect(indexOfCustomId(bad)).toBeNull();
  });

  it("makes no submission for an empty selection", async () => {
    const { sdk, creates } = fakeSdk();
    expect(await anthropicBatchClient(sdk).submit(SCAN_REQUEST, [])).toEqual([]);
    expect(creates).toHaveLength(0);
  });
});

describe("chunking (Req 13.11: bodies of at most 200 MB)", () => {
  it("limits a batch to 200 MB, below the API's 256 MB", () => {
    expect(MAX_BATCH_BYTES).toBe(200_000_000);
    expect(MAX_BATCH_BYTES).toBeLessThan(256 * 1024 * 1024);
  });

  it("keeps everything in one batch when it fits", async () => {
    const { sdk, creates } = fakeSdk();
    const handles = await anthropicBatchClient(sdk).submit(
      SCAN_REQUEST,
      [0, 1, 2].map((i) => item(i, 1000)),
    );
    expect(handles).toHaveLength(1);
    expect(creates[0].map((r) => r.custom_id)).toEqual(["p0", "p1", "p2"]);
  });

  it("splits in order so that every body stays within the limit and every item is sent once", async () => {
    const maxBytes = 20_000;
    const { sdk, creates } = fakeSdk();
    const items = [3000, 6000, 6000, 3000, 9000, 2000, 6000, 1000].map((size, i) => item(i * 2, size));
    const handles = await anthropicBatchClient(sdk, { maxBytes }).submit(SCAN_REQUEST, items);

    expect(creates.length).toBeGreaterThan(1);
    expect(handles).toHaveLength(creates.length);
    for (const requests of creates) {
      const body = Buffer.byteLength(JSON.stringify({ requests }));
      expect(body).toBeLessThanOrEqual(maxBytes);
    }
    // Order is kept and nothing is lost or repeated; indexes are the caller's, not chunk positions.
    expect(creates.flat().map((r) => r.custom_id)).toEqual(items.map((i) => customIdOf(i.index)));
    expect(handles.flatMap((h) => h.indexes)).toEqual(items.map((i) => i.index));
    expect(handles.map((h) => h.id)).toEqual(creates.map((_, i) => `msgbatch_${i + 1}`));
    // The size estimate never under-counts the real body, and is close to it.
    handles.forEach((h, i) => {
      const body = Buffer.byteLength(JSON.stringify({ requests: creates[i] }));
      expect(h.bytes).toBeGreaterThanOrEqual(body);
      expect(h.bytes - body).toBeLessThan(32);
    });
  });

  it("starts a new batch at the request-count limit", async () => {
    const { sdk, creates } = fakeSdk();
    const items = [0, 1, 2, 3, 4].map((i) => item(i, 10));
    await anthropicBatchClient(sdk, { maxRequests: 2 }).submit(SCAN_REQUEST, items);
    expect(creates.map((c) => c.length)).toEqual([2, 2, 1]);
  });

  it("refuses a request that cannot fit in any batch, before submitting anything", async () => {
    const { sdk, creates } = fakeSdk();
    const items = [item(0, 1000), item(1, 50_000), item(2, 1000)];
    const err = await anthropicBatchClient(sdk, { maxBytes: 20_000 })
      .submit(SCAN_REQUEST, items)
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(BatchError);
    expect((err as BatchError).kind).toBe("invalid_input");
    expect((err as BatchError).message).toContain("item 1");
    expect(creates).toHaveLength(0);
  });

  it.each([
    ["a duplicate index", [item(1, 10), item(1, 10)]],
    ["a negative index", [item(-1, 10)]],
    ["a fractional index", [item(1.5, 10)]],
    ["an item with no image", [{ index: 0, images: [] }]],
  ])("refuses %s, before submitting anything", async (_label, items) => {
    const { sdk, creates } = fakeSdk();
    await expect(anthropicBatchClient(sdk).submit(SCAN_REQUEST, items)).rejects.toMatchObject({ kind: "invalid_input" });
    expect(creates).toHaveLength(0);
  });
});

describe("a rejected submission surfaces its cause without the key (Req 13.18)", () => {
  const items = [item(0, 100), item(1, 100), item(2, 100)];

  it("reports the status and cause, and nothing that looks like a key", async () => {
    const error = apiError(400, `invalid x-api-key: ${KEY}; requests.0.params.max_tokens: too large`);
    const { sdk } = fakeSdk({ failOnCall: 1, error });
    const err = (await anthropicBatchClient(sdk)
      .submit(SCAN_REQUEST, items)
      .then(
        () => null,
        (e: unknown) => e,
      )) as BatchError;

    expect(err).toBeInstanceOf(BatchError);
    expect(err.kind).toBe("rejected");
    expect(err.message).toContain("rejected the submission");
    expect(err.message).toContain("HTTP 400");
    expect(err.message).toContain("max_tokens: too large");
    expect(err.submitted).toEqual([]);
    const everything = [err.message, String(err), JSON.stringify(err), err.stack ?? "", JSON.stringify(Object.entries(err))].join("\n");
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain("sk-ant");
    // The original error (which can carry request headers) is not attached.
    expect((err as { cause?: unknown }).cause).toBeUndefined();
  });

  it("removes a caller-supplied secret of any shape, and truncates a long message", async () => {
    const secret = "plain-secret-without-prefix";
    const error = apiError(401, `bad credentials ${secret} ${"x".repeat(2000)}`);
    const { sdk } = fakeSdk({ failOnCall: 1, error });
    const err = (await anthropicBatchClient(sdk, { redact: [secret] })
      .submit(SCAN_REQUEST, items)
      .then(
        () => null,
        (e: unknown) => e,
      )) as BatchError;
    expect(err.message).toContain("HTTP 401");
    expect(err.message).not.toContain(secret);
    expect(err.message.length).toBeLessThan(600);
  });

  it("lists the batches accepted before a later chunk was rejected, so the caller can record them", async () => {
    const { sdk, creates } = fakeSdk({ failOnCall: 2, error: apiError(429, "rate limited") });
    const many = [0, 1, 2, 3].map((i) => item(i, 10));
    const err = (await anthropicBatchClient(sdk, { maxRequests: 2 })
      .submit(SCAN_REQUEST, many)
      .then(
        () => null,
        (e: unknown) => e,
      )) as BatchError;
    expect(err.kind).toBe("rejected");
    expect(err.message).toContain("batch 2 of 2");
    expect(err.submitted.map((h) => h.id)).toEqual(["msgbatch_1"]);
    expect(err.submitted[0].indexes).toEqual([0, 1]);
    expect(creates).toHaveLength(2);
  });

  it("treats a create reply without a batch ID as an API error", async () => {
    const sdk: AnthropicBatchSdkLike = {
      messages: {
        batches: {
          create: async () => ({ processing_status: "in_progress" }),
          retrieve: async () => batch("x"),
          results: async () => (async function* () {})(),
        },
      },
    };
    await expect(anthropicBatchClient(sdk).submit(SCAN_REQUEST, items)).rejects.toMatchObject({ kind: "api" });
  });
});

describe("poll and results (Req 13.11, 13.12)", () => {
  it("maps the batch status and counts", async () => {
    const { sdk } = fakeSdk({ retrieve: (id) => batch(id, "ended", { succeeded: 5, errored: 1, expired: 2 }) });
    const client = anthropicBatchClient(sdk);
    expect(await client.poll("msgbatch_9")).toEqual({
      id: "msgbatch_9",
      status: "ended",
      done: true,
      counts: { processing: 0, succeeded: 5, errored: 1, canceled: 0, expired: 2 },
    });
  });

  it.each(["in_progress", "canceling"])("is not done while %s", async (status) => {
    const { sdk } = fakeSdk({ retrieve: (id) => batch(id, status, { processing: 3 }) });
    const p = await anthropicBatchClient(sdk).poll("b");
    expect(p.done).toBe(false);
    expect(p.status).toBe(status);
    expect(p.counts.processing).toBe(3);
  });

  it("rejects an unreadable status and a failed retrieve, without the key", async () => {
    const bad = fakeSdk({ retrieve: () => ({ id: "b", processing_status: "weird" }) });
    await expect(anthropicBatchClient(bad.sdk).poll("b")).rejects.toMatchObject({ kind: "api" });

    const failing: AnthropicBatchSdkLike = {
      messages: {
        batches: {
          create: async () => batch("x"),
          retrieve: async () => {
            throw apiError(500, `server error for ${KEY}`);
          },
          results: async () => (async function* () {})(),
        },
      },
    };
    const err = (await anthropicBatchClient(failing).poll("b").then(
      () => null,
      (e: unknown) => e,
    )) as BatchError;
    expect(err.message).toContain("HTTP 500");
    expect(err.message).not.toContain(KEY);
  });

  it("streams every result type with its selection index", async () => {
    const rows: SdkBatchResponse[] = [
      {
        custom_id: "p2",
        result: {
          type: "succeeded",
          message: {
            content: [{ type: "text", text: '{"entries":[]}' }],
            stop_reason: "end_turn",
            usage: { input_tokens: 2950, output_tokens: 900 },
          },
        },
      },
      { custom_id: "p0", result: { type: "errored", error: { type: "error", error: { type: "overloaded_error", message: `busy ${KEY}` } } } },
      { custom_id: "p1", result: { type: "canceled" } },
      { custom_id: "p3", result: { type: "expired" } },
      { custom_id: "p4", result: { type: "succeeded", message: { content: [{ type: "text", text: "{" }], stop_reason: "max_tokens" } } },
      { custom_id: "other", result: { type: "expired" } },
      { custom_id: "p5", result: { type: "something_new" } },
      { custom_id: "p6" },
      { result: { type: "expired" } },
    ];
    const { sdk } = fakeSdk({
      results: async function* () {
        yield* rows;
      } as unknown as (id: string) => AsyncIterable<SdkBatchResponse>,
    });
    const out = await collect(anthropicBatchClient(sdk).results("msgbatch_1"));

    expect(out).toEqual([
      { customId: "p2", index: 2, type: "succeeded", text: '{"entries":[]}', stopReason: "end_turn", usage: { input: 2950, output: 900 } },
      { customId: "p0", index: 0, type: "errored", errorType: "overloaded_error" },
      { customId: "p1", index: 1, type: "canceled" },
      { customId: "p3", index: 3, type: "expired" },
      { customId: "p4", index: 4, type: "succeeded", text: "{", stopReason: "max_tokens", usage: null },
      { customId: "other", index: null, type: "expired" },
      { customId: "p5", index: 5, type: "errored", errorType: "unreadable_result" },
      { customId: "p6", index: 6, type: "errored", errorType: "unreadable_result" },
    ]);
    // A result carries the error type only, never the API's message text.
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it("surfaces a failure to open or read the result stream as a BatchError without the key", async () => {
    const open = fakeSdk({
      results: () => Promise.reject(apiError(404, `no results for ${KEY}`)) as Promise<never>,
    });
    const e1 = (await collect(anthropicBatchClient(open.sdk).results("b")).then(
      () => null,
      (e: unknown) => e,
    )) as BatchError;
    expect(e1).toBeInstanceOf(BatchError);
    expect(e1.message).toContain("HTTP 404");
    expect(e1.message).not.toContain(KEY);

    const midStream = fakeSdk({
      results: async function* () {
        yield { custom_id: "p0", result: { type: "canceled" } };
        throw apiError(500, `broken ${KEY}`);
      } as unknown as (id: string) => AsyncIterable<SdkBatchResponse>,
    });
    const seen: unknown[] = [];
    let e2: unknown = null;
    try {
      for await (const r of anthropicBatchClient(midStream.sdk).results("b")) seen.push(r);
    } catch (e) {
      e2 = e;
    }
    expect(seen).toHaveLength(1);
    expect(e2).toBeInstanceOf(BatchError);
    expect((e2 as BatchError).message).not.toContain(KEY);
  });
});

describe("built only from an injected SDK", () => {
  const source = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/preread/batch.ts"),
    "utf8",
  );

  it("never loads the SDK package, builds a client or reads the environment", () => {
    const keyVar = ["ANTHROPIC", "API", "KEY"].join("_");
    expect(source).not.toMatch(/@anthropic-ai\/sdk/);
    expect(source).not.toMatch(/new\s+Anthropic\b/);
    expect(source).not.toMatch(/\bprocess\.env\b/);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toContain(keyVar);
    expect(source).not.toMatch(/\bfetch\s*\(/);
  });

  it("requires the SDK as an argument", () => {
    expect(anthropicBatchClient.length).toBeGreaterThanOrEqual(1);
  });
});

describe("money guard", () => {
  it("recorded no attempt to reach api.anthropic.com in this file", () => {
    expect(pendingAnthropicAttempts()).toEqual([]);
  });
});
