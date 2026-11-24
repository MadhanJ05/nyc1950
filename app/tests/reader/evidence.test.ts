// Tests for app/src/lib/reader/evidence.ts (page-reader task 3.6).
// Local images only: no network, no model call.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { LINE_COUNT, buildEvidence, lineCropBox, renderLineCrop, validEvidence } from "../../src/lib/reader/evidence";
import { ImageDecodeError, S3_PREFIX } from "../../src/lib/reader/images";
import type { Page } from "../../src/lib/reader/pageIndex";

const PAGE: Page = {
  ed: "31-1450",
  file: "43290879-New_York-078812-0002.jpg",
  folder: "1950census/43290879-New_York/43290879-New_York-078812",
  image_index: 2,
};

/** Grey gradient page with a few dark horizontal bars, so crops differ by line. */
async function syntheticPage(width: number, height: number, withExif = false): Promise<Uint8Array> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const bar = y % 50 < 4 ? 40 : 0;
    for (let x = 0; x < width; x++) {
      const v = Math.round(120 + (x * 90) / width - bar);
      const i = (y * width + x) * 3;
      raw[i] = v;
      raw[i + 1] = v - 10;
      raw[i + 2] = v - 20;
    }
  }
  let img = sharp(raw, { raw: { width, height, channels: 3 } });
  if (withExif) img = img.withMetadata({ exif: { IFD0: { Copyright: "test" } } });
  return new Uint8Array(await img.jpeg({ quality: 90 }).toBuffer());
}

describe("lineCropBox", () => {
  it("gives the exact boxes for a 4,300 x 4,900 page", () => {
    // T=833 B=3381 L=215 R=3999, pitch 84.9333
    expect(lineCropBox(4300, 4900, 1)).toEqual({ left: 215, top: 769, right: 3999, bottom: 982, width: 1600, height: 90 });
    expect(lineCropBox(4300, 4900, 15)).toEqual({ left: 215, top: 1958, right: 3999, bottom: 2171, width: 1600, height: 90 });
    expect(lineCropBox(4300, 4900, 30)).toEqual({ left: 215, top: 3232, right: 3999, bottom: 3445, width: 1600, height: 90 });
  });

  it("spans x 5 % to 93 % and keeps at least half a line of margin around each band", () => {
    const W = 4300;
    const H = 4900;
    const T = Math.trunc((H * 17) / 100);
    const B = Math.trunc((H * 69) / 100);
    const p = (B - T) / LINE_COUNT;
    let prevTop = -Infinity;
    for (let n = 1; n <= LINE_COUNT; n++) {
      const b = lineCropBox(W, H, n);
      const c = T + (n - 0.5) * p;
      expect(b.left).toBe(Math.trunc((W * 5) / 100));
      expect(b.right).toBe(Math.trunc((W * 93) / 100));
      expect(b.top).toBeLessThanOrEqual(c - p); // half a line of the band plus half a line of margin
      expect(b.bottom).toBeGreaterThanOrEqual(c + p);
      expect(b.top).toBeGreaterThan(prevTop);
      prevTop = b.top;
    }
  });

  it("clips to the page and rejects bad input", () => {
    const tiny = lineCropBox(100, 40, 30);
    expect(tiny.top).toBeGreaterThanOrEqual(0);
    expect(tiny.bottom).toBeLessThanOrEqual(40);
    for (const n of [0, 31, 1.5, NaN, -1]) expect(() => lineCropBox(4300, 4900, n)).toThrow(RangeError);
    expect(() => lineCropBox(0, 4900, 1)).toThrow(RangeError);
  });
});

describe("buildEvidence and validEvidence", () => {
  it("builds Evidence that points at the page and line", () => {
    const e = buildEvidence(PAGE, 7);
    expect(e).toMatchObject({ ed: PAGE.ed, file: PAGE.file, image_index: 2, line: 7 });
    expect(e.image_url.startsWith(S3_PREFIX)).toBe(true);
    expect(e.image_url.endsWith(PAGE.file)).toBe(true);
    expect(e.line_crop_url).toBe(`/api/reader/line/31-1450/${PAGE.file}/7`);
    expect(e.line_box_pct.x).toBe(5);
    expect(e.line_box_pct.w).toBe(88);
    expect(validEvidence(e)).toBe(true);
  });

  it("accepts lines 1 and 30 and rejects lines outside 1..30", () => {
    expect(validEvidence(buildEvidence(PAGE, 1))).toBe(true);
    expect(validEvidence(buildEvidence(PAGE, 30))).toBe(true);
    for (const line of [0, 31, -3, 2.5, NaN]) {
      expect(validEvidence({ ...buildEvidence(PAGE, 5), line })).toBe(false);
      expect(validEvidence(buildEvidence(PAGE, line))).toBe(false);
    }
  });

  it("rejects missing, empty or out-of-range fields", () => {
    const good = buildEvidence(PAGE, 5);
    for (const key of Object.keys(good) as (keyof typeof good)[]) {
      const missing: Record<string, unknown> = { ...good };
      delete missing[key];
      expect(validEvidence(missing), `missing ${key}`).toBe(false);
    }
    for (const key of ["ed", "file", "image_url", "line_crop_url"] as const) {
      expect(validEvidence({ ...good, [key]: "" }), `empty ${key}`).toBe(false);
    }
    expect(validEvidence({ ...good, image_index: 0 })).toBe(false);
    expect(validEvidence({ ...good, ed: "not-an-ed" })).toBe(false);
    for (const bad of [null, undefined, 3, "x", []]) expect(validEvidence(bad)).toBe(false);
  });

  it("rejects URLs that name a different ED, file or line", () => {
    const good = buildEvidence(PAGE, 5);
    expect(validEvidence({ ...good, line_crop_url: good.line_crop_url.replace(/\/5$/, "/6") })).toBe(false);
    expect(validEvidence({ ...good, line_crop_url: good.line_crop_url.replace("31-1450", "31-1451") })).toBe(false);
    expect(validEvidence({ ...good, line_crop_url: good.line_crop_url.replace("0002", "0003") })).toBe(false);
    expect(validEvidence({ ...good, image_url: good.image_url.replace("0002.jpg", "0003.jpg") })).toBe(false);
    expect(validEvidence({ ...good, image_url: "not a url" })).toBe(false);
  });
});

describe("renderLineCrop", () => {
  it("is byte-identical across renders and carries no metadata", async () => {
    const page = await syntheticPage(860, 980, true);
    expect((await sharp(page).metadata()).exif).toBeDefined(); // the source does carry EXIF
    const a = await renderLineCrop(page, 12);
    const b = await renderLineCrop(page, 12);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);

    const meta = await sharp(a).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.channels).toBe(1);
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    const box = lineCropBox(860, 980, 12);
    expect(meta.width).toBe(1600);
    expect(meta.height).toBe(box.height);

    const other = await renderLineCrop(page, 13);
    expect(Buffer.from(other).equals(Buffer.from(a))).toBe(false);
  });

  it("rejects a bad line and an undecodable image", async () => {
    const page = await syntheticPage(200, 240);
    await expect(renderLineCrop(page, 0)).rejects.toThrow(RangeError);
    await expect(renderLineCrop(page, 31)).rejects.toThrow(RangeError);
    await expect(renderLineCrop(new Uint8Array([1, 2, 3]), 1)).rejects.toBeInstanceOf(ImageDecodeError);
  });

  // Free sanity check on a real, read-only page from the local cache (skipped when absent).
  const cacheDir = fileURLToPath(new URL("../../../data/cache/pages", import.meta.url));
  const real = fs.existsSync(cacheDir)
    ? fs.readdirSync(cacheDir).find((f) => f.endsWith(".jpg"))
    : undefined;
  it.skipIf(!real)("renders a real page at the box size", async () => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(cacheDir, real as string)));
    const { width, height } = await sharp(bytes).metadata();
    for (const line of [1, 30]) {
      const out = await renderLineCrop(bytes, line);
      const meta = await sharp(out).metadata();
      const box = lineCropBox(width as number, height as number, line);
      expect([meta.width, meta.height, meta.channels]).toEqual([1600, box.height, 1]);
    }
  }, 60_000);
});
