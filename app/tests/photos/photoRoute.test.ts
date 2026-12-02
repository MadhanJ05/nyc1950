// The Photo_Route (nyc-map task 23.1, 23.3; Req 62.1, 62.2, 62.7 to 62.10). No network: the Archives are a mock injected
// into `handlePhotoRequest` (`deps.fetch`); the noNycApi guard of tests/setup also blocks the portal's host.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as routeModule from "@/app/api/photo/route";
import { archiveDownloadUrl, archiveSearchUrl } from "@/lib/photos/archive";
import { ARCHIVE_USER_AGENT, Gate, handlePhotoRequest, PHOTO_FOUND_HEADERS, type PhotoRouteDeps } from "@/lib/photos/photoRoute";
import { MemoryPhotoStore, NONE } from "@/lib/photos/store";
import { makeTmpDir } from "../ui/tmpDir";

const PAGE = readFileSync(path.join(__dirname, "data", "search-74-e-7th.html"), "utf8");
const EMPTY = '<div id="search-results"><p>This search returned no results.</p></div>';
const IO = "IO_eba6192b-412f-4a5d-83bc-8d1351c9e435";
const BBL = "1004480021";
const LOTS: ReadonlySet<string> = new Set([BBL, "1004480040", "1004127501"]);
const req = (q: string, method = "GET") => new Request(`http://localhost/api/photo${q}`, { method });

let NEGATIVE: Uint8Array;
beforeAll(async () => {
  NEGATIVE = new Uint8Array(await sharp({ create: { width: 1200, height: 1800, channels: 3, background: { r: 150, g: 150, b: 150 } } }).toColourspace("b-w").jpeg().toBuffer());
});

type Answer = { status: number; body: BodyInit | null; delayMs?: number };
function archive(routes: Record<string, Answer>) {
  const calls: { url: string; ua: string | null }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ua: new Headers(init?.headers).get("user-agent") });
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
    return new Response(a.body, { status: a.status });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

function deps(over: Partial<PhotoRouteDeps> & Pick<PhotoRouteDeps, "fetch">): PhotoRouteDeps & { lines: string[] } {
  const lines: string[] = [];
  return {
    env: {},
    lotBbls: async () => LOTS,
    store: new MemoryPhotoStore(),
    gate: new Gate(),
    clock: () => Date.UTC(2026, 10, 30, 12),
    log: (l) => lines.push(l),
    lines,
    ...over,
  };
}

const found = () => archive({ [archiveSearchUrl(BBL)]: { status: 200, body: PAGE }, [archiveDownloadUrl(IO)]: { status: 200, body: NEGATIVE as Uint8Array<ArrayBuffer> } });

describe("the Photo_Route", () => {
  it("exports GET only, on the Node.js runtime", () => {
    expect(routeModule.runtime).toBe("nodejs");
    expect(typeof routeModule.GET).toBe("function");
    expect(Object.keys(routeModule).filter((k) => /^[A-Z]+$/.test(k))).toEqual(["GET"]);
  });

  it("finds the record, downloads it and answers a resized JPEG cached for a year", async () => {
    const a = found();
    const d = deps({ fetch: a.fetch });
    const res = await handlePhotoRequest(req(`?bbl=${BBL}`), d);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    for (const [k, v] of Object.entries(PHOTO_FOUND_HEADERS)) expect(res.headers.get(k)).toBe(v);
    const meta = await sharp(new Uint8Array(await res.arrayBuffer())).metadata();
    expect([meta.width, meta.channels]).toEqual([900, 1]);
    expect(a.calls.map((c) => c.url)).toEqual([archiveSearchUrl(BBL), archiveDownloadUrl(IO)]);
    expect(a.calls.every((c) => c.ua === ARCHIVE_USER_AGENT)).toBe(true);
    // The record is remembered: the next request downloads only.
    await handlePhotoRequest(req(`?bbl=${BBL}`), d);
    expect(a.calls.map((c) => c.url).slice(2)).toEqual([archiveDownloadUrl(IO)]);
    expect(d.lines.join("\n")).toContain('"code":"photo_found"');
    expect(d.lines.join("\n")).not.toMatch(/nycrecords|1004480021|IO_/);
  });

  it("answers 404, cached a day, for a lot with no photo, and remembers it", async () => {
    const a = archive({ [archiveSearchUrl("1004127501")]: { status: 200, body: EMPTY } });
    const store = new MemoryPhotoStore();
    const d = deps({ fetch: a.fetch, store });
    const res = await handlePhotoRequest(req("?bbl=1004127501"), d);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no_photo" });
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=86400");
    expect(await store.getRecord("1004127501")).toBe(NONE);
    await handlePhotoRequest(req("?bbl=1004127501"), d);
    expect(a.calls).toHaveLength(1);
  });

  it("serves the versioned photo URL the card asks for (`&v=2`, 1 Dec 2026) the same as the bare one", async () => {
    const a = found();
    const res = await handlePhotoRequest(req(`?bbl=${BBL}&v=2`), deps({ fetch: a.fetch }));
    expect(res.status).toBe(200);
    expect(a.calls.map((c) => c.url)).toEqual([archiveSearchUrl(BBL), archiveDownloadUrl(IO)]);
  });

  it("looks up no made-up number: a bad query or a BBL outside the Lot_Index is 404 with no request", async () => {
    const a = found();
    const d = deps({ fetch: a.fetch });
    for (const q of ["", "?bbl=2004480021", "?bbl=1004480021&x=1", "?bbl=1004480021&bbl=1004480021", "?bbl=1999999999", "?BBL=1004480021", "?bbl=1004480021&v=1", "?v=2&bbl=1004480021", "?bbl=1004480021&v=2&v=2"]) {
      const res = await handlePhotoRequest(req(q), d);
      expect(res.status, q).toBe(404);
    }
    expect(a.calls).toEqual([]);
    expect((await handlePhotoRequest(req(`?bbl=${BBL}`, "POST"), d)).status).toBe(405);
  });

  it("answers 503 when the Lot_Index can't be read", async () => {
    const a = found();
    const res = await handlePhotoRequest(req(`?bbl=${BBL}`), deps({ fetch: a.fetch, lotBbls: () => Promise.reject(new Error("x")) }));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(a.calls).toEqual([]);
  });

  it("answers 502, not cached, when the Archives fail, time out or send no JPEG", async () => {
    const cases: Record<string, Answer>[] = [
      { [archiveSearchUrl(BBL)]: { status: 500, body: "err" } },
      { [archiveSearchUrl(BBL)]: { status: 200, body: PAGE }, [archiveDownloadUrl(IO)]: { status: 200, body: "<html>login</html>" } },
      { [archiveSearchUrl(BBL)]: { status: 200, body: PAGE }, [archiveDownloadUrl(IO)]: { status: 503, body: "busy" } },
      { [archiveSearchUrl(BBL)]: { status: 200, body: PAGE, delayMs: 200 } },
    ];
    for (const routes of cases) {
      const a = archive(routes);
      const d = deps({ fetch: a.fetch, searchTimeoutMs: 50 });
      const res = await handlePhotoRequest(req(`?bbl=${BBL}`), d);
      expect(res.status).toBe(502);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toBe('{"error":"unavailable"}');
    }
  });

  it("stops at the daily cap and when the instance is busy", async () => {
    const a = found();
    const capped = deps({ fetch: a.fetch, dailyCap: 1 });
    expect((await handlePhotoRequest(req(`?bbl=${BBL}`), capped)).status).toBe(200);
    const res = await handlePhotoRequest(req("?bbl=1004480040"), capped);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "capped" });
    const busy = await handlePhotoRequest(req(`?bbl=${BBL}`), deps({ fetch: a.fetch, gate: new Gate(0, 0) }));
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({ error: "busy" });
  });

  it("shares one archive fetch between concurrent requests for a lot", async () => {
    const a = archive({ [archiveSearchUrl(BBL)]: { status: 200, body: PAGE, delayMs: 30 }, [archiveDownloadUrl(IO)]: { status: 200, body: NEGATIVE as Uint8Array<ArrayBuffer> } });
    const d = deps({ fetch: a.fetch });
    const [r1, r2] = await Promise.all([handlePhotoRequest(req(`?bbl=${BBL}`), d), handlePhotoRequest(req(`?bbl=${BBL}`), d)]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(a.calls.map((c) => c.url)).toEqual([archiveSearchUrl(BBL), archiveDownloadUrl(IO)]);
  });

  it("serves only the Fixture_Photo_Set in Fixture_Mode and refuses in production", async () => {
    const a = found();
    const on = deps({ fetch: a.fetch, env: { READER_FIXTURES: "1" } });
    const res = await handlePhotoRequest(req(`?bbl=${BBL}`), on);
    expect(res.status).toBe(200);
    const committed = readFileSync(path.join(process.cwd(), "tests", "fixtures", "photos", `${BBL}.jpg`));
    expect(Buffer.from(await res.arrayBuffer()).equals(committed)).toBe(true);
    expect((await handlePhotoRequest(req("?bbl=1004127501"), on)).status).toBe(404);
    expect((await handlePhotoRequest(req("?bbl=1004480099"), on)).status).toBe(404);
    expect(a.calls).toEqual([]);
    const refused = await handlePhotoRequest(req(`?bbl=${BBL}`), deps({ fetch: a.fetch, env: { READER_FIXTURES: "1", VERCEL_ENV: "production" } }));
    expect(refused.status).toBe(503);
    expect(a.calls).toEqual([]);
  });

  it("serves a fixture only when its size and SHA-256 match the manifest", async () => {
    const root = makeTmpDir("photos");
    mkdirSync(root, { recursive: true });
    const bytes = Buffer.from(NEGATIVE);
    writeFileSync(path.join(root, `${BBL}.jpg`), bytes);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const a = found();
    const on = deps({ fetch: a.fetch, env: { READER_FIXTURES: "1" }, fixtureRoot: root });
    writeFileSync(path.join(root, "manifest.json"), JSON.stringify({ photos: { [BBL]: { bytes: bytes.byteLength, sha256: sha } } }));
    expect((await handlePhotoRequest(req(`?bbl=${BBL}`), on)).status).toBe(200);
    writeFileSync(path.join(root, "manifest.json"), JSON.stringify({ photos: { [BBL]: { bytes: bytes.byteLength, sha256: "0".repeat(64) } } }));
    expect((await handlePhotoRequest(req(`?bbl=${BBL}`), on)).status).toBe(404);
    expect(on.lines.join("\n")).toContain("photo_fixture_missing");
  });
});
