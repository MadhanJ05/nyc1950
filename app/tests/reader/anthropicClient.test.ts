// The real Claude client wrapper (page-reader task 6.1), tested with a fake SDK object only.
//
// Requirements: 4.1, 4.3, 7.1, 11.1, 11.2, 16.1, 16.3.
// No network and no real SDK client: every test injects `{ messages: { create } }`. The money guard
// (tests/setup/noAnthropic.ts) stays active, so an accidental real call would fail the test.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anthropicClient,
  callStructured,
  type AnthropicSdkLike,
  type SdkMessage,
  type SdkMessageParams,
  type SdkRequestOptions,
} from "../../src/lib/reader/model";
import { HEADER_REQUEST, READ_REQUEST, SCAN_REQUEST } from "../../src/lib/reader/prompts";
import { pendingAnthropicAttempts } from "../setup/noAnthropic";

const KEY = "sk-ant-api03-FAKE-SECRET-KEY-0123456789";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 250, 251, 252, 0xff, 0xd9]);

interface Seen {
  params: SdkMessageParams;
  options: SdkRequestOptions;
}

/** A fake SDK whose `create` records its arguments and then runs `impl`. */
function fakeSdk(impl: (seen: Seen) => PromiseLike<SdkMessage> | SdkMessage | never) {
  const calls: Seen[] = [];
  const sdk: AnthropicSdkLike = {
    messages: {
      create(params, options) {
        const seen = { params, options };
        calls.push(seen);
        try {
          return Promise.resolve(impl(seen));
        } catch (e) {
          return Promise.reject(e);
        }
      },
    },
  };
  return { sdk, calls };
}

const okMessage = (text = '{"entries":[]}'): SdkMessage => ({
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 2700, output_tokens: 900 },
});

/** An error shaped like the SDK's: a name, a status for HTTP errors, and a message that may hold secrets. */
function sdkError(name: string, status?: number, message = "boom"): Error {
  const e = new Error(message) as Error & { status?: number };
  e.name = name;
  if (status !== undefined) e.status = status;
  return e;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("request shape (Req 4.1, 7.1, 11.1)", () => {
  it("sends exactly model, max_tokens, output_config and one image + text user message for the scan request", async () => {
    const { sdk, calls } = fakeSdk(() => okMessage());
    const client = anthropicClient(KEY, { sdk });
    await callStructured(client, SCAN_REQUEST, [JPEG], 30_000);

    expect(calls).toHaveLength(1);
    expect(calls[0].params).toStrictEqual({
      model: "claude-haiku-5-5",
      max_tokens: 16000,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCAN_REQUEST.schema } },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(JPEG).toString("base64") },
            },
            { type: "text", text: SCAN_REQUEST.prompt },
          ],
        },
      ],
    });
    // The image block comes first, the prompt second.
    expect(calls[0].params.messages[0].content.map((b) => b.type)).toEqual(["image", "text"]);
  });

  it("sends one image block per image, in order, before the prompt text (two-image scan, Req 4.1)", async () => {
    const { sdk, calls } = fakeSdk(() => okMessage());
    const second = new Uint8Array([9, 8, 7]);
    await callStructured(anthropicClient(KEY, { sdk }), SCAN_REQUEST, [JPEG, second], 30_000);
    const content = calls[0].params.messages[0].content;
    expect(content.map((b) => b.type)).toEqual(["image", "image", "text"]);
    expect(content[0]).toMatchObject({ source: { data: Buffer.from(JPEG).toString("base64") } });
    expect(content[1]).toMatchObject({ source: { data: Buffer.from(second).toString("base64") } });
    expect(content[2]).toEqual({ type: "text", text: SCAN_REQUEST.prompt });
  });

  it("sends the read request with the Sonnet model and its max_tokens", async () => {
    const { sdk, calls } = fakeSdk(() => okMessage('{"persons":[]}'));
    await callStructured(anthropicClient(KEY, { sdk }), READ_REQUEST, [JPEG], 30_000);
    expect(calls[0].params.model).toBe("claude-sonnet-5-5");
    expect(calls[0].params.max_tokens).toBe(8000);
    expect(calls[0].params.output_config).toStrictEqual({
      effort: "low",
      format: { type: "json_schema", schema: READ_REQUEST.schema },
    });
  });

  it("sends the header request through the same wrapper (Req 18)", async () => {
    const header = '{"date_started":"April 27","sheet_number":"3","enumerator_name":"Evelyn Quinn"}';
    const { sdk, calls } = fakeSdk(() => ({
      content: [{ type: "text", text: header }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1600, output_tokens: 80 },
    }));
    const result = await callStructured(anthropicClient(KEY, { sdk }), HEADER_REQUEST, [JPEG], 30_000);

    expect(calls[0].params).toStrictEqual({
      model: "claude-haiku-5-5",
      max_tokens: 500,
      output_config: { effort: "low", format: { type: "json_schema", schema: HEADER_REQUEST.schema } },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(JPEG).toString("base64") },
            },
            { type: "text", text: HEADER_REQUEST.prompt },
          ],
        },
      ],
    });
    expect(result).toStrictEqual({
      text: header,
      stopReason: "end_turn",
      usage: { input: 1600, output: 80 },
    });
  });

  it("sets maxRetries 0, the timeout and an abort signal on every request", async () => {
    const { sdk, calls } = fakeSdk(() => okMessage());
    await anthropicClient(KEY, { sdk }).call(
      { model: "m", maxTokens: 10, prompt: "p", schema: { type: "object" }, imagesJpeg: [JPEG] },
      12_345,
    );
    expect(calls[0].options.maxRetries).toBe(0);
    expect(calls[0].options.timeout).toBe(12_345);
    expect(calls[0].options.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].options.signal.aborted).toBe(false);
    expect(Object.keys(calls[0].options).sort()).toEqual(["maxRetries", "signal", "timeout"]);
  });

  it("makes exactly one create call per call (no retry of its own)", async () => {
    const { sdk, calls } = fakeSdk(() => {
      throw sdkError("InternalServerError", 500);
    });
    const r = await anthropicClient(KEY, { sdk }).call(
      { model: "m", maxTokens: 1, prompt: "p", schema: {}, imagesJpeg: [JPEG] },
      1000,
    );
    expect(r.error).toBe("api");
    expect(calls).toHaveLength(1);
  });
});

describe("result mapping (Req 4.3, 11.1, 11.2)", () => {
  it("maps text, stop reason and usage of a normal reply", async () => {
    const { sdk } = fakeSdk(() => okMessage("hello"));
    const r = await callStructured(anthropicClient(KEY, { sdk }), SCAN_REQUEST, [JPEG], 1000);
    expect(r).toStrictEqual({ text: "hello", stopReason: "end_turn", usage: { input: 2700, output: 900 } });
    expect("error" in r).toBe(false);
  });

  it("maps a max_tokens stop: partial text, the stop reason and the real usage, no error", async () => {
    const { sdk } = fakeSdk(() => ({
      content: [{ type: "text", text: '{"entries":[{"line":1,' }],
      stop_reason: "max_tokens",
      usage: { input_tokens: 2700, output_tokens: 16000 },
    }));
    const r = await callStructured(anthropicClient(KEY, { sdk }), SCAN_REQUEST, [JPEG], 1000);
    expect(r.stopReason).toBe("max_tokens");
    expect(r.usage).toStrictEqual({ input: 2700, output: 16000 });
    expect(r.text).toBe('{"entries":[{"line":1,');
    expect(r.error).toBeUndefined();
  });

  it("joins text blocks and ignores other blocks", async () => {
    const { sdk } = fakeSdk(() => ({
      content: [
        { type: "thinking", thinking: "x" },
        { type: "text", text: "ab" },
        { type: "text", text: "cd" },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 2 },
    }));
    const r = await anthropicClient(KEY, { sdk }).call(
      { model: "m", maxTokens: 1, prompt: "p", schema: {}, imagesJpeg: [JPEG] },
      1000,
    );
    expect(r.text).toBe("abcd");
  });

  it("gives null text for a reply with no text block, and keeps its usage", async () => {
    const { sdk } = fakeSdk(() => ({
      content: [],
      stop_reason: "refusal",
      usage: { input_tokens: 10, output_tokens: 0 },
    }));
    const r = await anthropicClient(KEY, { sdk }).call(
      { model: "m", maxTokens: 1, prompt: "p", schema: {}, imagesJpeg: [JPEG] },
      1000,
    );
    expect(r).toStrictEqual({ text: null, stopReason: "refusal", usage: { input: 10, output: 0 } });
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["a string count", { input_tokens: "5", output_tokens: 3 }],
    ["a missing count", { input_tokens: 5 }],
    ["a negative count", { input_tokens: -1, output_tokens: 3 }],
  ])("gives usage null when the reply's usage is %s", async (_label, usage) => {
    const { sdk } = fakeSdk(() => ({
      content: [{ type: "text", text: "x" }],
      stop_reason: "end_turn",
      usage,
    }));
    const r = await anthropicClient(KEY, { sdk }).call(
      { model: "m", maxTokens: 1, prompt: "p", schema: {}, imagesJpeg: [JPEG] },
      1000,
    );
    expect(r.usage).toBeNull();
    expect(r.text).toBe("x");
  });
});

describe("errors never throw (Req 4.3, 11.1)", () => {
  const req = { model: "m", maxTokens: 1, prompt: "p", schema: {}, imagesJpeg: [JPEG] };

  it("maps an unanswered request to timeout with usage null, and aborts the signal", async () => {
    let signal: AbortSignal | undefined;
    const { sdk } = fakeSdk(
      (seen) =>
        new Promise<SdkMessage>((_resolve, reject) => {
          signal = seen.options.signal;
          seen.options.signal.addEventListener("abort", () => reject(sdkError("APIUserAbortError", undefined, "aborted")));
        }),
    );
    const r = await anthropicClient(KEY, { sdk }).call(req, 25);
    expect(r).toStrictEqual({ text: null, stopReason: null, usage: null, error: "timeout" });
    expect(signal?.aborted).toBe(true);
  });

  it("gives timeout and usage null even when the SDK ignores the signal and replies late", async () => {
    const { sdk } = fakeSdk(
      () =>
        new Promise<SdkMessage>((resolve) => {
          setTimeout(() => resolve(okMessage()), 60);
        }),
    );
    const r = await anthropicClient(KEY, { sdk }).call(req, 20);
    expect(r.error).toBe("timeout");
    expect(r.usage).toBeNull();
    expect(r.text).toBeNull();
  });

  it("maps the SDK's own timeout error to timeout", async () => {
    const { sdk } = fakeSdk(() => {
      throw sdkError("APIConnectionTimeoutError", undefined, "Request timed out.");
    });
    const r = await anthropicClient(KEY, { sdk }).call(req, 60_000);
    expect(r).toStrictEqual({ text: null, stopReason: null, usage: null, error: "timeout" });
  });

  it("maps a connection failure (no HTTP status) to network", async () => {
    const { sdk } = fakeSdk(() => {
      throw sdkError("APIConnectionError", undefined, "Connection error.");
    });
    const r = await anthropicClient(KEY, { sdk }).call(req, 60_000);
    expect(r).toStrictEqual({ text: null, stopReason: null, usage: null, error: "network" });
  });

  it("maps an unknown thrown value to network", async () => {
    const { sdk } = fakeSdk(() => {
      throw "just a string";
    });
    const r = await anthropicClient(KEY, { sdk }).call(req, 60_000);
    expect(r.error).toBe("network");
    expect(r.usage).toBeNull();
  });

  it.each([400, 401, 429, 500, 529])("maps an HTTP %i error to api", async (status) => {
    const { sdk } = fakeSdk(() => {
      throw sdkError("APIError", status);
    });
    const r = await anthropicClient(KEY, { sdk }).call(req, 60_000);
    expect(r).toStrictEqual({ text: null, stopReason: null, usage: null, error: "api" });
  });

  it("returns a result when create throws synchronously", async () => {
    const sdk: AnthropicSdkLike = {
      messages: {
        create() {
          throw new Error("sync failure");
        },
      },
    };
    const r = await anthropicClient(KEY, { sdk }).call(req, 1000);
    expect(r.error).toBe("network");
  });

  it("gives an api error without calling the SDK when the key is empty", async () => {
    const { sdk, calls } = fakeSdk(() => okMessage());
    const r = await anthropicClient("", { sdk }).call(req, 1000);
    expect(r).toStrictEqual({ text: null, stopReason: null, usage: null, error: "api" });
    expect(calls).toHaveLength(0);
  });

  it("clamps a bad timeout instead of throwing", async () => {
    const { sdk } = fakeSdk(() => new Promise<SdkMessage>(() => undefined));
    const r = await anthropicClient(KEY, { sdk }).call(req, Number.NaN);
    expect(r.error).toBe("timeout");
  });

  it("is usable through callStructured, which adds nothing of its own", async () => {
    const { sdk } = fakeSdk(() => {
      throw sdkError("APIError", 500);
    });
    const r = await callStructured(anthropicClient(KEY, { sdk }), HEADER_REQUEST, [JPEG], 1000);
    expect(r.error).toBe("api");
  });
});

describe("the API key never leaks (Req 12.5, 12.6)", () => {
  const req = { model: "m", maxTokens: 1, prompt: "p", schema: {}, imagesJpeg: [JPEG] };

  it("is absent from every result, even when the SDK error message holds it, and from every console line", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const results = [];
    const failures: Array<() => never> = [
      () => {
        throw sdkError("APIError", 401, `invalid x-api-key ${KEY}`);
      },
      () => {
        throw sdkError("APIConnectionError", undefined, `fetch failed for key ${KEY}`);
      },
      () => {
        throw sdkError("APIConnectionTimeoutError", undefined, KEY);
      },
      () => {
        throw new Error(KEY);
      },
    ];
    for (const fail of failures) {
      const { sdk } = fakeSdk(fail);
      results.push(await anthropicClient(KEY, { sdk }).call(req, 1000));
    }
    const ok = fakeSdk(() => okMessage());
    results.push(await anthropicClient(KEY, { sdk: ok.sdk }).call(req, 1000));
    results.push(await anthropicClient("", { sdk: ok.sdk }).call(req, 1000));

    expect(JSON.stringify(results)).not.toContain(KEY);
    expect(JSON.stringify(results)).not.toContain("sk-ant");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    // The key is not part of any request body either: the SDK client adds it as a header.
    expect(JSON.stringify(ok.calls)).not.toContain(KEY);
  });

  it("is not stored on the returned client object", () => {
    const client = anthropicClient(KEY, { sdk: fakeSdk(() => okMessage()).sdk });
    expect(JSON.stringify(client)).not.toContain(KEY);
    expect(Object.keys(client)).toEqual(["call"]);
  });

  it("does not construct or load the SDK until the first call", () => {
    // No `sdk` option and no call: building the client must touch neither the SDK nor the network.
    const client = anthropicClient(KEY);
    expect(typeof client.call).toBe("function");
  });
});

describe("money guard", () => {
  it("recorded no attempt to reach api.anthropic.com in this file", () => {
    expect(pendingAnthropicAttempts()).toEqual([]);
  });
});
