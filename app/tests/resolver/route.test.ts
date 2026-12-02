// Route handler tests (task 13.9; requirements 11.7, 13.10, 19.1-19.7, 19.9, 19.10).
// No network: `globalThis.fetch` is replaced by a mock that answers the Census geocoder and an
// Upstash REST store. Data comes from a temp working directory that holds the committed files
// copied the way `scripts/copy-data.mjs` does.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { copyData } from "../../scripts/copy-data.mjs";
import { makeTmpDir } from "../ui/tmpDir";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");

const SECRET_TOKEN = "tok_SECRET_route_7a6b5c";
const SECRET_HOST = "route-secret-host-4321.upstash.io";
const KV_SECRET_TOKEN = "kv_SECRET_route_1d2e3f";
const KV_HOST = "kv-secret-host-8765.upstash.io";
const ALL_SECRETS = [SECRET_TOKEN, SECRET_HOST, KV_SECRET_TOKEN, KV_HOST];

const ENV_VARS = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"] as const;

const sample = (): any => JSON.parse(readFileSync(path.join(import.meta.dirname, "samples", "geographies_74_e_7th.json"), "utf8"));

// ---------------------------------------------------------------------------------------------
// Working directories

type CwdKind = "full" | "no_dataset" | "no_coverage";

function makeCwd(kind: CwdKind): string {
  mkdirSync(tmpBase, { recursive: true });
  // `full` is made once in beforeAll and shared; the others belong to one test and are removed after it (Req 34.1).
  const dir = kind === "full" ? mkdtempSync(path.join(tmpBase, `route-${kind}-`)) : makeTmpDir(`route-${kind}-`);
  const dataDir = path.join(dir, "data");
  if (kind === "full") copyData({ repoRoot, destDir: dataDir });
  if (kind === "no_dataset") {
    mkdirSync(dataDir, { recursive: true });
    copyFileSync(path.join(repoRoot, "data", "ref", "coverage.json"), path.join(dataDir, "coverage.json"));
  }
  return dir;
}

let FULL_CWD: string;

// ---------------------------------------------------------------------------------------------
// Mock network: Census geocoder + Upstash REST

interface Call {
  url: string;
  host: string;
  method: string;
  authorization: string | null;
  body: string | null;
}

interface Net {
  calls: Call[];
  census(): Call[];
  redis(): Call[];
  store: Map<string, string>;
  /** Replace the Census answer. */
  setCensus(f: (url: URL) => Response | Promise<Response>): void;
  /** Make every Upstash call throw an error whose text carries the secrets. */
  failRedis(on: boolean): void;
}

const okBody = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function installNet(): Net {
  const calls: Call[] = [];
  const store = new Map<string, string>();
  let census: (url: URL) => Response | Promise<Response> = () => okBody(sample());
  let redisFails = false;
  const fn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ url: u.toString(), host: u.host, method: init?.method ?? "GET", authorization: headers.Authorization ?? null, body });
    if (u.host === "geocoding.geo.census.gov") return census(u);
    if (u.host === SECRET_HOST || u.host === KV_HOST) {
      if (redisFails) throw new Error(`connect ECONNREFUSED ${u.host} Bearer ${SECRET_TOKEN} ${KV_SECRET_TOKEN}`);
      const [cmd, key, value] = JSON.parse(body ?? "[]") as string[];
      if (cmd === "SET") {
        store.set(key, value);
        return okBody({ result: "OK" });
      }
      return okBody({ result: store.get(key) ?? null });
    }
    throw new Error(`unexpected network call to ${u.host}`);
  });
  vi.stubGlobal("fetch", fn);
  return {
    calls,
    census: () => calls.filter((c) => c.host === "geocoding.geo.census.gov"),
    redis: () => calls.filter((c) => c.host === SECRET_HOST || c.host === KV_HOST),
    store,
    setCensus: (f) => {
      census = f;
    },
    failRedis: (on) => {
      redisFails = on;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Harness helpers

type Route = typeof import("../../src/app/api/resolve/route");

async function freshRoute(): Promise<Route> {
  vi.resetModules();
  return import("../../src/app/api/resolve/route");
}

function req(body: unknown, init: { contentType?: string | null; method?: string } = {}): Request {
  const headers: Record<string, string> = {};
  if (init.contentType !== null) headers["content-type"] = init.contentType ?? "application/json";
  const method = init.method ?? "POST";
  return new Request("http://localhost/api/resolve", {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : typeof body === "string" ? body : body instanceof Uint8Array ? (body as unknown as BodyInit) : JSON.stringify(body),
  });
}

async function call(route: Route, body: unknown, init?: Parameters<typeof req>[1]): Promise<{ http: number; text: string; json: any; headers: Headers }> {
  const res = await route.POST(req(body, init));
  const text = await res.text();
  return { http: res.status, text, json: JSON.parse(text), headers: res.headers };
}

let net: Net;
let logs: string[];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_VARS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  vi.spyOn(process, "cwd").mockReturnValue(FULL_CWD);
  net = installNet();
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
});

afterEach(() => {
  for (const k of ENV_VARS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("../../src/lib/resolver/resolve");
});

beforeAll(() => {
  FULL_CWD = makeCwd("full");
});

// The shared `full` directory belongs to the whole file (Req 34.1).
afterAll(() => {
  rmSync(FULL_CWD, { recursive: true, force: true });
});

const MAN = { address: "74 E 7th St", city: "New York" };

function expectNoSecrets(...texts: string[]): void {
  for (const t of texts) for (const s of ALL_SECRETS) expect(t).not.toContain(s);
}

// ---------------------------------------------------------------------------------------------

describe("route module", () => {
  it("declares the Node runtime, a 30 s limit and only allowed route exports", async () => {
    const route = await freshRoute();
    expect(route.runtime).toBe("nodejs");
    expect(route.maxDuration).toBe(30);
    expect(route.dynamic).toBe("force-dynamic");
    const allowed = new Set(["runtime", "dynamic", "maxDuration", "POST", "GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
    for (const k of Object.keys(route)) expect(allowed.has(k)).toBe(true);
  });

  it("only the resolver route and the seven reader route files read the process environment (19.9, reader 12.5)", () => {
    const srcDir = path.join(repoRoot, "app", "src");
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = path.join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(n)) files.push(p);
      }
    };
    walk(srcDir);
    const readers = files.filter((f) => /process\s*\.\s*env|import\s*\.\s*meta\s*\.\s*env/.test(readFileSync(f, "utf8")));
    // Allowlist: the resolver route, and the 7 reader route files (page-reader task 9.2, the Strip route of experience task 4.1 and the Page_Image route of task 5.1), plus the root layout (it passes the environment to `siteBase` for `metadataBase`), the Share_Card route (experience task 8.1: it passes the environment to `bindShareDeps`) and the one file that
    // tells the Shell whether Fixture_Mode is on at request time (experience task 3.3, Req 24.7). Nothing else, in
    // particular no other file of `lib/`: the reader's `bind.ts` takes the environment as an argument.
    const apiDir = (...p: string[]): string => path.join("app", "api", ...p);
    expect(readers.map((f) => path.relative(srcDir, f)).sort()).toEqual(
      [
        apiDir("resolve", "route.ts"),
        apiDir("reader", "lookup", "route.ts"),
        apiDir("reader", "scan", "route.ts"),
        apiDir("reader", "read", "route.ts"),
        apiDir("reader", "line", "[ed]", "[file]", "[line]", "route.ts"),
        apiDir("reader", "header", "[ed]", "[file]", "route.ts"),
        apiDir("reader", "strip", "[ed]", "[file]", "route.ts"),
        apiDir("reader", "page", "[ed]", "[file]", "route.ts"),
        apiDir("removal", "route.ts"), // Removal route (experience task 9.x): passes the environment to `bindRemoval`
        apiDir("here", "route.ts"), // Here_Route (nyc-map task 27): passes the environment (Fixture_Mode, the Photo_Token key) to `handleHereRequest`; lib/here/hereRoute.ts takes it as `deps.env`
        apiDir("photo", "route.ts"), // Photo_Route (nyc-map task 23.1): passes the environment (Fixture_Mode, the Upstash store) to `handlePhotoRequest`; lib/photos/photoRoute.ts takes it as `deps.env`
        apiDir("block", "route.ts"), // Block_Route (nyc-map task 30.3): passes the environment (Fixture_Mode, the Photo_Token key, the Upstash store) to `handleBlockRequest` as `deps.env`
        apiDir("photo", "thumb", "route.ts"), // Thumb_Route (nyc-map task 30.1): passes the environment to `handleThumbRequest` as `deps.env`
        apiDir("tiles", "[layer]", "[z]", "[x]", "[y]", "route.ts"), // Tile_Proxy (nyc-map task 3.11, design section 2): passes the environment (NYC_API_KEY, Fixture_Mode) to `handleTileRequest`; lib/tiles/proxy.ts takes it as `deps.env`
        path.join("lib", "fixtures", "serverMode.ts"),
        path.join("app", "record", "[city]", "[slug]", "opengraph-image.tsx"),
        path.join("app", "erased", "[hood]", "page.tsx"), // Exhibition_Page (task 7.6): passes the environment to `loadStreetIndex`, which binds the Reader_Cache read-only
        path.join("app", "record", "[city]", "[slug]", "page.tsx"), // Record_Page (experience task 11.10): passes the environment to `bindCachedRecordDeps`, which binds the Reader_Cache with no model client and no fetch
        path.join("app", "layout.tsx"), // metadataBase: passes the environment to `siteBase` (experience task 8.x review)
        // The Manhattan Map_Record (nyc-map task 11.1): the same two bindings as the Record_Page's page and Share_Card.
        path.join("app", "(map)", "record", "manhattan", "[slug]", "page.tsx"),
        path.join("app", "(map)", "record", "manhattan", "[slug]", "opengraph-image.tsx"),
        // The Map_Exhibition (nyc-map task 15.1): the Exhibition_Page's `loadStreetIndex` binding, moved into the (map) group.
        path.join("app", "(map)", "erased", "san-juan-hill", "page.tsx"),
      ].sort(),
    );
  });
});

describe("HTTP mapping", () => {
  it("200 for a resolved address (mocked geocoder), with the fixed headers", async () => {
    const route = await freshRoute();
    const r = await call(route, MAN);
    expect(r.http).toBe(200);
    expect(["confident", "candidates"]).toContain(r.json.status);
    expect(r.json.candidates.length).toBeGreaterThan(0);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(net.census()).toHaveLength(1);
    expect(net.census()[0].url).toContain("onelineaddress");
  });

  it("200 not_covered for Chicago with no geocoder call (10.9)", async () => {
    const route = await freshRoute();
    const r = await call(route, { address: "1 Main St", city: "Chicago" });
    expect(r.http).toBe(200);
    expect(r.json.status).toBe("not_covered");
    expect(r.json.candidates).toEqual([]);
    expect(net.calls).toHaveLength(0);
  });

  it("200 not_placed when the geocoder knows no such street", async () => {
    net.setCensus(() => okBody({ result: { addressMatches: [] } }));
    const route = await freshRoute();
    const r = await call(route, { address: "1 Zzqx Qqz Rd", city: "Boston" });
    expect(r.http).toBe(200);
    expect(r.json.status).toBe("not_placed");
    expect(r.json.candidates).toEqual([]);
  });

  it("200 multi_place when two matches fall in different districts", async () => {
    const { loadDataset } = await import("../../src/lib/resolver/dataset");
    const ds = await loadDataset({ dataRoot: path.join(FULL_CWD, "data") });
    const idx = ds.cities.boston.indexed;
    const vertex = (i: number): [number, number] => idx[i].geometry!.coordinates[0][0] as [number, number];
    const a = vertex(0);
    const b = vertex(idx.length - 1);
    const match = (v: [number, number], zip: string, street: string) => {
      const m = sample().result.addressMatches[0];
      m.coordinates = { x: v[0], y: v[1] };
      m.addressComponents = { ...m.addressComponents, preDirection: "", streetName: "GREEN", zip, city: "BOSTON", state: "MA" };
      m.matchedAddress = `1 ${street}, BOSTON, MA, ${zip}`;
      return m;
    };
    net.setCensus(() => {
      const body = sample();
      body.result.addressMatches = [match(a, "02114", "GREEN ST"), match(b, "02130", "GREEN ST")];
      return okBody(body);
    });
    const route = await freshRoute();
    const r = await call(route, { address: "1 Green St", city: "Boston" });
    expect(r.http).toBe(200);
    expect(r.json.status).toBe("multi_place");
    expect(r.json.matches).toHaveLength(2);
  });

  it("vanished address: the Block_Rule file is loaded at runtime (man10, 118 W 103rd St)", async () => {
    // The mocked geocoder only knows the East side (the 74 E 7th St sample): the requested W direction
    // rejects it (11.2), so the block rule answers.
    const route = await freshRoute();
    const r = await call(route, { address: "118 W 103rd St", city: "New York" });
    expect(r.http).toBe(200);
    expect(["confident", "candidates"]).toContain(r.json.status);
    expect(r.json.address_exists_today).toBe(false);
    expect(r.json.candidates.map((c: any) => c.ed)).toContain("31-1102");
    expect(r.json.map_position?.kind).toBe("segment");
  });

  it("400 invalid_request for a bad field, with invalid_fields and no geocoder call", async () => {
    const route = await freshRoute();
    const r = await call(route, { address: "x", city: "New York" });
    expect(r.http).toBe(400);
    expect(r.json.status).toBe("invalid_request");
    expect(r.json.invalid_fields).toEqual(["address"]);
    expect(r.json.candidates).toEqual([]);
    expect(net.calls).toHaveLength(0);
  });

  it.each([
    ["malformed JSON", "{not json", undefined],
    ["an empty body", "", undefined],
    ["a JSON array", "[1,2]", undefined],
    ["a JSON null", "null", undefined],
    ["a text/plain content type", JSON.stringify(MAN), { contentType: "text/plain" }],
    ["a missing content type", JSON.stringify(MAN), { contentType: null }],
    ["invalid UTF-8", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), undefined],
  ] as const)("400 invalid_request for %s", async (_name, body, init) => {
    const route = await freshRoute();
    const r = await call(route, body, init);
    expect(r.http).toBe(400);
    expect(r.json.status).toBe("invalid_request");
    expect(r.json.candidates).toEqual([]);
    expect(net.calls).toHaveLength(0);
  });

  it("accepts application/json with a charset parameter", async () => {
    const route = await freshRoute();
    const r = await call(route, MAN, { contentType: "Application/JSON; charset=utf-8" });
    expect(r.http).toBe(200);
  });

  describe("4 KB body limit", () => {
    const padded = (bytes: number): string => {
      const base = JSON.stringify({ ...MAN, pad: "" });
      return JSON.stringify({ ...MAN, pad: "x".repeat(bytes - base.length) });
    };

    it("accepts a body of exactly 4,096 bytes", async () => {
      const text = padded(4096);
      expect(new TextEncoder().encode(text).length).toBe(4096);
      const route = await freshRoute();
      const r = await call(route, text);
      expect(r.http).toBe(200);
    });

    it("rejects a body of 4,097 bytes with 400 and no geocoder call", async () => {
      const text = padded(4097);
      expect(new TextEncoder().encode(text).length).toBe(4097);
      const route = await freshRoute();
      const r = await call(route, text);
      expect(r.http).toBe(400);
      expect(r.json.status).toBe("invalid_request");
      expect(net.calls).toHaveLength(0);
    });

    it("counts bytes, not characters", async () => {
      const text = JSON.stringify({ ...MAN, pad: "é".repeat(2100) }); // 4,200 bytes, about 2,150 characters
      const route = await freshRoute();
      expect((await call(route, text)).http).toBe(400);
    });

    it("stops reading a streamed body once it passes the limit", async () => {
      let pulled = 0;
      const chunk = new TextEncoder().encode("x".repeat(1000));
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          if (pulled > 1000) c.close();
          else c.enqueue(chunk);
        },
      });
      const route = await freshRoute();
      const res = await route.POST(
        new Request("http://localhost/api/resolve", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: stream,
          duplex: "half",
        } as RequestInit),
      );
      expect(res.status).toBe(400);
      expect(pulled).toBeLessThan(50);
    });
  });

  it("503 geocoder_unavailable when both geocoder attempts fail, and the failure is not cached", async () => {
    net.setCensus(() => {
      throw new TypeError("fetch failed");
    });
    const route = await freshRoute();
    const r = await call(route, MAN);
    expect(r.http).toBe(503);
    expect(r.json.status).toBe("geocoder_unavailable");
    expect(r.json.candidates).toEqual([]);
    expect(net.census()).toHaveLength(2); // 11.1: at most 2 attempts

    net.setCensus(() => okBody(sample()));
    const again = await call(route, MAN);
    expect(again.http).toBe(200);
    expect(net.census()).toHaveLength(3); // nothing was cached from the failure
  });

  it("503 for a non-2xx geocoder reply", async () => {
    net.setCensus(() => new Response("busy", { status: 502 }));
    const route = await freshRoute();
    expect((await call(route, MAN)).http).toBe(503);
  });

  it.each(["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const)("405 for %s with an Allow header and no resolver work", async (method) => {
    const route = await freshRoute();
    const res = await route[method]();
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    if (method !== "HEAD") expect(await res.json()).toEqual({ error: { code: "method_not_allowed" } });
    expect(net.calls).toHaveLength(0);
  });
});

describe("server failures give 500 with no Candidates (19.10, 10.14)", () => {
  function expect500(r: { http: number; json: any; text: string }, code: string): void {
    expect(r.http).toBe(500);
    expect(Object.keys(r.json)).toEqual(["error"]);
    expect(r.json.error.code).toBe(code);
    expect(typeof r.json.error.message).toBe("string");
    expect(r.json).not.toHaveProperty("candidates");
    expect(r.json).not.toHaveProperty("status");
    expect(r.text).not.toContain("not_placed");
    expect(r.text).not.toContain("not_covered");
    expect(net.calls).toHaveLength(0); // no geocoder call before the data is known good
  }

  it("coverage table missing: 500 coverage_unavailable", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(makeCwd("no_coverage"));
    const route = await freshRoute();
    expect500(await call(route, MAN), "coverage_unavailable");
    expect500(await call(route, { address: "1 Main St", city: "Chicago" }), "coverage_unavailable"); // never `not_covered`
  });

  it("dataset missing: 500 dataset_unavailable, and the load is retried on the next request", async () => {
    const cwd = makeCwd("no_dataset");
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const route = await freshRoute();
    expect500(await call(route, MAN), "dataset_unavailable");
    expect500(await call(route, MAN), "dataset_unavailable");

    // the files appear: the same instance recovers (19.10)
    copyData({ repoRoot, destDir: path.join(cwd, "data") });
    const r = await call(route, MAN);
    expect(r.http).toBe(200);
    expect(r.json.candidates.length).toBeGreaterThan(0);
  });

  it("a response over the size limit: 500 response_too_large", async () => {
    vi.resetModules();
    const { ResponseTooLargeError } = await import("../../src/lib/resolver/shape");
    vi.doMock("../../src/lib/resolver/resolve", async (orig) => ({
      ...(await orig<typeof import("../../src/lib/resolver/resolve")>()),
      resolve: async () => {
        throw new ResponseTooLargeError(60_000);
      },
    }));
    const route = await import("../../src/app/api/resolve/route");
    expect500(await call(route, MAN), "response_too_large");
  });

  it("any other exception: 500 internal_error with a fixed message", async () => {
    vi.resetModules();
    vi.doMock("../../src/lib/resolver/resolve", async (orig) => ({
      ...(await orig<typeof import("../../src/lib/resolver/resolve")>()),
      resolve: async () => {
        throw new Error(`boom at /srv/data/secret-path ${SECRET_TOKEN}`);
      },
    }));
    const route = await import("../../src/app/api/resolve/route");
    const r = await call(route, MAN);
    expect500(r, "internal_error");
    expect(r.text).not.toContain("boom");
    expect(r.text).not.toContain("/srv/");
    expectNoSecrets(r.text, ...logs);
    expect(logs.join("\n")).not.toContain("boom");
  });
});

describe("geocode cache binding (11.7, 19.9)", () => {
  const upstashEnv = () => {
    process.env.UPSTASH_REDIS_REST_URL = `https://${SECRET_HOST}`;
    process.env.UPSTASH_REDIS_REST_TOKEN = SECRET_TOKEN;
  };

  it("without credentials: in-memory cache; a repeat lookup makes no second geocoder call", async () => {
    const route = await freshRoute();
    const a = await call(route, MAN);
    const b = await call(route, MAN);
    expect(net.census()).toHaveLength(1);
    expect(net.redis()).toHaveLength(0);
    expect(b.text).toBe(a.text); // determinism (13.8)
  });

  it("with the UPSTASH pair: reads and writes the store under the geo:v1: prefix, shared across instances", async () => {
    upstashEnv();
    const first = await freshRoute();
    const a = await call(first, MAN);
    expect(a.http).toBe(200);
    expect(net.census()).toHaveLength(1);
    const cmds = net.redis().map((c) => JSON.parse(c.body!) as string[]);
    expect(cmds.map((c) => c[0])).toEqual(["GET", "SET"]);
    expect(cmds[0][1]).toBe("geo:v1:74 E 7TH ST|NEW YORK|NY|");
    expect(net.redis().every((c) => c.authorization === `Bearer ${SECRET_TOKEN}`)).toBe(true);
    expect(net.store.has("geo:v1:74 E 7TH ST|NEW YORK|NY|")).toBe(true);

    // a new instance (cold, empty memory): the hit comes from the store, not the geocoder
    const second = await freshRoute();
    const b = await call(second, MAN);
    expect(net.census()).toHaveLength(1);
    expect(b.text).toBe(a.text);
  });

  it("falls back to the KV pair when the UPSTASH pair is not complete", async () => {
    process.env.UPSTASH_REDIS_REST_URL = `https://${SECRET_HOST}`; // no token
    process.env.KV_REST_API_URL = `https://${KV_HOST}`;
    process.env.KV_REST_API_TOKEN = KV_SECRET_TOKEN;
    const route = await freshRoute();
    await call(route, MAN);
    expect(net.redis().length).toBeGreaterThan(0);
    expect(net.redis().every((c) => c.host === KV_HOST && c.authorization === `Bearer ${KV_SECRET_TOKEN}`)).toBe(true);
  });

  it("uses memory when only half a pair is set", async () => {
    process.env.UPSTASH_REDIS_REST_URL = `https://${SECRET_HOST}`;
    process.env.KV_REST_API_TOKEN = KV_SECRET_TOKEN;
    const route = await freshRoute();
    const a = await call(route, MAN);
    expect(a.http).toBe(200);
    expect(net.redis()).toHaveLength(0);
    await call(route, MAN);
    expect(net.census()).toHaveLength(1);
  });

  it("a malformed store URL falls back to memory without echoing the value", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "not a url with SECRET-ish text";
    process.env.UPSTASH_REDIS_REST_TOKEN = SECRET_TOKEN;
    const route = await freshRoute();
    const a = await call(route, MAN);
    expect(a.http).toBe(200);
    expect(net.redis()).toHaveLength(0);
    expect(logs.join("\n")).not.toContain("SECRET-ish");
    expectNoSecrets(a.text, ...logs);
  });

  it("a failing store never breaks a lookup and leaks nothing", async () => {
    upstashEnv();
    net.failRedis(true);
    const route = await freshRoute();
    const a = await call(route, MAN);
    expect(a.http).toBe(200);
    expect(a.json.candidates.length).toBeGreaterThan(0);
    expect(net.redis().length).toBeGreaterThan(0);
    expectNoSecrets(a.text, ...logs);
  });
});

describe("no env value, secret or request value appears in any body or log (19.9)", () => {
  it("across every kind of response", async () => {
    process.env.UPSTASH_REDIS_REST_URL = `https://${SECRET_HOST}`;
    process.env.UPSTASH_REDIS_REST_TOKEN = SECRET_TOKEN;
    process.env.KV_REST_API_URL = `https://${KV_HOST}`;
    process.env.KV_REST_API_TOKEN = KV_SECRET_TOKEN;
    const bodies: string[] = [];

    const route = await freshRoute();
    bodies.push((await call(route, MAN)).text); // 200
    bodies.push((await call(route, { address: "1 Main St", city: "Chicago" })).text); // 200 not_covered
    bodies.push((await call(route, { address: "x", city: "New York" })).text); // 400
    bodies.push((await call(route, "{bad")).text); // 400
    net.setCensus(() => {
      throw new Error(`down ${SECRET_HOST} ${SECRET_TOKEN}`);
    });
    bodies.push((await call(route, { address: "9 Elm St", city: "Boston" })).text); // 503
    bodies.push(await route.GET().text()); // 405

    vi.spyOn(process, "cwd").mockReturnValue(makeCwd("no_coverage"));
    const broken = await freshRoute();
    bodies.push((await call(broken, MAN)).text); // 500

    expect(bodies).toHaveLength(7);
    expectNoSecrets(...bodies, ...logs);
    for (const b of bodies) {
      expect(b).not.toMatch(/https?:\/\//);
      expect(b).not.toContain("UPSTASH");
      expect(b).not.toContain("KV_REST");
    }
  });

  it("logs one line per request with only the http code, status, timing and an error code", async () => {
    const route = await freshRoute();
    await call(route, MAN);
    await call(route, { address: "x", city: "New York" });
    await call(route, { address: "1 Main St", city: "Chicago" });
    const lines = logs.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(Object.keys(l).sort()).toEqual(["code", "event", "http", "ms", "status"]);
    expect(lines.map((l) => [l.http, l.status, l.code])).toEqual([
      [200, expect.stringMatching(/^(confident|candidates)$/), null],
      [400, "invalid_request", null],
      [200, "not_covered", null],
    ]);
    const all = logs.join("\n");
    for (const v of ["7th", "7TH", "New York", "10003", "Chicago", "Main"]) expect(all).not.toContain(v);
  });
});
