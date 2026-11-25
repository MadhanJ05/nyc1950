// Route files and bindings of the page reader (page-reader task 9.2).
// Requirements 2.4, 10.4, 10.5, 12.5, 12.6, 18.13-18.15.
//
// Mocks only: `globalThis.fetch` is replaced by a stub that serves a generated page image for the S3 prefix and
// emulates an Upstash REST store (backed by MemoryKv); `anthropicClient` is replaced by a recording fake, so no
// real client is built and the money guard (tests/setup/noAnthropic.ts) stays active. The working directory is a
// temp dir holding the data files, copied the way `scripts/copy-data.mjs` does.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { copyData } from "../../scripts/copy-data.mjs";
import { bindReader, resetSharedMemoryKv } from "../../src/lib/reader/bind";
import { createCostGuard, parseLimits } from "../../src/lib/reader/cost";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import type { ModelClient, ModelRequest } from "../../src/lib/reader/model";
import type { LookupStarted, ScanResponse } from "../../src/lib/reader/types";
import { smallPageJpeg } from "./helpers/mocks";
import { makeTmpDir } from "../ui/tmpDir";

const hoisted = vi.hoisted(() => ({ makeClient: vi.fn() }));
vi.mock("../../src/lib/reader/model", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/reader/model")>()),
  anthropicClient: (key: string) => hoisted.makeClient(key),
}));

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");

// Fake values. They exist only in this file and in the process environment during a test.
const KEY = "sk-ant-FAKE-secret-9f8e7d6c";
const TOKEN = "up_FAKE_token_1a2b3c4d";
const HOST = "fake-redis-host-5566.upstash.io";
const URL_VALUE = `https://${HOST}`;
const KV_HOST = "fake-kv-host-7788.upstash.io";
const KV_TOKEN = "kv_FAKE_token_5e6f7a8b";
const SECRETS = [KEY, TOKEN, HOST, KV_HOST, KV_TOKEN];

const ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "READER_DAILY_BUDGET_USD",
  "READER_MAX_PAGES",
  "READER_MAX_CALLS",
  "REMOVAL_HASH_SECRET",
  "VERCEL",
  "NODE_ENV",
] as const;

const UNAVAILABLE_BODY = {
  error: "reader_unavailable",
  message: "The page reader is not available right now. Please try again later.",
};

const ED = "31-1450";
// Image index 0 (0001) is the cover sheet, never a Page.
const ED_PAGES = ["0002", "0003", "0004", "0071"].map((n) => `00000005-NewYork-100005-${n}.jpg`);
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED] };

let CWD: string;
let JPEG: Uint8Array;

beforeAll(async () => {
  mkdirSync(tmpBase, { recursive: true });
  CWD = mkdtempSync(path.join(tmpBase, "reader-routes-"));
  copyData({ repoRoot, destDir: path.join(CWD, "data") }); // aliases.json and suppressions.json come from here
  copyFileSync(path.join(import.meta.dirname, "fixtures", "page_index.small.json"), path.join(CWD, "data", "page_index.json"));
  JPEG = await smallPageJpeg();
});

// ---------- mock network ----------

interface Net {
  calls: { host: string; url: string; authorization: string | null; cmd: string | null; key: string | null }[];
  redis(): Net["calls"];
  s3(): Net["calls"];
  kv: MemoryKv;
  failSet: boolean;
  failS3: boolean;
}

function installNet(): Net {
  const net: Net = {
    calls: [],
    redis: () => net.calls.filter((c) => c.host === HOST || c.host === KV_HOST),
    s3: () => net.calls.filter((c) => c.host.startsWith("nara-1950-census")),
    kv: new MemoryKv(),
    failSet: false,
    failS3: false,
  };
  const run = async (args: string[]): Promise<unknown> => {
    const [cmd, key, ...rest] = args;
    switch (cmd) {
      case "GET":
        return net.kv.get(key);
      case "MGET":
        return net.kv.mget([key, ...rest]);
      case "SET": {
        const ex = rest.indexOf("EX");
        await net.kv.set(key, rest[0], ex >= 0 ? Number(rest[ex + 1]) : undefined);
        return "OK";
      }
      case "INCRBY":
        return net.kv.incrBy(key, Number(rest[0]));
      case "HINCRBY":
        return net.kv.hincrBy(key, rest[0], Number(rest[1]));
      case "HGETALL":
        return Object.entries(await net.kv.hgetall(key)).flat();
      case "EXPIRE":
        return 1;
      default:
        throw new Error("unsupported command");
    }
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const u = new URL(typeof input === "string" ? input : String(input));
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const first = Array.isArray(body) ? body[0] : null;
      net.calls.push({
        host: u.host,
        url: u.toString(),
        authorization: headers.Authorization ?? null,
        cmd: typeof first === "string" ? first : Array.isArray(first) ? String(first[0]) : null,
        key: typeof first === "string" ? String((body as unknown[])[1]) : null,
      });
      if (u.host === HOST || u.host === KV_HOST) {
        if (net.failSet && Array.isArray(body) && body[0] === "SET") return new Response("nope", { status: 500 });
        if (u.pathname.endsWith("/multi-exec")) {
          const out = [];
          for (const c of body as string[][]) out.push({ result: await run(c) });
          return Response.json(out);
        }
        return Response.json({ result: await run(body as string[]) });
      }
      if (u.host.startsWith("nara-1950-census")) {
        if (net.failS3) throw new Error(`connect failed ${KEY} ${TOKEN} ${URL_VALUE}`);
        return new Response(JPEG as BodyInit, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      throw new Error(`unexpected network call to ${u.host}`);
    }),
  );
  return net;
}

// ---------- harness ----------

type Routes = {
  lookup: typeof import("../../src/app/api/reader/lookup/route");
  scan: typeof import("../../src/app/api/reader/scan/route");
  read: typeof import("../../src/app/api/reader/read/route");
  line: typeof import("../../src/app/api/reader/line/[ed]/[file]/[line]/route");
  header: typeof import("../../src/app/api/reader/header/[ed]/[file]/route");
};

async function freshRoutes(): Promise<Routes> {
  vi.resetModules();
  return {
    lookup: await import("../../src/app/api/reader/lookup/route"),
    scan: await import("../../src/app/api/reader/scan/route"),
    read: await import("../../src/app/api/reader/read/route"),
    line: await import("../../src/app/api/reader/line/[ed]/[file]/[line]/route"),
    header: await import("../../src/app/api/reader/header/[ed]/[file]/route"),
  };
}

const post = (url: string, body: unknown): Request =>
  new Request(`http://localhost/api/reader/${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const getReq = (url: string): Request => new Request(`http://localhost/api/reader/${url}`);

interface Answer {
  status: number;
  text: string;
  json: any;
  headers: Headers;
}
async function answer(res: Response): Promise<Answer> {
  const text = await res.clone().text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* an image */
  }
  return { status: res.status, text: res.headers.get("content-type")?.startsWith("image/") ? "" : text, json, headers: res.headers };
}

const lineCtx = (file: string, line = "1") => ({ params: Promise.resolve({ ed: ED, file, line }) });
const headerCtx = (file: string) => ({ params: Promise.resolve({ ed: ED, file }) });

let net: Net;
let logs: string[];
let calls: ModelRequest[];
const saved: Record<string, string | undefined> = {};

/** A fake model: records every request and fails with a message that carries every secret. */
function installClient(): void {
  calls = [];
  const client: ModelClient = {
    async call(req) {
      calls.push(req);
      throw new Error(`upstream said no: ${KEY} ${TOKEN} ${URL_VALUE}`);
    },
  };
  hoisted.makeClient.mockImplementation(() => client);
}

function setEnv(env: Partial<Record<(typeof ENV_VARS)[number], string>>): void {
  for (const [k, v] of Object.entries(env)) (process.env as Record<string, string | undefined>)[k] = v;
}

beforeEach(() => {
  for (const k of ENV_VARS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  // The New_Lookup limit (experience Req 29.5) needs a key; an obvious fake.
  process.env.REMOVAL_HASH_SECRET = "test-only-not-a-real-secret";
  vi.spyOn(process, "cwd").mockReturnValue(CWD);
  net = installNet();
  logs = [];
  const sink = (...a: unknown[]): void => void logs.push(a.map(String).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(sink);
  hoisted.makeClient.mockReset();
  installClient();
  resetSharedMemoryKv();
});

// The shared working directory belongs to the whole file (Req 34.1).
afterAll(() => {
  rmSync(CWD, { recursive: true, force: true });
});

afterEach(() => {
  for (const k of ENV_VARS) {
    if (saved[k] === undefined) delete process.env[k];
    else (process.env as Record<string, string | undefined>)[k] = saved[k];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSharedMemoryKv();
});

function expectNoSecrets(...texts: string[]): void {
  for (const t of texts) for (const s of SECRETS) expect(t).not.toContain(s);
}

// ---------- tests ----------

describe("route files", () => {
  it("declare the Node runtime, maxDuration 60 and only allowed route exports", async () => {
    const r = await freshRoutes();
    const allowed = new Set(["runtime", "dynamic", "maxDuration", "POST", "GET"]);
    for (const [name, mod] of Object.entries(r)) {
      expect(mod.runtime, name).toBe("nodejs");
      expect(mod.maxDuration, name).toBe(60);
      expect(mod.dynamic, name).toBe("force-dynamic");
      for (const k of Object.keys(mod)) expect(allowed.has(k), `${name}: ${k}`).toBe(true);
    }
    expect(typeof r.lookup.POST).toBe("function");
    expect(typeof r.scan.POST).toBe("function");
    expect(typeof r.read.POST).toBe("function");
    expect(typeof r.line.GET).toBe("function");
    expect(typeof r.header.GET).toBe("function");
  });
});

describe("no secret in any response body or log line (12.5)", () => {
  it("full flow with fake key and fake Upstash credentials, including failing model and S3", async () => {
    setEnv({ ANTHROPIC_API_KEY: KEY, UPSTASH_REDIS_REST_URL: URL_VALUE, UPSTASH_REDIS_REST_TOKEN: TOKEN, READER_DAILY_BUDGET_USD: "5" });
    const r = await freshRoutes();
    const bodies: string[] = [];

    const start = await answer(await r.lookup.POST(post("lookup", REQUEST)));
    expect(start.status).toBe(200);
    bodies.push(start.text);
    const started = start.json as LookupStarted;
    expect(started.next?.pages.length).toBeGreaterThan(0);

    // The model fails (its error text carries every secret): the scan still answers 200.
    const scan = await answer(await r.scan.POST(post("scan", { lookup_id: started.lookup_id, pages: started.next!.pages })));
    expect(scan.status).toBe(200);
    bodies.push(scan.text);
    expect(calls.length).toBeGreaterThan(0); // budget is set: the guard let calls through to the fake client

    // Requests the handlers reject.
    const bad = await answer(await r.scan.POST(post("scan", { lookup_id: "x", pages: ["a"] })));
    expect(bad.status).toBe(400);
    bodies.push(bad.text);
    bodies.push((await answer(await r.read.POST(post("read", { lookup_id: started.lookup_id, pages: [ED_PAGES[0]] })))).text);
    bodies.push((await answer(await r.lookup.POST(new Request("http://localhost/api/reader/lookup", { method: "POST", body: "{bad" })))).text);

    // Crops: a good one, an unknown page, then an S3 failure whose error text carries the secrets.
    const crop = await r.line.GET(getReq("line"), lineCtx(ED_PAGES[0]));
    expect(crop.status).toBe(200);
    expect(crop.headers.get("content-type")).toBe("image/jpeg");
    const head = await r.header.GET(getReq("header"), headerCtx(ED_PAGES[0]));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("image/jpeg");
    bodies.push((await answer(await r.line.GET(getReq("line"), lineCtx("nope.jpg")))).text);
    bodies.push((await answer(await r.header.GET(getReq("header"), headerCtx("nope.jpg")))).text);
    net.failS3 = true;
    const down = await answer(await r.line.GET(getReq("line"), lineCtx(ED_PAGES[1])));
    expect(down.status).toBe(502);
    expect(down.headers.get("cache-control")).toBe("no-store");
    bodies.push(down.text);
    const downHeader = await answer(await r.header.GET(getReq("header"), headerCtx(ED_PAGES[1])));
    expect(downHeader.status).toBe(502);
    bodies.push(downHeader.text);

    expectNoSecrets(...bodies, ...logs);
    for (const b of bodies) {
      expect(b).not.toMatch(/https?:\/\//);
      expect(b).not.toContain("Bearer");
      expect(b).not.toMatch(/UPSTASH|ANTHROPIC|KV_REST/);
    }
    // The Upstash binding was used, with the bearer token, and every reader key is under `rd:v1:`.
    expect(net.redis().length).toBeGreaterThan(0);
    expect(net.redis().every((c) => c.authorization === `Bearer ${TOKEN}`)).toBe(true);
    const keys = net.redis().map((c) => c.key).filter((k): k is string => k !== null);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => k.startsWith("rd:v1:") && !k.startsWith("geo:"))).toBe(true);
    expect(hoisted.makeClient).toHaveBeenCalledWith(KEY);
  });

  it("a lookup record that cannot be written gives 503 reader_unavailable and no Lookup_Id", async () => {
    setEnv({ UPSTASH_REDIS_REST_URL: URL_VALUE, UPSTASH_REDIS_REST_TOKEN: TOKEN });
    net.failSet = true; // UpstashKv.set swallows the error; handleLookup reads the record back
    const r = await freshRoutes();
    const res = await answer(await r.lookup.POST(post("lookup", REQUEST)));
    expect(res.status).toBe(503);
    expect(res.json).toEqual(UNAVAILABLE_BODY);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expectNoSecrets(res.text, ...logs);
  });
});

describe("a missing or broken store gives a reader-unavailable error that names no value (12.6)", () => {
  const cases: [string, Partial<Record<(typeof ENV_VARS)[number], string>>][] = [
    ["only the Upstash URL", { UPSTASH_REDIS_REST_URL: URL_VALUE, ANTHROPIC_API_KEY: KEY }],
    ["only the Upstash token", { UPSTASH_REDIS_REST_TOKEN: TOKEN, ANTHROPIC_API_KEY: KEY }],
    ["only the KV URL", { KV_REST_API_URL: `https://${KV_HOST}`, ANTHROPIC_API_KEY: KEY }],
    ["URL from one pair and token from the other", { UPSTASH_REDIS_REST_URL: URL_VALUE, KV_REST_API_TOKEN: KV_TOKEN }],
    ["a malformed URL with a token", { UPSTASH_REDIS_REST_URL: "not a url", UPSTASH_REDIS_REST_TOKEN: TOKEN }],
    ["no pair on Vercel production", { NODE_ENV: "production", VERCEL: "1", ANTHROPIC_API_KEY: KEY }],
  ];

  it.each(cases)("%s: 503 on all five routes, no network, no model", async (_name, env) => {
    setEnv(env);
    const r = await freshRoutes();
    const out = [
      await answer(await r.lookup.POST(post("lookup", REQUEST))),
      await answer(await r.scan.POST(post("scan", { lookup_id: "a".repeat(22), pages: [ED_PAGES[0]] }))),
      await answer(await r.read.POST(post("read", { lookup_id: "a".repeat(22), pages: [ED_PAGES[0]] }))),
      await answer(await r.line.GET(getReq("line"), lineCtx(ED_PAGES[0]))),
      await answer(await r.header.GET(getReq("header"), headerCtx(ED_PAGES[0]))),
    ];
    for (const o of out) {
      expect(o.status).toBe(503);
      expect(o.json).toEqual(UNAVAILABLE_BODY);
      expect(o.headers.get("cache-control")).toBe("no-store");
    }
    expect(net.calls).toHaveLength(0); // no S3 request, no store request
    expect(calls).toHaveLength(0);
    expect(hoisted.makeClient).not.toHaveBeenCalled();
    const text = [...out.map((o) => o.text), ...logs].join("\n");
    expectNoSecrets(text);
    for (const v of ["not a url", "UPSTASH", "KV_REST", "VERCEL"]) expect(text).not.toContain(v);
  });

  it("a missing Page_Index gives 503 reader_unavailable", async () => {
    setEnv({ ANTHROPIC_API_KEY: KEY });
    const noIndexCwd = makeTmpDir("reader-noindex-");
    copyData({ repoRoot, destDir: path.join(noIndexCwd, "data") });
    rmSync(path.join(noIndexCwd, "data", "page_index.json"), { force: true }); // task 13 commits it: remove the copy
    vi.spyOn(process, "cwd").mockReturnValue(noIndexCwd);
    const r = await freshRoutes();
    const a = await answer(await r.lookup.POST(post("lookup", REQUEST)));
    const b = await answer(await r.line.GET(getReq("line"), lineCtx(ED_PAGES[0])));
    const c = await answer(await r.header.GET(getReq("header"), headerCtx(ED_PAGES[0])));
    for (const o of [a, b, c]) {
      expect(o.status).toBe(503);
      expect(o.json).toEqual(UNAVAILABLE_BODY);
    }
    expect(net.calls).toHaveLength(0); // 2.4: no S3 request, no model call
    expect(calls).toHaveLength(0);
  });
});

describe("memory fallback for development (owner override)", () => {
  it("no Upstash variable: lookup and scan share one MemoryKv even across separately loaded route modules", async () => {
    const first = await freshRoutes();
    const start = await answer(await first.lookup.POST(post("lookup", REQUEST)));
    expect(start.status).toBe(200);
    const started = start.json as LookupStarted;

    const second = await freshRoutes(); // new module instances, as if the bundler gave each route its own copy
    const scan = await answer(await second.scan.POST(post("scan", { lookup_id: started.lookup_id, pages: started.next!.pages })));
    expect(scan.status).toBe(200); // not invalid_request: the Lookup record was found
    const body = scan.json as ScanResponse;
    expect(body.lookup_id).toBe(started.lookup_id);
    expect(net.redis()).toHaveLength(0);
    expect(hoisted.makeClient).not.toHaveBeenCalled();
  });

  it("no API key: no client is built, no model call is made and the scan says the reader is unavailable", async () => {
    const r = await freshRoutes();
    const started = (await answer(await r.lookup.POST(post("lookup", REQUEST)))).json as LookupStarted;
    const scan = await answer(await r.scan.POST(post("scan", { lookup_id: started.lookup_id, pages: started.next!.pages })));
    expect(scan.status).toBe(200);
    expect((scan.json as ScanResponse).notices).toContain("reader_unavailable");
    expect(hoisted.makeClient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(net.s3()).toHaveLength(0); // nothing is fetched when nothing can be read
    expectNoSecrets(scan.text, ...logs);
  });

  it("a key but no READER_DAILY_BUDGET_USD: cache-only, the client is never called", async () => {
    setEnv({ ANTHROPIC_API_KEY: KEY });
    const r = await freshRoutes();
    const started = (await answer(await r.lookup.POST(post("lookup", REQUEST)))).json as LookupStarted;
    const scan = await answer(await r.scan.POST(post("scan", { lookup_id: started.lookup_id, pages: started.next!.pages })));
    expect(scan.status).toBe(200);
    expect((scan.json as ScanResponse).notices).toContain("budget_exhausted");
    expect(calls).toHaveLength(0);
    expect(net.s3()).toHaveLength(0);
    expectNoSecrets(scan.text, ...logs);
  });

  it("an invalid budget value is cache-only too", async () => {
    for (const v of ["", "abc", "0", "-3"]) {
      setEnv({ ANTHROPIC_API_KEY: KEY, READER_DAILY_BUDGET_USD: v });
      const r = await freshRoutes();
      const started = (await answer(await r.lookup.POST(post("lookup", REQUEST)))).json as LookupStarted;
      const scan = await answer(await r.scan.POST(post("scan", { lookup_id: started.lookup_id, pages: started.next!.pages })));
      expect((scan.json as ScanResponse).notices, `budget "${v}"`).toContain("budget_exhausted");
      expect(calls).toHaveLength(0);
    }
  });
});

describe("bindReader (unit)", () => {
  const log = { event: () => undefined };
  const base = { pageIndex: async () => { throw new Error("unused"); }, log };

  it("Upstash pair: binds UpstashKv (not the memory store)", () => {
    const memory = new MemoryKv();
    const b = bindReader({ UPSTASH_REDIS_REST_URL: URL_VALUE, UPSTASH_REDIS_REST_TOKEN: TOKEN }, { ...base, memoryStore: memory });
    expect(b.ok).toBe(true);
    if (b.ok) expect(b.deps.store).not.toBe(memory);
  });

  it("KV pair is the fallback pair, same rule as the resolver", () => {
    const b = bindReader({ KV_REST_API_URL: `https://${KV_HOST}`, KV_REST_API_TOKEN: KV_TOKEN }, { ...base });
    expect(b.ok).toBe(true);
  });

  it("no variables: the same process-wide MemoryKv on every call", () => {
    const a = bindReader({}, base);
    const b = bindReader({}, base);
    expect(a.ok && b.ok && a.deps.store === b.deps.store).toBe(true);
  });

  it("NODE_ENV=production without VERCEL keeps the fallback (next start on one machine); with VERCEL it is refused", () => {
    expect(bindReader({ NODE_ENV: "production" }, base).ok).toBe(true);
    expect(bindReader({ NODE_ENV: "development", VERCEL: "1" }, base).ok).toBe(true);
    expect(bindReader({ NODE_ENV: "production", VERCEL: "1" }, base)).toEqual({ ok: false, reason: "store_required_in_production" });
    expect(bindReader({ NODE_ENV: "production", VERCEL: "1", UPSTASH_REDIS_REST_URL: URL_VALUE, UPSTASH_REDIS_REST_TOKEN: TOKEN }, base).ok).toBe(true);
  });

  it("half a pair is a misconfiguration, a blank value counts as unset", () => {
    expect(bindReader({ UPSTASH_REDIS_REST_URL: URL_VALUE }, base)).toEqual({ ok: false, reason: "store_misconfigured" });
    expect(bindReader({ KV_REST_API_TOKEN: TOKEN }, base)).toEqual({ ok: false, reason: "store_misconfigured" });
    expect(bindReader({ UPSTASH_REDIS_REST_URL: "  ", UPSTASH_REDIS_REST_TOKEN: "" }, base).ok).toBe(true);
    // a complete pair wins over a stray half of the other pair (the resolver's rule)
    expect(bindReader({ UPSTASH_REDIS_REST_URL: URL_VALUE, UPSTASH_REDIS_REST_TOKEN: TOKEN, KV_REST_API_URL: "x" }, base).ok).toBe(true);
  });

  it("the API key decides between a client and null; a blank key is no key", () => {
    const made: string[] = [];
    const fake: ModelClient = { call: async () => ({ text: null, stopReason: null, usage: null, error: "api" }) };
    const makeClient = (k: string): ModelClient => (made.push(k), fake);
    const none = bindReader({}, { ...base, makeClient });
    const blank = bindReader({ ANTHROPIC_API_KEY: "   " }, { ...base, makeClient });
    const some = bindReader({ ANTHROPIC_API_KEY: ` ${KEY} ` }, { ...base, makeClient });
    expect(none.ok && none.deps.model).toBeNull();
    expect(blank.ok && blank.deps.model).toBeNull();
    expect(some.ok && some.deps.model).toBe(fake);
    expect(made).toEqual([KEY]);
  });

  it("createGuard is the cost guard: unset budget is cache-only, a set budget lets a call through", async () => {
    const info = { kind: "scan", ed: ED, file: ED_PAGES[0], model: "claude-haiku-5-5", imageWidth: 2000, imageHeight: 600, maxTokens: 16000 } as const;
    const cacheOnly = bindReader({}, base);
    if (!cacheOnly.ok) throw new Error("bind failed");
    const g0 = cacheOnly.deps.createGuard("a".repeat(22));
    expect(await g0.admitPage({ kind: "scan", ed: ED, file: ED_PAGES[0] })).toBe("budget");
    expect(await g0.admitCall(info as never)).toEqual({ ok: false, stop: "budget" });

    const funded = bindReader({ READER_DAILY_BUDGET_USD: "5" }, base);
    if (!funded.ok) throw new Error("bind failed");
    const g1 = funded.deps.createGuard("b".repeat(22));
    expect(await g1.admitPage({ kind: "scan", ed: ED, file: ED_PAGES[0] })).toBeNull();
    expect((await g1.admitCall(info as never)).ok).toBe(true);
  });

  it("the cost guard of the routes equals createCostGuard with parseLimits of the three variables", async () => {
    const store = new MemoryKv();
    const env = { READER_DAILY_BUDGET_USD: "5", READER_MAX_PAGES: "1", READER_MAX_CALLS: "bogus" };
    const b = bindReader(env, { ...base, memoryStore: store, now: () => 1_000_000 });
    if (!b.ok) throw new Error("bind failed");
    const expected = createCostGuard({
      store: new MemoryKv(),
      lookupId: "c".repeat(22),
      limits: parseLimits({ dailyBudgetUsd: "5", maxPages: "1", maxCalls: "bogus" }),
      now: () => 1_000_000,
    });
    const page = (n: number) => ({ kind: "scan" as const, ed: ED, file: `f${n}.jpg` });
    const got = b.deps.createGuard("c".repeat(22));
    expect([await got.admitPage(page(1)), await got.admitPage(page(2))]).toEqual([await expected.admitPage(page(1)), await expected.admitPage(page(2))]);
    expect(await got.admitPage(page(2))).toBe("cap_pages"); // maxPages = 1
  });
});

describe("static data reaches the runtime path (copy-data and file tracing)", () => {
  it("copy-data puts aliases.json and suppressions.json where the loaders read them (<cwd>/data/<name>)", async () => {
    const { createAliasLoader } = await import("../../src/lib/reader/aliases");
    const { createSuppressionLoader } = await import("../../src/lib/reader/evidence");
    const { createPageIndexLoader } = await import("../../src/lib/reader/pageIndex");
    const aliases = await createAliasLoader()(); // default path = <cwd>/data/aliases.json, cwd mocked to CWD
    expect(aliases.manhattan.length).toBeGreaterThan(0);
    expect((await createSuppressionLoader()()).size).toBe(0);
    expect((await createPageIndexLoader()()).has("manhattan", ED)).toBe(true);
  });

  it("the committed source files are the ones that copy-data copies", () => {
    for (const f of ["aliases.json", "suppressions.json"]) {
      expect(existsSync(path.join(CWD, "data", f)), f).toBe(true);
    }
  });

  it("next.config traces the three reader data files into every reader route", async () => {
    const cfg = (await import("../../next.config")).default;
    const inc = cfg.outputFileTracingIncludes ?? {};
    for (const route of [
      "/api/reader/lookup",
      "/api/reader/scan",
      "/api/reader/read",
      "/api/reader/line/[ed]/[file]/[line]",
      "/api/reader/header/[ed]/[file]",
      "/api/reader/strip/[ed]/[file]",
      "/api/reader/page/[ed]/[file]",
    ]) {
      // Next matches the keys as picomatch globs, where `[ed]` is a character class: a dynamic segment is written `*`.
      const key = route.replace(/\[[^\]]+\]/g, "*");
      expect(inc[key], route).toEqual(
        expect.arrayContaining(["./data/page_index.json", "./data/aliases.json", "./data/suppressions.json"]),
      );
    }
    expect(inc["/api/resolve"]).toEqual(["./data/**"]);
  });
});
