// bindReader in Fixture_Mode (experience task 3.3): refused in production, and on with a sanitized environment.
// No network, no model: `globalThis.fetch` is a spy that must stay unused, and the model factory is a fake that throws.
// The credential values are fake and exist only in this file.
// Validates: Requirements 24.1, 24.2.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as lookupPost } from "../../src/app/api/reader/lookup/route";
import { POST as readPost } from "../../src/app/api/reader/read/route";
import { POST as scanPost } from "../../src/app/api/reader/scan/route";
import { fixtureStore, resetFixtureStore } from "../../src/lib/fixtures/bind";
import { bindReader, resetSharedMemoryKv, sanitizedFixtureEnv } from "../../src/lib/reader/bind";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import type { LogEvent } from "../../src/lib/reader/log";
import type { ModelClient } from "../../src/lib/reader/model";

const KEYED = {
  ANTHROPIC_API_KEY: "sk-ant-FAKE-fixture-bind-91f3",
  UPSTASH_REDIS_REST_URL: "https://fake-fixture-bind.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "up_FAKE_fixture_bind_token",
  KV_REST_API_URL: "https://fake-kv-fixture-bind.upstash.io",
  KV_REST_API_TOKEN: "kv_FAKE_fixture_bind_token",
  READER_DAILY_BUDGET_USD: "5",
};

let events: LogEvent[];
const log = { event: (e: LogEvent) => void events.push(e) };
const makeClient = vi.fn((): ModelClient => {
  throw new Error("no model client may be built in these tests");
});
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  events = [];
  makeClient.mockClear();
  fetchSpy = vi.fn(async () => new Response("live", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  resetFixtureStore();
  resetSharedMemoryKv();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("bindReader with Fixture_Mode refused", () => {
  it("logs fixture_refused, returns { ok: false } and builds nothing", () => {
    const b = bindReader({ ...KEYED, READER_FIXTURES: "1", VERCEL_ENV: "production" }, { log, makeClient });
    expect(b).toEqual({ ok: false, reason: "fixture_refused" });
    expect(events).toEqual([{ code: "fixture_refused" }]);
    expect(makeClient).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is refused with no credentials in the environment too", () => {
    expect(bindReader({ READER_FIXTURES: "1", VERCEL_ENV: "production" }, { log }).ok).toBe(false);
  });

  it("writes only the code to the log line", () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "info").mockImplementation((l: string) => void lines.push(l));
    bindReader({ ...KEYED, READER_FIXTURES: "1", VERCEL_ENV: "production" });
    spy.mockRestore();
    expect(lines).toEqual(['{"code":"fixture_refused"}']);
  });
});

describe("bindReader with Fixture_Mode on", () => {
  const ON = { ...KEYED, READER_FIXTURES: "1", VERCEL_ENV: "preview", NODE_ENV: "production", VERCEL: "1" };

  it("binds no model even when a key is set, and never builds a client", () => {
    const b = bindReader(ON, { log, makeClient });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.deps.model).toBeNull();
    expect(makeClient).not.toHaveBeenCalled();
  });

  it("uses the in-memory fixture store (never a durable one) and works on a serverless production build", () => {
    const b = bindReader(ON, { log });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.deps.store).toBeInstanceOf(MemoryKv);
    expect(b.deps.store).toBe(fixtureStore());
  });

  it("shares one store between bindings of the same process", () => {
    const a = bindReader(ON, { log });
    const c = bindReader(ON, { log });
    expect(a.ok && c.ok && a.deps.store === c.deps.store).toBe(true);
  });

  it("binds a fetch that opens no network connection and answers 503", async () => {
    const b = bindReader(ON, { log });
    if (!b.ok) throw new Error("expected a binding");
    const res = await b.deps.fetch("https://nara-1950-census.s3.us-east-2.amazonaws.com/x.jpg", {
      signal: AbortSignal.timeout(1000),
    });
    expect(res.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves the Suppression_List of the world (main: line 12 of sheet 7; calibrated: none) and logs nothing", async () => {
    const b = bindReader(ON, { log });
    if (!b.ok) throw new Error("expected a binding");
    expect([...(await b.deps.suppressions())]).toEqual(["31-533|43290879-New_York-009353-0008.jpg|12"]);
    const c = bindReader({ ...ON, READER_FIXTURE_WORLD: "calibrated" }, { log });
    if (!c.ok) throw new Error("expected a binding");
    expect((await c.deps.suppressions()).size).toBe(0);
    expect(events).toEqual([]);
  });

  it("lets a caller's own overrides win", () => {
    const store = new MemoryKv();
    const b = bindReader(ON, { log, memoryStore: store });
    expect(b.ok && b.deps.store === store).toBe(true);
  });
});

describe("bindReader with Fixture_Mode off", () => {
  it("keeps the real binding: the key builds a client", () => {
    const client = {} as ModelClient;
    const b = bindReader(
      { ANTHROPIC_API_KEY: KEYED.ANTHROPIC_API_KEY },
      { log, makeClient: () => client, memoryStore: new MemoryKv() },
    );
    expect(b.ok && b.deps.model === client).toBe(true);
  });

  it("is not changed by READER_FIXTURES values other than 1", () => {
    const b = bindReader({ READER_FIXTURES: "0", VERCEL_ENV: "production" }, { log, memoryStore: new MemoryKv() });
    expect(b.ok).toBe(true);
  });
});

describe("sanitizedFixtureEnv", () => {
  it("drops the model key, both Upstash pairs and the budget, and keeps the rest", () => {
    const out = sanitizedFixtureEnv({ ...KEYED, READER_FIXTURES: "1", READER_MAX_PAGES: "7" });
    for (const k of Object.keys(KEYED)) expect(out[k]).toBeUndefined();
    expect(out.READER_FIXTURES).toBe("1");
    expect(out.READER_MAX_PAGES).toBe("7");
  });

  it("does not change the object it was given", () => {
    const src = { ...KEYED };
    sanitizedFixtureEnv(src);
    expect(src).toEqual(KEYED);
  });
});

describe("a reader route in production with Fixture_Mode", () => {
  const VARS = ["READER_FIXTURES", "VERCEL_ENV", "ANTHROPIC_API_KEY"] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of VARS) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("answers 503 reader_unavailable on the lookup, scan and read routes", async () => {
    process.env.READER_FIXTURES = "1";
    process.env.VERCEL_ENV = "production";
    delete process.env.ANTHROPIC_API_KEY;
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    for (const post of [lookupPost, scanPost, readPost]) {
      const res = await post(new Request("http://localhost/x", { method: "POST", body: "{}" }));
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: "reader_unavailable" });
    }
    expect(info).toHaveBeenCalledWith('{"code":"fixture_refused"}');
    info.mockRestore();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
