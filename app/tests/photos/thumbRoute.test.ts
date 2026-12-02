// The Thumb_Route (nyc-map task 30.6, Req 67.3). No network: the Archives are mocked.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as routeModule from "@/app/api/photo/thumb/route";
import { ARCHIVE_ORIGIN } from "@/lib/photos/archive";
import { Gate, MAX_IN_FLIGHT, MAX_WAITING } from "@/lib/photos/photoRoute";
import { MemoryPhotoStore } from "@/lib/photos/store";
import { photoTokenSecret, thumbToken } from "@/lib/photos/token";
import { handleThumbRequest, parseThumbQuery, THUMB_FOUND_HEADERS, type ThumbRouteDeps } from "@/lib/photos/thumbRoute";
import { makeTmpDir } from "../ui/tmpDir";

const IO = "IO_aaaaaaaa-1111-1111-1111-111111111111";
const SECRET = "test-thumb-key";

// A tiny PNG: 1×1 transparent pixel
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

type Answer = { status: number; body: BodyInit | null; contentType?: string; delayMs?: number };
function archive(routes: Record<string, Answer>) {
  const calls: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const a = routes[url];
    if (!a) return new Response("missing", { status: 404 });
    if (a.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, a.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    }
    const headers: Record<string, string> = {};
    if (a.contentType) headers["content-type"] = a.contentType;
    return new Response(a.body, { status: a.status, headers });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

function deps(over: Partial<ThumbRouteDeps> & Pick<ThumbRouteDeps, "fetch">): ThumbRouteDeps & { lines: string[] } {
  const lines: string[] = [];
  return {
    env: { PHOTO_TOKEN_SECRET: SECRET },
    store: new MemoryPhotoStore(),
    gate: new Gate(),
    clock: () => Date.UTC(2026, 11, 1, 12),
    now: () => performance.now(),
    log: (l) => lines.push(l),
    lines,
    ...over,
  };
}

const req = (q: string, method = "GET") => new Request(`http://localhost/api/photo/thumb${q}`, { method });

describe("the Thumb_Route", () => {
  it("exports GET only, on the Node.js runtime", () => {
    expect(routeModule.runtime).toBe("nodejs");
    expect(typeof routeModule.GET).toBe("function");
    expect(Object.keys(routeModule).filter((k) => /^[A-Z]+$/.test(k))).toEqual(["GET"]);
  });

  it("downloads and serves the thumbnail with a year of CDN cache", async () => {
    const thumbUrl = `${ARCHIVE_ORIGIN}/download/thumbnail/${IO}?fallback-thumbnail=1`;
    const a = archive({ [thumbUrl]: { status: 200, body: PNG, contentType: "image/png" } });
    const d = deps({ fetch: a.fetch });
    const t = thumbToken(IO, SECRET);
    const res = await handleThumbRequest(req(`?io=${IO}&t=${t}`), d);
    
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-length")).toBe(String(PNG.byteLength));
    for (const [k, v] of Object.entries(THUMB_FOUND_HEADERS)) {
      expect(res.headers.get(k)).toBe(v);
    }
    
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes).toEqual(PNG);
    expect(a.calls).toEqual([thumbUrl]);
    expect(d.lines.join("\n")).toContain('"code":"thumb_ok"');
  });

  it("accepts both PNG and JPEG content types", async () => {
    const thumbUrl = `${ARCHIVE_ORIGIN}/download/thumbnail/${IO}?fallback-thumbnail=1`;
    
    for (const ct of ["image/png", "image/jpeg"]) {
      const a = archive({ [thumbUrl]: { status: 200, body: ct === "image/png" ? PNG : JPEG, contentType: ct } });
      const t = thumbToken(IO, SECRET);
      const res = await handleThumbRequest(req(`?io=${IO}&t=${t}`), deps({ fetch: a.fetch }));
      expect(res.status, ct).toBe(200);
      expect(res.headers.get("content-type"), ct).toBe(ct);
    }
  });

  it("answers 404 for bad token, missing token or bad io", async () => {
    const a = archive({});
    const d = deps({ fetch: a.fetch });
    const goodToken = thumbToken(IO, SECRET);
    const badToken = thumbToken(IO, "wrong-key");
    
    for (const q of [
      `?io=${IO}`,
      `?io=${IO}&t=${badToken}`,
      `?io=${IO}&t=xyz`,
      `?io=not-an-io&t=${goodToken}`,
      `?io=&t=${goodToken}`,
      "",
    ]) {
      const res = await handleThumbRequest(req(q), d);
      expect(res.status, q).toBe(404);
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=86400");
    }
    expect(a.calls).toEqual([]);
  });

  it("answers 404 when there's no secret", async () => {
    const a = archive({});
    const t = thumbToken(IO, SECRET);
    const noSecret = deps({ fetch: a.fetch, env: {} });
    const res = await handleThumbRequest(req(`?io=${IO}&t=${t}`), noSecret);
    expect(res.status).toBe(404);
  });

  it("answers 502 when the Archives fail, return non-image or exceed the size cap", async () => {
    const thumbUrl = `${ARCHIVE_ORIGIN}/download/thumbnail/${IO}?fallback-thumbnail=1`;
    const cases: Answer[] = [
      { status: 500, body: "error" },
      { status: 200, body: "not an image", contentType: "text/html" },
      { status: 200, body: new Uint8Array(300 * 1024), contentType: "image/png" }, // Over 256 KB cap
    ];
    
    for (const answer of cases) {
      const a = archive({ [thumbUrl]: answer });
      const t = thumbToken(IO, SECRET);
      const res = await handleThumbRequest(req(`?io=${IO}&t=${t}`), deps({ fetch: a.fetch }));
      expect(res.status).toBe(502);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toBe('{"error":"unavailable"}');
    }
  });

  it("answers 502 on timeout", async () => {
    const thumbUrl = `${ARCHIVE_ORIGIN}/download/thumbnail/${IO}?fallback-thumbnail=1`;
    const a = archive({ [thumbUrl]: { status: 200, body: PNG, contentType: "image/png", delayMs: 200 } });
    const t = thumbToken(IO, SECRET);
    const res = await handleThumbRequest(req(`?io=${IO}&t=${t}`), deps({ fetch: a.fetch, timeoutMs: 50 }));
    expect(res.status).toBe(502);
  });

  it("counts under its own daily cap key, not the Photo_Route's", async () => {
    const thumbUrl = `${ARCHIVE_ORIGIN}/download/thumbnail/${IO}?fallback-thumbnail=1`;
    const a = archive({ [thumbUrl]: { status: 200, body: PNG, contentType: "image/png" } });
    const store = new MemoryPhotoStore();
    const d = deps({ fetch: a.fetch, store, dailyCap: 1 });
    const t = thumbToken(IO, SECRET);
    
    // First request succeeds
    const r1 = await handleThumbRequest(req(`?io=${IO}&t=${t}`), d);
    expect(r1.status).toBe(200);
    
    // Second request is capped under thumb:2026-12-01
    const r2 = await handleThumbRequest(req(`?io=${IO}&t=${t}`), d);
    expect(r2.status).toBe(503);
    expect(await r2.json()).toEqual({ error: "capped" });
    expect(r2.headers.get("retry-after")).toBe("60");
    
    // The Photo_Route's day counter (ph:v2:day:2026-12-01) should not have been touched
    const photoCount = await store.countFetch("2026-12-01");
    expect(photoCount).toBe(1); // Only the countFetch call itself
  });

  it("answers 503 when the gate is busy", async () => {
    const a = archive({});
    const t = thumbToken(IO, SECRET);
    const busy = await handleThumbRequest(req(`?io=${IO}&t=${t}`), deps({ fetch: a.fetch, gate: new Gate(0, 0) }));
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({ error: "busy" });
  });

  it("serves the fixture in Fixture_Mode", async () => {
    const fixtureRoot = makeTmpDir("thumb-fixture");
    mkdirSync(path.join(fixtureRoot, "tests", "fixtures", "thumbs"), { recursive: true });
    writeFileSync(path.join(fixtureRoot, "tests", "fixtures", "thumbs", `${IO}.png`), PNG);
    const a = archive({});
    const on = deps({ fetch: a.fetch, env: { READER_FIXTURES: "1", PHOTO_TOKEN_SECRET: SECRET }, fixtureRoot });
    // The run's own key signs it (here PHOTO_TOKEN_SECRET; in an E2E run its REMOVAL_HASH_SECRET).
    const t = thumbToken(IO, SECRET);
    
    const res = await handleThumbRequest(req(`?io=${IO}&t=${t}`), on);
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes).toEqual(PNG);
    expect(a.calls).toEqual([]);
  });

  it("refuses in production Fixture_Mode", async () => {
    const a = archive({});
    const t = thumbToken(IO, photoTokenSecret({ READER_FIXTURES: "1" })!);
    const refused = await handleThumbRequest(
      req(`?io=${IO}&t=${t}`),
      deps({ fetch: a.fetch, env: { READER_FIXTURES: "1", VERCEL_ENV: "production", PHOTO_TOKEN_SECRET: SECRET } }),
    );
    expect(refused.status).toBe(503);
  });

  it("parses io and t correctly", () => {
    const p = (q: string) => parseThumbQuery(new URLSearchParams(q));
    expect(p(`io=${IO}&t=abcdef0123456789`)).toEqual({ io: IO, token: "abcdef0123456789" });
    for (const bad of ["", "io=not-an-io&t=abc", "io=&t=1234567890123456", "t=abcd&io=" + IO]) {
      expect(p(bad), bad).toBeNull();
    }
  });
});
