// The Photo_Route (nyc-map task 23.1, 23.3; Req 62.1, 62.2, 62.7 to 62.10). No network: the Archives are a mock injected
// into `handlePhotoRequest` (`deps.fetch`); the noNycApi guard of tests/setup also blocks the portal's host.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as routeModule from "@/app/api/photo/route";
import { archiveDownloadUrl, archiveSearchUrl } from "@/lib/photos/archive";
import { ARCHIVE_USER_AGENT, Gate, handlePhotoRequest, parsePhotoQuery, PHOTO_FOUND_HEADERS, type PhotoRouteDeps } from "@/lib/photos/photoRoute";
import { photoToken, photoTokenSecret } from "@/lib/photos/token";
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

// nyc-map task 27: lots of the other four boroughs, from a tap. Only with the Photo_Token the Here_Route signed, so no
// one can walk Brooklyn's BBLs and spend the day's archive lookups; the meta answer gives the Archives' 1940 title.
describe("the Photo_Route outside Manhattan", () => {
  const BK = "3012020041";
  const SECRET = "test-photo-key";
  const env = { PHOTO_TOKEN_SECRET: SECRET };
  const BK_PAGE = PAGE.replace("<p>nynyma_rec0040_1_00448_0021</p>", "<p>nynyma_rec0040_3_01202_0041</p>").replace(/>74 East 7 Street</, ">58 BROOKLYN AVENUE<");
  const bk = () => archive({ [archiveSearchUrl(BK)]: { status: 200, body: BK_PAGE }, [archiveDownloadUrl(IO)]: { status: 200, body: NEGATIVE as Uint8Array<ArrayBuffer> } });

  it("answers 404 with no request for a lot outside Manhattan without its token, or with a wrong one", async () => {
    const a = bk();
    const d = deps({ fetch: a.fetch, env });
    for (const q of [`?bbl=${BK}`, `?bbl=${BK}&v=2`, `?bbl=${BK}&v=2&t=0000000000000000`, `?bbl=${BK}&v=2&t=${photoToken(BK, "other-key")}`]) {
      expect((await handlePhotoRequest(req(q), d)).status, q).toBe(404);
    }
    // No key in the environment: no token can be right.
    expect((await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${photoToken(BK, SECRET)}`), deps({ fetch: a.fetch }))).status).toBe(404);
    expect(a.calls).toEqual([]);
  });

  it("gives the 1940 title from one search, then the photo without a second search", async () => {
    const a = bk();
    const d = deps({ fetch: a.fetch, env });
    const t = photoToken(BK, SECRET);
    const meta = await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${t}&meta=1`), d);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toEqual({ title: "58 BROOKLYN AVENUE" });
    expect(meta.headers.get("cache-control")).toBe("public, max-age=2592000, s-maxage=2592000");
    expect(a.calls.map((c) => c.url)).toEqual([archiveSearchUrl(BK)]);
    const photo = await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${t}`), d);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(a.calls.map((c) => c.url)).toEqual([archiveSearchUrl(BK), archiveDownloadUrl(IO)]);
    // Known now: the meta answer comes from the Photo_Store.
    expect(await (await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${t}&meta=1`), d)).json()).toEqual({ title: "58 BROOKLYN AVENUE" });
    expect(a.calls).toHaveLength(2);
  });

  it("answers 404 to the meta request of a lot with no photo", async () => {
    const a = archive({ [archiveSearchUrl(BK)]: { status: 200, body: EMPTY } });
    const res = await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${photoToken(BK, SECRET)}&meta=1`), deps({ fetch: a.fetch, env }));
    expect(res.status).toBe(404);
  });

  it("reads `bbl`, `v`, `t` and `meta=1` in that order only", () => {
    const p = (q: string) => parsePhotoQuery(new URLSearchParams(q));
    expect(p(`bbl=${BK}&v=2&t=abcdef0123456789&meta=1`)).toEqual({ bbl: BK, token: "abcdef0123456789", meta: true });
    expect(p(`bbl=${BBL}`)).toEqual({ bbl: BBL, token: null, meta: false });
    for (const bad of [`t=abcdef0123456789&bbl=${BK}`, `bbl=${BK}&t=abcdef0123456789&v=2`, `bbl=${BK}&meta=0`, `bbl=${BK}&t=ABCDEF0123456789`, `bbl=${BK}&t=abc`, `bbl=6012020041`, `bbl=${BK}&meta=1&meta=1`]) {
      expect(p(bad), bad).toBeNull();
    }
  });

  it("keeps the token rule in Fixture_Mode, which serves the recorded photo and its title", async () => {
    const root = makeTmpDir("photo-fixture-bk");
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    writeFileSync(path.join(root, `${BK}.jpg`), bytes);
    writeFileSync(path.join(root, "manifest.json"), JSON.stringify({ photos: { [BK]: { bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex"), title: "58 Brooklyn Avenue" } } }));
    const on = deps({ fetch: archive({}).fetch, env: { READER_FIXTURES: "1" }, fixtureRoot: root });
    const t = photoToken(BK, photoTokenSecret({ READER_FIXTURES: "1" })!);
    expect((await handlePhotoRequest(req(`?bbl=${BK}&v=2`), on)).status).toBe(404);
    expect((await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${t}`), on)).status).toBe(200);
    expect(await (await handlePhotoRequest(req(`?bbl=${BK}&v=2&t=${t}&meta=1`), on)).json()).toEqual({ title: "58 Brooklyn Avenue" });
  });

  it("admits a BBL not in any index with its Photo_Token (task 30.2)", async () => {
    const notIndexed = "1011349999";
    const page = PAGE.replaceAll("nynyma_rec0040_1_00448_0021", "nynyma_rec0040_1_01134_9999");
    const a = archive({ [archiveSearchUrl(notIndexed)]: { status: 200, body: page }, [archiveDownloadUrl(IO)]: { status: 200, body: NEGATIVE as Uint8Array<ArrayBuffer> } });
    const env = { PHOTO_TOKEN_SECRET: SECRET };
    const d = deps({ fetch: a.fetch, env, lotBbls: async () => new Set([BBL]) }); // notIndexed is NOT in lotBbls
    // Without token: 404
    expect((await handlePhotoRequest(req(`?bbl=${notIndexed}`), d)).status).toBe(404);
    // With valid token: 200
    const t = photoToken(notIndexed, SECRET);
    const res = await handlePhotoRequest(req(`?bbl=${notIndexed}&v=2&t=${t}`), d);
    expect(res.status).toBe(200);
    expect(a.calls.map((c) => c.url)).toEqual([archiveSearchUrl(notIndexed), archiveDownloadUrl(IO)]);
    // With wrong token: 404
    const wrongToken = photoToken(notIndexed, "wrong-key");
    expect((await handlePhotoRequest(req(`?bbl=${notIndexed}&v=2&t=${wrongToken}`), d)).status).toBe(404);
  });
});
