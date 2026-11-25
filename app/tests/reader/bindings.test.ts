// Cache bindings of the page reader (page-reader task 9.3). Requirements 10.4, 10.5.
//
//   1. The routes bind the Reader_Cache to Upstash under the `rd:v1:` key functions, never under `geo:v1:`.
//   2. Test dependencies bind `MemoryKv`, not Upstash.
//   3. No file that git tracks (or would add) under `data/` or `app/data/` holds an `rd:v1:` key, so no
//      pre-read result is ever committed.
//
// Mocks only: `globalThis.fetch` is replaced by a stub that emulates an Upstash REST store (backed by MemoryKv)
// and serves a generated image for S3. The Anthropic client factory is replaced by a recording fake, so no real
// client is built and the money guard (tests/setup/noAnthropic.ts) stays active. The credential values below are
// fake and exist only in this file. The only process the test starts is the read-only `git ls-files`.
import { execFileSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, lstatSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { copyData } from "../../scripts/copy-data.mjs";
import { bindReader, resetSharedMemoryKv } from "../../src/lib/reader/bind";
import { KEY_PREFIX, headerKey, readKey, scanKey } from "../../src/lib/reader/cache";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { UpstashKv } from "../../src/lib/reader/kv/upstash";
import type { ModelClient } from "../../src/lib/reader/model";
import type { LookupStarted, PageScan } from "../../src/lib/reader/types";
import { smallPageJpeg } from "./helpers/mocks";
import { makeTmpDir } from "../ui/tmpDir";

const hoisted = vi.hoisted(() => ({ makeClient: vi.fn() }));
vi.mock("../../src/lib/reader/model", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/reader/model")>()),
  anthropicClient: (key: string) => hoisted.makeClient(key),
}));

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const appRoot = path.join(repoRoot, "app");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");

// Fake values: they exist only in this file.
const KEY = "sk-ant-FAKE-bindings-4c3b2a19";
const TOKEN = "up_FAKE_bindings_token_77aa";
const HOST = "fake-bindings-host-1234.upstash.io";
const URL_VALUE = `https://${HOST}`;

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

const ED = "31-1450";
const REQUEST = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED] };
const PAGE = { ed: ED, file: "00000005-NewYork-100005-0002.jpg" };
const EMPTY_SCAN: PageScan = { v: 1, entries: [] };

let CWD: string;
let JPEG: Uint8Array;

beforeAll(async () => {
  mkdirSync(tmpBase, { recursive: true });
  CWD = mkdtempSync(path.join(tmpBase, "reader-bindings-"));
  copyData({ repoRoot, destDir: path.join(CWD, "data") });
  copyFileSync(path.join(import.meta.dirname, "fixtures", "page_index.small.json"), path.join(CWD, "data", "page_index.json"));
  JPEG = await smallPageJpeg();
});

// ---------- mock network: an Upstash REST emulation that records every key it is asked about ----------

interface Net {
  /** Every Redis command seen, as [COMMAND, key...]. A key is any argument that is a key position. */
  commands: { host: string; cmd: string; keys: string[]; authorization: string | null }[];
  /** Every request URL that was not Redis or S3. Must stay empty. */
  other: string[];
  s3Count: number;
  kv: MemoryKv;
}

function keysOf(args: string[]): string[] {
  const [cmd, ...rest] = args;
  if (cmd === "MGET") return rest;
  return rest.length > 0 ? [rest[0]] : []; // GET, SET, INCRBY, HINCRBY, HGETALL, EXPIRE: the key is the first argument
}

function installNet(): Net {
  const net: Net = { commands: [], other: [], s3Count: 0, kv: new MemoryKv() };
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
      if (u.host === HOST) {
        const body = JSON.parse(String(init?.body)) as string[] | string[][];
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const authorization = headers.Authorization ?? null;
        const list: string[][] = u.pathname.endsWith("/multi-exec") ? (body as string[][]) : [body as string[]];
        for (const c of list) net.commands.push({ host: u.host, cmd: c[0], keys: keysOf(c), authorization });
        if (u.pathname.endsWith("/multi-exec")) {
          const out = [];
          for (const c of list) out.push({ result: await run(c) });
          return Response.json(out);
        }
        return Response.json({ result: await run(list[0]) });
      }
      if (u.host.startsWith("nara-1950-census")) {
        net.s3Count++;
        return new Response(JPEG as BodyInit, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      net.other.push(u.host);
      throw new Error("unexpected network call");
    }),
  );
  return net;
}

// ---------- harness ----------

const saved: Record<string, string | undefined> = {};
let net: Net;
let modelCalls: number;

beforeEach(() => {
  for (const k of ENV_VARS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  // The New_Lookup limit (experience Req 29.5) needs a key; an obvious fake.
  process.env.REMOVAL_HASH_SECRET = "test-only-not-a-real-secret";
  vi.spyOn(process, "cwd").mockReturnValue(CWD);
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
  net = installNet();
  modelCalls = 0;
  hoisted.makeClient.mockReset();
  const client: ModelClient = {
    async call() {
      modelCalls++;
      return { text: JSON.stringify({ entries: [] }), stopReason: "end_turn", usage: { input: 2700, output: 900 } };
    },
  };
  hoisted.makeClient.mockImplementation(() => client);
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

const post = (url: string, body: unknown): Request =>
  new Request(`http://localhost/api/reader/${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const allKeys = (): string[] => net.commands.flatMap((c) => c.keys);

// ---------- 1. the routes bind Upstash under rd:v1: ----------

describe("routes bind Upstash under the rd:v1: key functions (Req 10.4)", () => {
  const ROUTE_FILES = [
    "src/app/api/reader/lookup/route.ts",
    "src/app/api/reader/scan/route.ts",
    "src/app/api/reader/read/route.ts",
    "src/app/api/reader/line/[ed]/[file]/[line]/route.ts",
    "src/app/api/reader/header/[ed]/[file]/route.ts",
  ];

  it("every route file gets its store only from bindReader and names no store or key prefix itself", () => {
    for (const rel of ROUTE_FILES) {
      const src = readFileSync(path.join(appRoot, rel), "utf8");
      expect(src, rel).toContain("bindReader(process.env)");
      expect(src, rel).not.toMatch(/MemoryKv|UpstashKv|FileKv|geo:v1|rd:v1/);
    }
  });

  it("with a complete credential pair, bindReader binds UpstashKv and every key the cache uses is an rd:v1: key", async () => {
    const bound = bindReader({ UPSTASH_REDIS_REST_URL: URL_VALUE, UPSTASH_REDIS_REST_TOKEN: TOKEN });
    if (!bound.ok) throw new Error("expected a binding");
    expect(bound.deps.store).toBeInstanceOf(UpstashKv);
    expect(bound.deps.store).not.toBeInstanceOf(MemoryKv);

    await bound.deps.cache.putScan(PAGE, EMPTY_SCAN);
    expect(await bound.deps.cache.getScan(PAGE)).toEqual(EMPTY_SCAN);

    // The write went to the Upstash host, with the bearer token, under exactly the scanKey function's key.
    const sets = net.commands.filter((c) => c.cmd === "SET");
    expect(sets.map((c) => c.keys[0])).toEqual([scanKey(PAGE)]);
    expect(net.commands.every((c) => c.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(scanKey(PAGE).startsWith(KEY_PREFIX)).toBe(true);
    expect(readKey(PAGE).startsWith(KEY_PREFIX)).toBe(true);
    expect(headerKey(PAGE).startsWith(KEY_PREFIX)).toBe(true);
    for (const k of allKeys()) {
      expect(k.startsWith(KEY_PREFIX), k).toBe(true);
      expect(k.startsWith("geo:"), k).toBe(false);
    }
    expect(net.other).toEqual([]);
  });

  it("the KV_REST_API_* pair binds Upstash as well", () => {
    const bound = bindReader({ KV_REST_API_URL: URL_VALUE, KV_REST_API_TOKEN: TOKEN });
    if (!bound.ok) throw new Error("expected a binding");
    expect(bound.deps.store).toBeInstanceOf(UpstashKv);
  });

  it("the real routes, run with the Upstash pair in the environment, touch Redis only under rd:v1: and write the scan under scanKey", async () => {
    (process.env as Record<string, string | undefined>).UPSTASH_REDIS_REST_URL = URL_VALUE;
    (process.env as Record<string, string | undefined>).UPSTASH_REDIS_REST_TOKEN = TOKEN;
    (process.env as Record<string, string | undefined>).ANTHROPIC_API_KEY = KEY;
    (process.env as Record<string, string | undefined>).READER_DAILY_BUDGET_USD = "5";
    vi.resetModules();
    const lookup = await import("../../src/app/api/reader/lookup/route");
    const scan = await import("../../src/app/api/reader/scan/route");

    const started = (await (await lookup.POST(post("lookup", REQUEST))).json()) as LookupStarted;
    expect(started.next).not.toBeNull();
    const { ed, pages } = started.next!;
    const res = await scan.POST(post("scan", { lookup_id: started.lookup_id, pages }));
    expect(res.status).toBe(200);
    expect(modelCalls).toBeGreaterThan(0); // the fake client, not a real one

    const keys = allKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k.startsWith(KEY_PREFIX), k).toBe(true);
      expect(k.startsWith("geo:"), k).toBe(false);
    }
    expect(keys.some((k) => k.startsWith(`${KEY_PREFIX}lk:`))).toBe(true); // the Lookup record
    const written = new Set(net.commands.filter((c) => c.cmd === "SET").map((c) => c.keys[0]));
    for (const file of pages) expect(written.has(scanKey({ ed, file })), file).toBe(true);
    expect(net.other).toEqual([]);
  });
});

// ---------- 2. test dependencies bind MemoryKv ----------

describe("test dependencies bind MemoryKv, not Upstash (Req 10.5)", () => {
  it("with no store variable set, bindReader binds the per-process MemoryKv and sends no Redis request", async () => {
    const a = bindReader({});
    const b = bindReader({});
    if (!a.ok || !b.ok) throw new Error("expected a binding");
    expect(a.deps.store).toBeInstanceOf(MemoryKv);
    expect(a.deps.store).not.toBeInstanceOf(UpstashKv);
    expect(b.deps.store).toBe(a.deps.store); // one store per process, so the lookup, scan and read routes agree

    await a.deps.cache.putScan(PAGE, EMPTY_SCAN);
    expect(await b.deps.cache.getScan(PAGE)).toEqual(EMPTY_SCAN);
    expect(net.commands).toEqual([]);
    expect(net.other).toEqual([]);
    expect(a.deps.model).toBeNull(); // no key, no client
  });

  it("a memoryStore override is bound as given, and the test environment never reaches Upstash", async () => {
    const mem = new MemoryKv();
    const bound = bindReader({}, { memoryStore: mem });
    if (!bound.ok) throw new Error("expected a binding");
    expect(bound.deps.store).toBe(mem);
    await bound.deps.cache.putScan(PAGE, EMPTY_SCAN);
    expect(await mem.get(scanKey(PAGE))).not.toBeNull();
    expect(net.commands).toEqual([]);
  });

  it("the shared test helpers build their stores from MemoryKv, and no other test file names the Upstash binding", () => {
    const testsDir = path.join(appRoot, "tests");
    expect(readFileSync(path.join(testsDir, "reader", "helpers", "mocks.ts"), "utf8")).toMatch(/new MemoryKv\(/);

    // These files exercise the Upstash binding itself, with `fetch` mocked: they may name it.
    const allowed = new Set(["bindings.test.ts", "secrets.test.ts", "upstashKv.test.ts"]);
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|mts)$/.test(e.name) && !allowed.has(e.name)) {
          const src = readFileSync(p, "utf8");
          if (/UpstashKv|kv\/upstash|UPSTASH_REDIS_REST|KV_REST_API/.test(src)) offenders.push(path.relative(testsDir, p));
        }
      }
    };
    walk(testsDir);
    // The resolver's own tests bind the resolver's Upstash geocode cache with a mocked fetch; they are not reader tests.
    expect(offenders.filter((f) => f.startsWith(`reader${path.sep}`))).toEqual([]);
  });
});

// ---------- 3. no committed cache ----------

const NEEDLE = Buffer.from(KEY_PREFIX, "latin1");

/** True when the file holds `needle`. Streams in chunks, so a large file is never loaded whole. */
function fileContains(file: string, needle: Buffer = NEEDLE, chunkSize = 1 << 20): boolean {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(chunkSize);
    let tail: Buffer = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, buf, 0, chunkSize, null);
      if (n === 0) return false;
      const window = Buffer.concat([tail, buf.subarray(0, n)]);
      if (window.includes(needle)) return true;
      tail = Buffer.from(window.subarray(Math.max(0, window.length - (needle.length - 1))));
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Files git tracks, plus untracked files that are not ignored (they would be committed by a plain `git add`),
 * under the given pathspecs. Read-only. Throws, and so fails the test, when git cannot answer.
 */
function gitFiles(specs: string[]): string[] {
  try {
    const out = execFileSync("git", ["-C", repoRoot, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...specs], {
      maxBuffer: 256 * 1024 * 1024,
    });
    return out
      .toString("utf8")
      .split("\0")
      .filter((f) => f !== "");
  } catch (e) {
    const why = (e as { code?: string; stderr?: Buffer }).code ?? String((e as { stderr?: Buffer }).stderr ?? e);
    throw new Error(`git ls-files could not run, so the no-committed-cache check cannot be done (${why}). Install git or run inside the repository.`);
  }
}

describe("no committed cache (Req 10.5)", () => {
  it("git can list the repository (the check below is not vacuous)", () => {
    const dataFiles = gitFiles(["data"]);
    expect(dataFiles.length, "git lists no file under data/").toBeGreaterThan(0);
    expect(dataFiles).toContain("data/ref/aliases.json");
  });

  it("the scanner finds the key prefix, including across a chunk boundary, and skips files without it", () => {
    const dir = makeTmpDir("reader-bindings-scan-");
    const withKey = path.join(dir, "with.json");
    const without = path.join(dir, "without.json");
    // Put the prefix so that it straddles the 16-byte chunk boundary.
    writeFileSync(withKey, `${"x".repeat(13)}rd:v1:scan:m:v:31-1450:f.jpg`);
    writeFileSync(without, `${"x".repeat(200)}rd:v:1: rd-v1 geo:v1:abc`);
    expect(fileContains(withKey, NEEDLE, 16)).toBe(true);
    expect(fileContains(withKey)).toBe(true);
    expect(fileContains(without, NEEDLE, 16)).toBe(false);
    expect(fileContains(without)).toBe(false);
  });

  it("no file git tracks under data/ or app/data/ contains an rd:v1: key", () => {
    const files = gitFiles(["data", "app/data"]);
    const offenders: string[] = [];
    for (const rel of files) {
      const abs = path.join(repoRoot, rel);
      // A tracked file deleted from the working tree has no content to hold a key; a symlink is not followed.
      if (!existsSync(abs) || !lstatSync(abs).isFile()) continue;
      if (fileContains(abs)) offenders.push(rel);
    }
    expect(offenders, "files holding an rd:v1: key (cached reader data must not be committed)").toEqual([]);
  });
});
