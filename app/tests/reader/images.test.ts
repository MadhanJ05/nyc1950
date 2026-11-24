// Tests for app/src/lib/reader/images.ts (page-reader task 2.3).
// Local fixtures and an injected fetch only: no network, no model call.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  BOX_STRIP,
  BOX_TOP,
  ImageDecodeError,
  MAX_CONCURRENT_DECODES,
  S3_PREFIX,
  Semaphore,
  cropBox,
  decodeSemaphore,
  fetchPage,
  makeCrop,
  pageUrl,
  type FetchLike,
} from "../../src/lib/reader/images";

const PAGE = { folder: "1950census/43290879-New_York/43290879-New_York-078812", file: "43290879-New_York-078812-0002.jpg" };

async function smallJpeg(width = 400, height = 500, channels: 1 | 3 = 3): Promise<Uint8Array> {
  const base = sharp({ create: { width, height, channels: 3, background: { r: 200, g: 180, b: 150 } } });
  const buf = await (channels === 1 ? base.grayscale() : base).jpeg().toBuffer();
  return new Uint8Array(buf);
}

function respond(body: Uint8Array | string, status = 200): Response {
  return new Response(body as BodyInit, { status });
}

/** Scripted fetch: each call consumes the next step. Records every URL. */
function scripted(steps: (() => Response | Promise<Response>)[]) {
  const urls: string[] = [];
  const signals: AbortSignal[] = [];
  const fn: FetchLike = async (url, init) => {
    urls.push(url);
    signals.push(init.signal);
    const step = steps[Math.min(urls.length - 1, steps.length - 1)];
    return step();
  };
  return { fn, urls, signals };
}

describe("pageUrl", () => {
  it("uses the S3 prefix and keeps folder slashes as separators", () => {
    expect(pageUrl(PAGE.folder, PAGE.file)).toBe(`${S3_PREFIX}${PAGE.folder}/${PAGE.file}`);
  });
  it("percent-encodes every segment", () => {
    const url = pageUrl("a b/c#d", "x?y%.jpg");
    expect(url).toBe(`${S3_PREFIX}a%20b/c%23d/x%3Fy%25.jpg`);
  });
  it("never contains an IIIF host or path", () => {
    expect(S3_PREFIX).toBe("https://nara-1950-census.s3.us-east-2.amazonaws.com/");
    expect(pageUrl(PAGE.folder, PAGE.file)).not.toMatch(/iiif/i);
  });
});

describe("fetchPage", () => {
  it("returns the bytes and size of a good image on the first attempt", async () => {
    const jpg = await smallJpeg(400, 500);
    const f = scripted([() => respond(jpg)]);
    const r = await fetchPage(PAGE, { fetch: f.fn });
    expect(r).toMatchObject({ ok: true, width: 400, height: 500, attempts: 1 });
    expect(f.urls).toEqual([pageUrl(PAGE.folder, PAGE.file)]);
  });

  it("gives each attempt an AbortSignal", async () => {
    const jpg = await smallJpeg();
    const f = scripted([() => respond("", 500), () => respond(jpg)]);
    await fetchPage(PAGE, { fetch: f.fn });
    expect(f.signals).toHaveLength(2);
    for (const s of f.signals) expect(s).toBeInstanceOf(AbortSignal);
    expect(f.signals[0]).not.toBe(f.signals[1]);
  });

  it("does not retry a 4xx response", async () => {
    for (const status of [400, 403, 404, 429]) {
      const f = scripted([() => respond("nope", status)]);
      const r = await fetchPage(PAGE, { fetch: f.fn });
      expect(r).toMatchObject({ ok: false, status: "fetch_failed", reason: "http_4xx", attempts: 1, httpStatus: status });
      expect(f.urls).toHaveLength(1);
    }
  });

  it("retries once after a 5xx and succeeds", async () => {
    const jpg = await smallJpeg();
    const f = scripted([() => respond("", 503), () => respond(jpg)]);
    const r = await fetchPage(PAGE, { fetch: f.fn });
    expect(r).toMatchObject({ ok: true, attempts: 2 });
    expect(f.urls).toHaveLength(2);
  });

  it("stops after 2 attempts in total on repeated 5xx", async () => {
    const f = scripted([() => respond("", 500)]);
    const r = await fetchPage(PAGE, { fetch: f.fn });
    expect(r).toMatchObject({ ok: false, status: "fetch_failed", reason: "http_5xx", attempts: 2 });
    expect(f.urls).toHaveLength(2);
  });

  it("retries once after a connection error", async () => {
    const jpg = await smallJpeg();
    let n = 0;
    const fn: FetchLike = async () => {
      n += 1;
      if (n === 1) throw new TypeError("fetch failed");
      return respond(jpg);
    };
    expect(await fetchPage(PAGE, { fetch: fn })).toMatchObject({ ok: true, attempts: 2 });
    expect(n).toBe(2);
  });

  it("fails after 2 connection errors", async () => {
    let n = 0;
    const fn: FetchLike = async () => {
      n += 1;
      throw new TypeError("fetch failed");
    };
    expect(await fetchPage(PAGE, { fetch: fn })).toMatchObject({ ok: false, reason: "network", attempts: 2 });
    expect(n).toBe(2);
  });

  it("times out a hanging attempt and retries once", async () => {
    let n = 0;
    const fn: FetchLike = (_url, init) => {
      n += 1;
      return new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      });
    };
    const r = await fetchPage(PAGE, { fetch: fn, timeoutMs: 30 });
    expect(r).toMatchObject({ ok: false, status: "fetch_failed", reason: "timeout", attempts: 2 });
    expect(n).toBe(2);
  });

  it("makes at most 2 attempts even when asked for more", async () => {
    const f = scripted([() => respond("", 502)]);
    await fetchPage(PAGE, { fetch: f.fn, maxAttempts: 9 });
    expect(f.urls).toHaveLength(2);
  });

  it("marks an undecodable body fetch_failed with no retry", async () => {
    const f = scripted([() => respond("<html>this is not an image</html>")]);
    const r = await fetchPage(PAGE, { fetch: f.fn });
    expect(r).toMatchObject({ ok: false, status: "fetch_failed", reason: "decode", attempts: 1 });
    expect(f.urls).toHaveLength(1);
  });

  it("marks an empty body fetch_failed with no retry", async () => {
    const f = scripted([() => respond(new Uint8Array(0))]);
    const r = await fetchPage(PAGE, { fetch: f.fn });
    expect(r).toMatchObject({ ok: false, status: "fetch_failed", reason: "empty", attempts: 1 });
    expect(f.urls).toHaveLength(1);
  });

  it("requests only URLs with the S3 prefix, across all outcomes", async () => {
    const jpg = await smallJpeg();
    const all: string[] = [];
    for (const step of [() => respond(jpg), () => respond("", 404), () => respond("", 500), () => respond("junk")]) {
      const f = scripted([step]);
      await fetchPage({ folder: "x y/z", file: "a b.jpg" }, { fetch: f.fn });
      all.push(...f.urls);
    }
    expect(all.length).toBeGreaterThanOrEqual(5);
    for (const u of all) expect(u.startsWith("https://nara-1950-census.s3.us-east-2.amazonaws.com/")).toBe(true);
  });
});

describe("cropBox", () => {
  // Expected values computed with pipeline/lib.py crop() geometry (int() truncation, no round()).
  const cases: [number, number, "STRIP" | "TOP", number[], [number, number]][] = [
    [4300, 4900, "STRIP", [215, 833, 774, 3381], [559, 2548]],
    [4300, 4900, "TOP", [215, 833, 3999, 3381], [2359, 1589]],
    [1000, 1000, "STRIP", [50, 170, 180, 690], [130, 520]],
    [1000, 1000, "TOP", [50, 170, 930, 690], [880, 520]],
    [8000, 8000, "STRIP", [400, 1360, 1440, 5520], [644, 2576]],
    [8000, 8000, "TOP", [400, 1360, 7440, 5520], [2519, 1488]],
    // Real cached pages (sizes read from the JPEG headers; output sizes from lib.crop()).
    [3997, 4702, "STRIP", [199, 799, 719, 3244], [520, 2445]],
    [3997, 4702, "TOP", [199, 799, 3717, 3244], [2322, 1614]],
    [4184, 4967, "STRIP", [209, 844, 753, 3427], [542, 2576]],
  ];
  it.each(cases)("%i x %i %s matches lib.py", (W, H, which, box, size) => {
    const g = cropBox(W, H, which === "STRIP" ? BOX_STRIP : BOX_TOP);
    expect([g.left, g.top, g.right, g.bottom]).toEqual(box);
    expect([g.width, g.height]).toEqual(size);
  });

  it("uses the lib.py boxes", () => {
    expect([...BOX_STRIP]).toEqual([5, 17, 13, 52]);
    expect([...BOX_TOP]).toEqual([5, 17, 88, 52]);
  });

  it("truncates instead of rounding (a .5 fraction goes down)", () => {
    // 1010 * 5 / 100 = 50.5: Python int() gives 50, Math.round would give 51 (and Python round() would give 50 by half-even).
    expect(cropBox(1010, 1010, BOX_STRIP).left).toBe(50);
    // 1030 * 5 / 100 = 51.5: int() gives 51; Python round() would give 52, Math.round 52.
    expect(cropBox(1030, 1030, BOX_STRIP).left).toBe(51);
  });

  it("stays within 2576 px and 3,750,000 px for sizes from 1000 to 8000", () => {
    for (let W = 1000; W <= 8000; W += 700) {
      for (let H = 1000; H <= 8000; H += 650) {
        for (const box of [BOX_STRIP, BOX_TOP]) {
          const g = cropBox(W, H, box);
          expect(Math.max(g.width, g.height)).toBeLessThanOrEqual(2576);
          expect(g.width * g.height).toBeLessThanOrEqual(3_750_000);
          expect(g.width).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("Semaphore", () => {
  it("never runs more than its limit at once and finishes everything", async () => {
    const sem = new Semaphore(4);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        sem.run(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active -= 1;
          return i;
        }),
      ),
    );
    expect(peak).toBe(4);
    expect(results).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(sem.inUse).toBe(0);
  });

  it("releases its slot when the task throws", async () => {
    const sem = new Semaphore(1);
    await expect(sem.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await sem.run(async () => 7)).toBe(7);
  });

  it("is 4 for page decodes", () => {
    expect(MAX_CONCURRENT_DECODES).toBe(4);
    expect(decodeSemaphore.limit).toBe(4);
  });
});

describe("makeCrop", () => {
  it("makes a single-channel JPEG with the cropBox size, for a colour page", async () => {
    const W = 1200;
    const H = 1500;
    const src = await smallJpeg(W, H, 3);
    for (const box of [BOX_STRIP, BOX_TOP]) {
      const g = cropBox(W, H, box);
      const out = await makeCrop(src, box);
      expect([out.width, out.height]).toEqual([g.width, g.height]);
      const meta = await sharp(out.jpeg).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.channels).toBe(1);
      expect([meta.width, meta.height]).toEqual([g.width, g.height]);
    }
  });

  it("downscales a large page to the API limits", async () => {
    const W = 4300;
    const H = 4900;
    const src = new Uint8Array(
      await sharp({ create: { width: W, height: H, channels: 3, background: "#888" } }).jpeg({ quality: 40 }).toBuffer(),
    );
    const out = await makeCrop(src, BOX_STRIP);
    expect([out.width, out.height]).toEqual([559, 2548]);
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(2576);
    const top = await makeCrop(src, BOX_TOP);
    expect([top.width, top.height]).toEqual([2359, 1589]);
    expect(top.width * top.height).toBeLessThanOrEqual(3_750_000);
  });

  it("throws ImageDecodeError for an undecodable body", async () => {
    await expect(makeCrop(new TextEncoder().encode("not an image"), BOX_STRIP)).rejects.toBeInstanceOf(ImageDecodeError);
  });
});

// Geometry sanity on real 1950 pages, read-only. Skipped when the local cache is absent.
// Expected sizes come from pipeline/lib.py crop() on the same files.
describe("real cached pages (read-only)", () => {
  const dir = path.resolve(__dirname, "../../../data/cache/pages");
  const real: [string, "STRIP" | "TOP", [number, number]][] = [
    ["43290879-District_of_Columbia-017884-0028.jpg", "STRIP", [520, 2445]],
    ["43290879-District_of_Columbia-017884-0028.jpg", "TOP", [2322, 1614]],
    ["43290879-District_of_Columbia-082620-0005.jpg", "STRIP", [530, 2457]],
    ["43290879-District_of_Columbia-082620-0005.jpg", "TOP", [2341, 1601]],
    ["43290879-District_of_Columbia-082656-0007.jpg", "STRIP", [542, 2576]],
    ["43290879-District_of_Columbia-082656-0007.jpg", "TOP", [2312, 1621]],
  ];
  const have = fs.existsSync(dir);
  it.skipIf(!have)("makeCrop output sizes equal lib.crop() sizes", async () => {
    for (const [file, which, size] of real) {
      const p = path.join(dir, file);
      if (!fs.existsSync(p)) continue;
      const out = await makeCrop(new Uint8Array(fs.readFileSync(p)), which === "STRIP" ? BOX_STRIP : BOX_TOP);
      expect([out.width, out.height]).toEqual(size);
      expect((await sharp(out.jpeg).metadata()).channels).toBe(1);
    }
  }, 60_000);
});
