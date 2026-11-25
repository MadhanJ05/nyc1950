import { afterEach, describe, expect, it, vi } from "vitest";
import { geometryKey, headerKey, readKey, scanKey } from "../../src/lib/reader/cache";
import { spendKey } from "../../src/lib/reader/cost";
import { UpstashKv, UpstashKvError } from "../../src/lib/reader/kv/upstash";
import type { LogEvent } from "../../src/lib/reader/log";
import { lookupCountersKey, lookupKey } from "../../src/lib/reader/lookup";
import { lookupAttemptsKey } from "../../src/lib/reader/pageOps";
import { UpstashConfigError } from "../../src/lib/resolver/cache/upstash";

const URL_VALUE = "https://reader-host-5678.upstash.io";
const TOKEN = "tok_FAKE_reader_secret_1a2b3c";
const PAGE = { ed: "31-1450", file: "4380230_00123.jpg" };
const KEY = scanKey(PAGE);
const VALUE = '{"kind":"scan","v":1,"entries":[]} PERSON-VALUE-Quigley';

type Call = { url: string; init: RequestInit; body: unknown };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup(impl: (call: Call) => Promise<Response> | Response) {
  const calls: Call[] = [];
  const fetchMock = (async (url: string, init: RequestInit) => {
    const call: Call = { url, init, body: JSON.parse(String(init.body)) };
    calls.push(call);
    return impl(call);
  }) as unknown as typeof fetch;
  const events: LogEvent[] = [];
  const kv = new UpstashKv(URL_VALUE, TOKEN, { fetch: fetchMock, logger: { event: (e) => events.push(e) } });
  return { kv, calls, events };
}

function expectNoSecrets(value: unknown): void {
  const s = typeof value === "string" ? value : JSON.stringify(value) + String((value as Error)?.message ?? "");
  expect(s).not.toContain(TOKEN);
  expect(s).not.toContain("reader-host-5678");
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a rejection");
}

afterEach(() => vi.restoreAllMocks());

describe("UpstashKv key namespace (Req 10.4)", () => {
  it("every reader key function yields an rd:v1: key and none yields a geo: key", () => {
    const keys = [
      scanKey(PAGE),
      readKey(PAGE),
      headerKey(PAGE),
      geometryKey(PAGE),
      lookupKey("A".repeat(22)),
      lookupCountersKey("A".repeat(22)),
      lookupAttemptsKey("A".repeat(22)),
      spendKey(Date.UTC(2026, 10, 22)),
    ];
    for (const k of keys) {
      expect(k.startsWith("rd:v1:")).toBe(true);
      expect(k.startsWith("geo:")).toBe(false);
    }
  });

  it("the Page_Geometry key uses prefix pg, never geo, and differs from every other page key", () => {
    const k = geometryKey(PAGE);
    expect(k.startsWith("rd:v1:pg:")).toBe(true);
    expect(k.startsWith("geo:")).toBe(false);
    expect(new Set([k, scanKey(PAGE), readKey(PAGE), headerKey(PAGE)]).size).toBe(4);
  });

  it("sends keys unchanged, with the rd:v1: prefix, in the command", async () => {
    const { kv, calls } = setup(() => jsonResponse({ result: null }));
    await kv.get(KEY);
    expect(calls[0].body).toEqual(["GET", KEY]);
    expect(KEY.startsWith("rd:v1:")).toBe(true);
  });

  it("rejects a geo: or unprefixed key on every method before any request", async () => {
    const { kv, calls } = setup(() => jsonResponse({ result: null }));
    for (const bad of ["geo:v1:74 E 7TH ST|NEW YORK|NY|", "scan:x", ""]) {
      expect((await rejection(kv.get(bad))).name).toBe("UpstashKvError");
      await expect(kv.mget([KEY, bad])).rejects.toBeInstanceOf(UpstashKvError);
      await expect(kv.set(bad, "v")).rejects.toBeInstanceOf(UpstashKvError);
      await expect(kv.incrBy(bad, 1)).rejects.toBeInstanceOf(UpstashKvError);
      await expect(kv.hincrBy(bad, "f", 1)).rejects.toBeInstanceOf(UpstashKvError);
      await expect(kv.hgetall(bad)).rejects.toBeInstanceOf(UpstashKvError);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("UpstashKv requests", () => {
  it("POSTs to the base URL with a bearer token and a 3 s timeout signal", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { kv, calls } = setup(() => jsonResponse({ result: "x" }));
    expect(await kv.get(KEY)).toBe("x");
    expect(calls[0].url).toBe(URL_VALUE);
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(timeout).toHaveBeenCalledWith(3000);
  });

  it("MGET body is [MGET, ...keys] and the reply maps to strings and nulls in order", async () => {
    const k2 = scanKey({ ed: "31-1450", file: "b.jpg" });
    const { kv, calls } = setup(() => jsonResponse({ result: ["a", null] }));
    expect(await kv.mget([KEY, k2])).toEqual(["a", null]);
    expect(calls[0].body).toEqual(["MGET", KEY, k2]);
  });

  it("MGET of no keys returns [] without a request", async () => {
    const { kv, calls } = setup(() => jsonResponse({ result: [] }));
    expect(await kv.mget([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("SET body has no expiry by default and EX when a TTL is given", async () => {
    const { kv, calls } = setup(() => jsonResponse({ result: "OK" }));
    await kv.set(KEY, VALUE);
    await kv.set(lookupKey("A".repeat(22)), "{}", 86400);
    expect(calls[0].body).toEqual(["SET", KEY, VALUE]);
    expect(calls[1].body).toEqual(["SET", lookupKey("A".repeat(22)), "{}", "EX", "86400"]);
  });

  it("INCRBY body is [INCRBY, key, by] with no TTL, and returns the number", async () => {
    const key = spendKey(Date.UTC(2026, 10, 22));
    const { kv, calls } = setup(() => jsonResponse({ result: 8400 }));
    expect(await kv.incrBy(key, 8400)).toBe(8400);
    expect(calls[0].url).toBe(URL_VALUE);
    expect(calls[0].body).toEqual(["INCRBY", key, "8400"]);
    await kv.incrBy(key, -8400);
    expect(calls[1].body).toEqual(["INCRBY", key, "-8400"]);
  });

  it("INCRBY with a TTL is one MULTI/EXEC of INCRBY then EXPIRE and returns the INCRBY result", async () => {
    const key = spendKey(Date.UTC(2026, 10, 22));
    const { kv, calls } = setup(() => jsonResponse([{ result: 5 }, { result: 1 }]));
    expect(await kv.incrBy(key, 5, 691200)).toBe(5);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${URL_VALUE}/multi-exec`);
    expect(calls[0].body).toEqual([
      ["INCRBY", key, "5"],
      ["EXPIRE", key, "691200"],
    ]);
  });

  it("HINCRBY bodies, with and without a TTL", async () => {
    const key = lookupCountersKey("A".repeat(22));
    const { kv, calls } = setup((c) =>
      jsonResponse(Array.isArray((c.body as unknown[])[0]) ? [{ result: 2 }, { result: 1 }] : { result: 2 }),
    );
    expect(await kv.hincrBy(key, "pages", 1)).toBe(2);
    expect(await kv.hincrBy(key, "calls", 1, 86400)).toBe(2);
    expect(calls[0].body).toEqual(["HINCRBY", key, "pages", "1"]);
    expect(calls[1].url).toBe(`${URL_VALUE}/multi-exec`);
    expect(calls[1].body).toEqual([
      ["HINCRBY", key, "calls", "1"],
      ["EXPIRE", key, "86400"],
    ]);
  });

  it("HGETALL accepts the flat list and the object form, and null as empty", async () => {
    const key = lookupCountersKey("A".repeat(22));
    const replies: unknown[] = [{ result: ["pages", "3", "calls", "7"] }, { result: { pages: "3" } }, { result: null }];
    const { kv, calls } = setup(() => jsonResponse(replies.shift()));
    expect(await kv.hgetall(key)).toEqual({ pages: "3", calls: "7" });
    expect(await kv.hgetall(key)).toEqual({ pages: "3" });
    expect(await kv.hgetall(key)).toEqual({});
    expect(calls[0].body).toEqual(["HGETALL", key]);
  });

  it("refuses a non-integer increment before any request", async () => {
    const { kv, calls } = setup(() => jsonResponse({ result: 1 }));
    await expect(kv.incrBy(KEY, 1.5)).rejects.toBeInstanceOf(UpstashKvError);
    await expect(kv.hincrBy(KEY, "f", Number.NaN)).rejects.toBeInstanceOf(UpstashKvError);
    expect(calls).toHaveLength(0);
  });
});

describe("UpstashKv failures", () => {
  const failures: [string, () => Promise<Response> | Response][] = [
    ["HTTP 500", () => jsonResponse({ error: "boom" }, 500)],
    ["a network error", () => Promise.reject(new TypeError(`fetch failed ${TOKEN} ${URL_VALUE}`))],
    ["a store error reply", () => jsonResponse({ error: `ERR something ${TOKEN}` })],
    ["a non-JSON body", () => new Response("not json", { status: 200 })],
    ["a malformed reply", () => jsonResponse(["unexpected"])],
  ];

  it.each(failures)("get and mget treat %s as a miss", async (_name, impl) => {
    const { kv } = setup(impl);
    expect(await kv.get(KEY)).toBeNull();
    expect(await kv.mget([KEY, KEY])).toEqual([null, null]);
  });

  it("mget with a reply of the wrong length is all misses", async () => {
    const { kv } = setup(() => jsonResponse({ result: ["only-one"] }));
    expect(await kv.mget([KEY, KEY])).toEqual([null, null]);
  });

  it("a timeout is a miss for get and a throw for incrBy", async () => {
    const hang = (c: Call) =>
      new Promise<Response>((_, reject) => {
        (c.init.signal as AbortSignal).addEventListener("abort", () => reject((c.init.signal as AbortSignal).reason));
      });
    const calls: Call[] = [];
    const fetchMock = ((url: string, init: RequestInit) => {
      const c = { url, init, body: JSON.parse(String(init.body)) };
      calls.push(c);
      return hang(c);
    }) as unknown as typeof fetch;
    const kv = new UpstashKv(URL_VALUE, TOKEN, { fetch: fetchMock, timeoutMs: 20, logger: { event() {} } });
    expect(await kv.get(KEY)).toBeNull();
    const err = (await rejection(kv.incrBy(spendKey(0), 1))) as UpstashKvError;
    expect(err).toBeInstanceOf(UpstashKvError);
    expect(err.reason).toBe("timeout");
  });

  it.each(failures)("set swallows %s and logs cache_write_failed with the key only", async (_name, impl) => {
    const { kv, events } = setup(impl);
    await expect(kv.set(KEY, VALUE)).resolves.toBeUndefined();
    expect(events).toEqual([{ code: "cache_write_failed", key: KEY }]);
    const logged = JSON.stringify(events);
    expect(logged).not.toContain("PERSON-VALUE");
    expect(logged).not.toContain("Quigley");
    expectNoSecrets(logged);
  });

  it.each(failures)("incrBy, hincrBy and hgetall throw on %s", async (_name, impl) => {
    const { kv } = setup(impl);
    const key = spendKey(Date.UTC(2026, 10, 22));
    for (const p of [kv.incrBy(key, 1), kv.incrBy(key, 1, 60), kv.hincrBy(key, "f", 1), kv.hincrBy(key, "f", 1, 60), kv.hgetall(key)]) {
      const err = await rejection(p);
      expect(err).toBeInstanceOf(UpstashKvError);
      expectNoSecrets(err);
      expect(err.message).not.toContain(key);
    }
  });

  it("a counter reply that is not an integer throws", async () => {
    const { kv } = setup(() => jsonResponse({ result: "5" }));
    await expect(kv.incrBy(spendKey(0), 5)).rejects.toBeInstanceOf(UpstashKvError);
  });

  it("a failed EXPIRE inside the transaction throws", async () => {
    const { kv } = setup(() => jsonResponse([{ result: 5 }, { error: "ERR" }]));
    await expect(kv.incrBy(spendKey(0), 5, 60)).rejects.toBeInstanceOf(UpstashKvError);
  });
});

describe("UpstashKv never exposes the token or URL", () => {
  it("not in logs, thrown errors or return values across every failure path", async () => {
    const out: unknown[] = [];
    const impls: (() => Promise<Response> | Response)[] = [
      () => Promise.reject(new Error(`connect ECONNREFUSED ${URL_VALUE} Bearer ${TOKEN}`)),
      () => jsonResponse({ error: `NOAUTH ${TOKEN}` }, 401),
      () => jsonResponse({ result: "fine" }),
    ];
    for (const impl of impls) {
      const { kv, events } = setup(impl);
      out.push(await kv.get(KEY), await kv.mget([KEY]));
      await kv.set(KEY, VALUE);
      out.push(events);
      for (const p of [kv.incrBy(KEY, 1), kv.hincrBy(KEY, "f", 1, 30), kv.hgetall(KEY)]) {
        try {
          out.push(await p);
        } catch (e) {
          out.push(e, (e as Error).message, (e as Error).stack?.split("\n")[0]);
        }
      }
    }
    expectNoSecrets(out);
  });

  it("the default logger writes the key only, with no token, URL or value", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchMock = (async () => {
      throw new Error(`down ${TOKEN}`);
    }) as unknown as typeof fetch;
    const kv = new UpstashKv(URL_VALUE, TOKEN, { fetch: fetchMock });
    await kv.set(KEY, VALUE);
    expect(info).toHaveBeenCalledTimes(1);
    const line = String(info.mock.calls[0][0]);
    expect(JSON.parse(line)).toEqual({ code: "cache_write_failed", key: KEY });
    expectNoSecrets(line);
    expect(line).not.toContain("Quigley");
  });

  it("config errors name variables, never the token or URL", () => {
    const cases: [string | undefined, string | undefined][] = [
      [undefined, TOKEN],
      [URL_VALUE, undefined],
      ["not a url " + TOKEN, TOKEN],
      ["ftp://reader-host-5678.upstash.io", TOKEN],
      [`https://user:${TOKEN}@reader-host-5678.upstash.io`, TOKEN],
    ];
    for (const [url, token] of cases) {
      let err: unknown;
      try {
        new UpstashKv(url, token);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(UpstashConfigError);
      expectNoSecrets((err as Error).message);
    }
  });
});
