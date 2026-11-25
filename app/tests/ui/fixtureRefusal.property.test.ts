// Feature: experience, Property 3: Fixture_Mode is refused in production
// Validates: Requirements 24.1, 24.2
//
// Subjects: `fixtureMode` (lib/fixtures/mode.ts), `bindReader` (lib/reader/bind.ts), the five reader routes, and the
// `/api/resolve` route, driven with generated environment objects.
//
//   3a  for every env: the mode is "refused" exactly when READER_FIXTURES === "1" and VERCEL_ENV === "production";
//       with VERCEL_ENV "production" the mode is never "on" (whatever else the env holds, any READER_FIXTURES spelling);
//       with READER_FIXTURES "1" and any other VERCEL_ENV the mode is "on".
//   3b  refused: `bindReader` returns { ok: false } and builds nothing (no model client, no fetch), and logs exactly the
//       `fixture_refused` code.
//   3c  refused: every reader route (lookup, scan, read, line crop, header crop) answers 503 `reader_unavailable` and the
//       resolve route answers 503 with code `reader_unavailable`; the only log line each writes is `{"code":"fixture_refused"}`;
//       no env value (key, Upstash pair) reaches a log line or a response body; no network call is made.
//   3d  on: the bound deps have `model === null` even when the env holds a (fake) Anthropic key, a memory store even
//       when it holds an Upstash pair, and a fetch that answers 503 for a non-fixture URL while neither
//       `globalThis.fetch` nor `net.Socket.prototype.connect` is called.
//
// Offline: no network, no model call, the money guard (tests/setup/noAnthropic.ts) stays on. Every credential below is
// a fake string made of "FAKE" and random hex; none has the shape of a real key, and none is ever sent anywhere
// (`globalThis.fetch` is a spy that must stay unused, the model factory throws).
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import net from "node:net";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as headerGet } from "../../src/app/api/reader/header/[ed]/[file]/route";
import { GET as lineGet } from "../../src/app/api/reader/line/[ed]/[file]/[line]/route";
import { POST as lookupPost } from "../../src/app/api/reader/lookup/route";
import { POST as readPost } from "../../src/app/api/reader/read/route";
import { POST as scanPost } from "../../src/app/api/reader/scan/route";
import { POST as resolvePost } from "../../src/app/api/resolve/route";
import { resetFixtureStore } from "../../src/lib/fixtures/bind";
import { fixtureMode } from "../../src/lib/fixtures/mode";
import { bindReader, resetSharedMemoryKv, type ReaderEnv } from "../../src/lib/reader/bind";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import type { LogEvent } from "../../src/lib/reader/log";
import type { ModelClient } from "../../src/lib/reader/model";

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (process.env.PROPERTY_QUICK === "1") return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}
const SEED = readSeed();
console.info(`Property 3 (fixtureRefusal.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);
const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 25 : 150;
const ROUTE_RUNS = QUICK ? 12 : 60;
const params = { seed: SEED, numRuns: RUNS };

// ---------- generators ----------

const hex = (min: number, max: number) => fc.stringMatching(new RegExp(`^[0-9a-f]{${min},${max}}$`));
const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });

/** Spellings of READER_FIXTURES: the exact "1" is common, the near misses are all there. */
const fixturesFlag = fc.constantFrom<string | undefined>("1", "1", "1", "0", "true", " 1", "1 ", "01", "", "yes", undefined);
const vercelEnv = fc.constantFrom<string | undefined>("production", "production", "preview", "development", "Production", "production ", "", undefined);

/** Any environment: the switches, the credentials (fake) and unrelated keys. */
const envArb: fc.Arbitrary<Record<string, string>> = fc
  .record({
    READER_FIXTURES: fixturesFlag,
    VERCEL_ENV: vercelEnv,
    NODE_ENV: maybe(fc.constantFrom("production", "development", "test")),
    VERCEL: maybe(fc.constantFrom("1", "")),
    READER_FIXTURE_WORLD: maybe(fc.constantFrom("main", "calibrated", "withheld", "other")),
    READER_DAILY_BUDGET_USD: maybe(fc.constantFrom("5", "0", "x")),
    key: maybe(hex(8, 24)),
    upstash: maybe(fc.tuple(hex(8, 16), hex(8, 24))),
    kv: maybe(fc.tuple(hex(8, 16), hex(8, 24))),
    extras: fc.dictionary(fc.stringMatching(/^X_[A-Z]{1,8}$/), hex(12, 20), { maxKeys: 4 }),
  })
  .map((r) => {
    const env: Record<string, string> = { ...r.extras };
    const set = (k: string, v: string | undefined) => {
      if (v !== undefined) env[k] = v;
    };
    set("READER_FIXTURES", r.READER_FIXTURES);
    set("VERCEL_ENV", r.VERCEL_ENV);
    set("NODE_ENV", r.NODE_ENV);
    set("VERCEL", r.VERCEL);
    set("READER_FIXTURE_WORLD", r.READER_FIXTURE_WORLD);
    set("READER_DAILY_BUDGET_USD", r.READER_DAILY_BUDGET_USD);
    set("ANTHROPIC_API_KEY", r.key === undefined ? undefined : `FAKE-model-key-${r.key}`);
    if (r.upstash !== undefined) {
      env.UPSTASH_REDIS_REST_URL = `https://fake-${r.upstash[0]}.invalid`;
      env.UPSTASH_REDIS_REST_TOKEN = `FAKE-token-${r.upstash[1]}`;
    }
    if (r.kv !== undefined) {
      env.KV_REST_API_URL = `https://fake-kv-${r.kv[0]}.invalid`;
      env.KV_REST_API_TOKEN = `FAKE-kv-token-${r.kv[1]}`;
    }
    return env;
  });

const refusedEnvArb = envArb.map((e) => ({ ...e, READER_FIXTURES: "1", VERCEL_ENV: "production" }));
const onEnvArb = envArb
  .filter((e) => e.VERCEL_ENV !== "production")
  .map((e) => ({ ...e, READER_FIXTURES: "1" }));

/** The values that must never be written to a log line or a response body. */
function secretsOf(env: Record<string, string>): string[] {
  return [
    "ANTHROPIC_API_KEY",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
  ].flatMap((k) => (env[k] === undefined ? [] : [env[k]]));
}

// ---------- process-wide spies ----------

let fetchSpy: ReturnType<typeof vi.fn>;
let connectSpy: ReturnType<typeof vi.spyOn>;
let lines: string[];
const spies: { mockRestore(): void }[] = [];
const makeClient = vi.fn((): ModelClient => {
  throw new Error("no model client may be built in these tests");
});
let events: LogEvent[];
const log = { event: (e: LogEvent) => void events.push(e) };
const savedEnv = { ...process.env };

beforeEach(() => {
  events = [];
  lines = [];
  makeClient.mockClear();
  fetchSpy = vi.fn(async () => new Response("live", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  connectSpy = vi.spyOn(net.Socket.prototype, "connect").mockImplementation(() => {
    throw new Error("a socket may not be opened in these tests");
  });
  for (const m of ["info", "warn", "error", "log", "debug"] as const) {
    const s = vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(`${m}: ${a.map(String).join(" ")}`));
    spies.push(s);
  }
  resetFixtureStore();
  resetSharedMemoryKv();
});

afterEach(() => {
  for (const s of spies.splice(0)) s.mockRestore();
  connectSpy.mockRestore();
  vi.unstubAllGlobals();
  restoreProcessEnv();
});

function restoreProcessEnv(): void {
  const cur = process.env as Record<string, string | undefined>;
  for (const k of Object.keys(cur)) if (!(k in savedEnv)) delete cur[k];
  for (const [k, v] of Object.entries(savedEnv)) cur[k] = v;
}

/** Makes `process.env` exactly the generated environment for one run (the routes read it). */
function setProcessEnv(env: Record<string, string>): void {
  const cur = process.env as Record<string, string | undefined>;
  for (const k of Object.keys(cur)) delete cur[k];
  for (const [k, v] of Object.entries(env)) cur[k] = v;
}

const NARA = "https://nara-1950-census.s3.us-east-2.amazonaws.com/";
const nonFixtureUrl = fc.oneof(
  fc.webUrl(),
  hex(4, 20).map((h) => `${NARA}${h}.jpg`),
);

// ---------- 3a: the switch ----------

describe("Property 3a: fixtureMode truth table over generated environments", () => {
  it("is refused exactly when READER_FIXTURES is '1' and VERCEL_ENV is 'production'", () => {
    fc.assert(
      fc.property(envArb, (env) => {
        const refused = env.READER_FIXTURES === "1" && env.VERCEL_ENV === "production";
        expect(fixtureMode(env) === "refused").toBe(refused);
      }),
      params,
    );
  });

  it("is never 'on' when VERCEL_ENV is 'production', whatever the other keys and READER_FIXTURES spelling", () => {
    fc.assert(
      fc.property(envArb, fc.constantFrom("1", "0", "true", " 1", "01", "", "yes", "1\n"), (env, flag) => {
        const prod = { ...env, VERCEL_ENV: "production", READER_FIXTURES: flag };
        expect(fixtureMode(prod)).not.toBe("on");
        expect(fixtureMode(prod)).toBe(flag === "1" ? "refused" : "off");
      }),
      params,
    );
  });

  it("is 'on' when READER_FIXTURES is '1' and VERCEL_ENV is anything but 'production'", () => {
    fc.assert(
      fc.property(onEnvArb, (env) => {
        expect(fixtureMode(env)).toBe("on");
      }),
      params,
    );
  });
});

// ---------- 3b: bindReader refuses ----------

describe("Property 3b: bindReader refuses Fixture_Mode in production", () => {
  it("returns { ok: false }, logs exactly fixture_refused, builds no client and makes no call", () => {
    fc.assert(
      fc.property(refusedEnvArb, (env) => {
        events = [];
        const b = bindReader(env as ReaderEnv, { log, makeClient });
        expect(b).toEqual({ ok: false, reason: "fixture_refused" });
        expect(events).toEqual([{ code: "fixture_refused" }]);
        expect(makeClient).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(connectSpy).not.toHaveBeenCalled();
      }),
      params,
    );
  });

  it("never binds a fixture store for any production environment", () => {
    fc.assert(
      fc.property(envArb, (raw) => {
        const env: Record<string, string> = { ...raw, VERCEL_ENV: "production" };
        if (env.READER_FIXTURES !== "1") return; // mode off: the real binding, not this property's subject
        events = [];
        expect(bindReader(env as ReaderEnv, { log, makeClient }).ok).toBe(false);
      }),
      params,
    );
  });
});

// ---------- 3c: the routes answer 503 ----------

describe("Property 3c: the routes answer 503 reader_unavailable when Fixture_Mode is refused", () => {
  it("answers on every reader route and on /api/resolve, with only the fixture_refused code logged", async () => {
    await fc.assert(
      fc.asyncProperty(refusedEnvArb, async (env) => {
        lines.length = 0;
        setProcessEnv(env);
        const post = (url: string) => new Request(`http://localhost${url}`, { method: "POST", body: "{}" });
        const get = (url: string) => new Request(`http://localhost${url}`);

        const readerResponses = [
          await lookupPost(post("/api/reader/lookup")),
          await scanPost(post("/api/reader/scan")),
          await readPost(post("/api/reader/read")),
          await lineGet(get("/api/reader/line/31-533/x.jpg/1"), {
            params: Promise.resolve({ ed: "31-533", file: "43290879-New_York-009353-0008.jpg", line: "1" }),
          }),
          await headerGet(get("/api/reader/header/31-533/x.jpg"), {
            params: Promise.resolve({ ed: "31-533", file: "43290879-New_York-009353-0008.jpg" }),
          }),
        ];
        const resolveResponse = await resolvePost(post("/api/resolve"));

        const bodies: string[] = [];
        for (const res of readerResponses) {
          expect(res.status).toBe(503);
          const text = await res.text();
          bodies.push(text);
          expect(JSON.parse(text)).toMatchObject({ error: "reader_unavailable" });
        }
        expect(resolveResponse.status).toBe(503);
        const resolveText = await resolveResponse.text();
        bodies.push(resolveText);
        expect(JSON.parse(resolveText)).toMatchObject({ error: { code: "reader_unavailable" } });

        // One log line per route call, each exactly the code; nothing else was written anywhere.
        expect(lines).toEqual(Array(6).fill('info: {"code":"fixture_refused"}'));
        const everything = [...lines, ...bodies].join("\n");
        for (const secret of secretsOf(env)) expect(everything).not.toContain(secret);

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(connectSpy).not.toHaveBeenCalled();
      }),
      { ...params, numRuns: ROUTE_RUNS },
    );
  });
});

// ---------- 3d: on -> no model, no socket ----------

describe("Property 3d: Fixture_Mode on binds no model and opens no socket", () => {
  it("has model === null (even with a key), a memory store and a fetch that answers 503 without any network", async () => {
    await fc.assert(
      fc.asyncProperty(onEnvArb, nonFixtureUrl, async (env, url) => {
        events = [];
        const b = bindReader(env as ReaderEnv, { log, makeClient });
        expect(b.ok).toBe(true);
        if (!b.ok) return;
        expect(b.deps.model).toBeNull();
        expect(makeClient).not.toHaveBeenCalled();
        expect(b.deps.store).toBeInstanceOf(MemoryKv);

        const res = await b.deps.fetch(url, { signal: AbortSignal.timeout(1000) });
        expect(res.status).toBe(503);

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(connectSpy).not.toHaveBeenCalled();
        expect(events).toEqual([]);
        const everything = lines.join("\n");
        for (const secret of secretsOf(env)) expect(everything).not.toContain(secret);
      }),
      params,
    );
  });
});

// ---------- anchors: the cases the generators must keep covering ----------

describe("Property 3 anchors", () => {
  it("the exact production refusal and the exact non-production mode", () => {
    expect(fixtureMode({ READER_FIXTURES: "1", VERCEL_ENV: "production" })).toBe("refused");
    expect(fixtureMode({ READER_FIXTURES: "1", VERCEL_ENV: "preview" })).toBe("on");
    expect(fixtureMode({ READER_FIXTURES: "1" })).toBe("on");
    expect(fixtureMode({ VERCEL_ENV: "production" })).toBe("off");
  });

  it("the generators produce both refused and on environments", () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(envArb, (env) => {
        seen.add(fixtureMode(env));
      }),
      { seed: SEED, numRuns: 300 },
    );
    expect([...seen].sort()).toEqual(["off", "on", "refused"]);
  });
});
