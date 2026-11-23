import { describe, expect, it, vi } from "vitest";
import {
  UPSTASH_KEY_PREFIX,
  UpstashConfigError,
  UpstashGeocodeCache,
  upstashCacheFromEnv,
  upstashCredentials,
  type UpstashFailure,
} from "../../src/lib/resolver/cache/upstash";
import type { GeographiesEntry } from "../../src/lib/resolver/geocodeCache";

const URL_VALUE = "https://example-host-1234.upstash.io";
const TOKEN = "tok_SECRET_value_9f8e7d";
const KEY = "74 E 7TH ST|NEW YORK|NY|";

const ENTRY: GeographiesEntry = {
  kind: "geographies",
  v: 1,
  request: { street: "74 E 7th St", city: "New York", state: "NY", zip: null },
  matches: [
    {
      matched: "74 E 7TH ST, NEW YORK, NY, 10003",
      zip: "10003",
      pre: "e",
      lat: 40.727296,
      lon: -73.986638,
      side_point: { lat: 40.727511, lon: -73.986102 },
      tiger_side: "L",
      tiger_line_id: "59659432",
      block_geoid: "360610038001002",
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(impl) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const failures: UpstashFailure[] = [];
  const cache = new UpstashGeocodeCache(URL_VALUE, TOKEN, {
    fetch: fetchMock,
    onError: (f) => failures.push(f),
  });
  return { cache, fetchMock, failures };
}

function expectNoSecrets(value: unknown): void {
  const s = typeof value === "string" ? value : JSON.stringify(value) + String((value as Error)?.message ?? "");
  expect(s).not.toContain(TOKEN);
  expect(s).not.toContain("example-host-1234");
}

describe("UpstashGeocodeCache.get", () => {
  it("sends POST [\"GET\", prefixed key] with a bearer token to the base URL", async () => {
    const { cache, fetchMock } = setup(async () => jsonResponse({ result: null }));
    await cache.get(KEY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchMock as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(url).toBe(URL_VALUE);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init.body as string)).toEqual(["GET", UPSTASH_KEY_PREFIX + KEY]);
    expect(UPSTASH_KEY_PREFIX).toBe("geo:v1:");
  });

  it("returns the entry on a hit", async () => {
    const { cache, failures } = setup(async () => jsonResponse({ result: JSON.stringify(ENTRY) }));
    expect(await cache.get(KEY)).toEqual(ENTRY);
    expect(failures).toEqual([]);
  });

  it("returns null on a miss without reporting a failure", async () => {
    const { cache, failures } = setup(async () => jsonResponse({ result: null }));
    expect(await cache.get(KEY)).toBeNull();
    expect(failures).toEqual([]);
  });

  it.each([
    ["non-JSON string", "not json"],
    ["legacy shape", JSON.stringify([{ lat: 1, lon: 2, matched: "x", pre: "" }])],
    ["wrong kind", JSON.stringify({ ...ENTRY, kind: "other" })],
    ["non-string result", 42],
  ])("treats a bad stored value (%s) as a miss", async (_name, result) => {
    const { cache, failures } = setup(async () => jsonResponse({ result }));
    expect(await cache.get(KEY)).toBeNull();
    expect(failures).toEqual([{ op: "get", reason: "bad_value" }]);
  });

  it("treats an HTTP error as a miss and reports only the status", async () => {
    const { cache, failures } = setup(async () => jsonResponse({ error: `WRONGPASS ${TOKEN}` }, 401));
    expect(await cache.get(KEY)).toBeNull();
    expect(failures).toEqual([{ op: "get", reason: "http_error", status: 401 }]);
    expectNoSecrets(failures);
  });

  it("treats a network error as a miss and does not leak the error message", async () => {
    const { cache, failures } = setup(async () => {
      throw new TypeError(`fetch failed: ${URL_VALUE} Bearer ${TOKEN}`);
    });
    expect(await cache.get(KEY)).toBeNull();
    expect(failures).toEqual([{ op: "get", reason: "network_error" }]);
    expectNoSecrets(failures);
  });

  it("reports a timeout", async () => {
    const { cache, failures } = setup(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect(await cache.get(KEY)).toBeNull();
    expect(failures).toEqual([{ op: "get", reason: "timeout" }]);
  });

  it("treats a 200 reply with an error member or unparseable body as a miss", async () => {
    const a = setup(async () => jsonResponse({ error: "ERR something" }));
    expect(await a.cache.get(KEY)).toBeNull();
    expect(a.failures).toEqual([{ op: "get", reason: "bad_response" }]);

    const b = setup(async () => new Response("<html>", { status: 200 }));
    expect(await b.cache.get(KEY)).toBeNull();
    expect(b.failures).toEqual([{ op: "get", reason: "bad_response" }]);
  });

  it("passes an abort signal to fetch", async () => {
    const { cache, fetchMock } = setup(async () => jsonResponse({ result: null }));
    await cache.get(KEY);
    const init = (fetchMock as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0][1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("UpstashGeocodeCache.put", () => {
  it("sends POST [\"SET\", prefixed key, json] with no expiry", async () => {
    const { cache, fetchMock, failures } = setup(async () => jsonResponse({ result: "OK" }));
    await cache.put(KEY, ENTRY);
    const [url, init] = (fetchMock as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(url).toBe(URL_VALUE);
    const cmd = JSON.parse(init.body as string) as string[];
    expect(cmd).toHaveLength(3);
    expect(cmd[0]).toBe("SET");
    expect(cmd[1]).toBe(UPSTASH_KEY_PREFIX + KEY);
    expect(JSON.parse(cmd[2])).toEqual(ENTRY);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(failures).toEqual([]);
  });

  it("round-trips through a fake store", async () => {
    const store = new Map<string, string>();
    const { cache } = setup(async (_url, init) => {
      const [cmd, key, value] = JSON.parse(init.body as string) as string[];
      if (cmd === "SET") {
        store.set(key, value);
        return jsonResponse({ result: "OK" });
      }
      return jsonResponse({ result: store.get(key) ?? null });
    });
    expect(await cache.get(KEY)).toBeNull();
    await cache.put(KEY, ENTRY);
    expect(await cache.get(KEY)).toEqual(ENTRY);
  });

  it("does not throw on an HTTP error and reports it", async () => {
    const { cache, failures } = setup(async () => jsonResponse({ error: "boom" }, 500));
    await expect(cache.put(KEY, ENTRY)).resolves.toBeUndefined();
    expect(failures).toEqual([{ op: "put", reason: "http_error", status: 500 }]);
  });

  it("does not throw on a network error and does not leak details", async () => {
    const { cache, failures } = setup(async () => {
      throw new Error(`connect ECONNREFUSED ${URL_VALUE} ${TOKEN}`);
    });
    await expect(cache.put(KEY, ENTRY)).resolves.toBeUndefined();
    expect(failures).toEqual([{ op: "put", reason: "network_error" }]);
    expectNoSecrets(failures);
  });

  it("default error handler logs a fixed-format line without secrets, key or value", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cache = new UpstashGeocodeCache(URL_VALUE, TOKEN, {
        fetch: (async () => {
          throw new Error(`${URL_VALUE} ${TOKEN}`);
        }) as unknown as typeof fetch,
      });
      await cache.put(KEY, ENTRY);
      await cache.get(KEY);
      expect(warn).toHaveBeenCalledTimes(2);
      const logged = warn.mock.calls.map((c) => c.join(" ")).join("\n");
      expectNoSecrets(logged);
      expect(logged).not.toContain("7TH");
      expect(logged).not.toContain("10003");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("credential selection (upstashCredentials)", () => {
  const U = { UPSTASH_REDIS_REST_URL: "https://u.example", UPSTASH_REDIS_REST_TOKEN: "ut" };
  const K = { KV_REST_API_URL: "https://k.example", KV_REST_API_TOKEN: "kt" };

  it("prefers the UPSTASH pair, falls back to the KV pair, else null", () => {
    expect(upstashCredentials({ ...U, ...K })).toEqual({ url: "https://u.example", token: "ut" });
    expect(upstashCredentials(U)).toEqual({ url: "https://u.example", token: "ut" });
    expect(upstashCredentials(K)).toEqual({ url: "https://k.example", token: "kt" });
    expect(upstashCredentials({})).toBeNull();
  });

  it("needs both url and token in a pair, and never mixes pairs", () => {
    expect(upstashCredentials({ UPSTASH_REDIS_REST_URL: "https://u.example" })).toBeNull();
    expect(upstashCredentials({ UPSTASH_REDIS_REST_TOKEN: "ut" })).toBeNull();
    expect(upstashCredentials({ UPSTASH_REDIS_REST_URL: "https://u.example", KV_REST_API_TOKEN: "kt" })).toBeNull();
    expect(upstashCredentials({ UPSTASH_REDIS_REST_URL: "https://u.example", ...K })).toEqual({ url: "https://k.example", token: "kt" });
    expect(upstashCredentials({ ...U, UPSTASH_REDIS_REST_TOKEN: "  " })).toBeNull();
  });

  it("upstashCacheFromEnv builds from the KV pair and throws a variable-naming error with none", () => {
    expect(upstashCacheFromEnv(K)).toBeInstanceOf(UpstashGeocodeCache);
    expect(() => upstashCacheFromEnv({})).toThrow(UpstashConfigError);
  });
});

describe("configuration", () => {
  it("builds from environment variables and normalizes a trailing slash", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ result: null }));
    const cache = upstashCacheFromEnv(
      { UPSTASH_REDIS_REST_URL: `${URL_VALUE}/`, UPSTASH_REDIS_REST_TOKEN: TOKEN },
      { fetch: fetchMock as unknown as typeof fetch },
    );
    await cache.get(KEY);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(URL_VALUE);
  });

  it.each([
    ["both missing", {}, ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]],
    ["token missing", { UPSTASH_REDIS_REST_URL: URL_VALUE }, ["UPSTASH_REDIS_REST_TOKEN"]],
    ["url empty", { UPSTASH_REDIS_REST_URL: "  ", UPSTASH_REDIS_REST_TOKEN: TOKEN }, ["UPSTASH_REDIS_REST_URL"]],
  ])("gives a clear error naming the variables when %s", (_name, env, named) => {
    let err: unknown;
    try {
      upstashCacheFromEnv(env);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UpstashConfigError);
    const msg = (err as Error).message;
    for (const n of named) expect(msg).toContain(n);
    expectNoSecrets(msg);
  });

  it("rejects a malformed URL or one with credentials without echoing the value", () => {
    for (const bad of ["not a url", "ftp://host", "https://user:pw@host.example"]) {
      let err: unknown;
      try {
        new UpstashGeocodeCache(bad, TOKEN);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(UpstashConfigError);
      const msg = (err as Error).message;
      expect(msg).not.toContain(bad);
      expect(msg).not.toContain(TOKEN);
      expect(msg).not.toContain("pw@");
    }
  });
});
