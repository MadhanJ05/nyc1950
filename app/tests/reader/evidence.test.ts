// Tests for app/src/lib/reader/evidence.ts (page-reader task 3.6).
// Local images only: no network, no model call.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { buildEvidence as buildEvidenceWith, renderLineCrop, validEvidence } from "../../src/lib/reader/evidence";
import { decodeGray } from "../../src/lib/reader/geometryOps";
import { ImageDecodeError, S3_PREFIX, decodeSemaphore } from "../../src/lib/reader/images";
import {
  GEOMETRY_VERSION,
  lineCropPixelBox,
  calibratedGeometry,
  computeGeometry,
  lineBoxPct,
  type PageGeometry,
} from "../../src/lib/reader/lineGeometry";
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

const CALIBRATED = calibratedGeometry();
const buildEvidence = (page: Page, line: number, geometry: PageGeometry = CALIBRATED) =>
  buildEvidenceWith(page, line, geometry);
const CROP_QUERY = `?g=${GEOMETRY_VERSION}`;

describe("buildEvidence and validEvidence", () => {
  it("builds Evidence that points at the page and line", () => {
    const e = buildEvidence(PAGE, 7);
    expect(e).toMatchObject({ ed: PAGE.ed, file: PAGE.file, image_index: 2, line: 7 });
    expect(e.image_url.startsWith(S3_PREFIX)).toBe(true);
    expect(e.image_url.endsWith(PAGE.file)).toBe(true);
    expect(e.line_crop_url).toBe(`/api/reader/line/31-1450/${PAGE.file}/7${CROP_QUERY}`);
    expect(e.line_box_pct).toEqual(lineBoxPct(CALIBRATED.bands[6]));
    expect(e.geometry_source).toBe("calibrated");
    expect(validEvidence(e)).toBe(true);
  });

  it("takes line_box_pct and geometry_source from the Page_Geometry it is given", () => {
    const shifted: PageGeometry = {
      ...CALIBRATED,
      source: "detected",
      bands: CALIBRATED.bands.map((b) => ({ ...b, top: b.top + 0.01, bottom: b.bottom + 0.01 })),
    };
    const e = buildEvidence(PAGE, 7, shifted);
    expect(e.geometry_source).toBe("detected");
    expect(e.line_box_pct).toEqual(lineBoxPct(shifted.bands[6]));
    expect(e.line_box_pct.y).toBeCloseTo(CALIBRATED.bands[6].top * 100 + 1, 3);
    expect(validEvidence(e)).toBe(true);
    // band edges as percentages of the page, within the 0.001 tolerance of Req 19.10
    const b = shifted.bands[6];
    expect(Math.abs(e.line_box_pct.x - b.left * 100)).toBeLessThan(0.001);
    expect(Math.abs(e.line_box_pct.y - b.top * 100)).toBeLessThan(0.001);
    expect(Math.abs(e.line_box_pct.w - (b.right - b.left) * 100)).toBeLessThan(0.001);
    expect(Math.abs(e.line_box_pct.h - (b.bottom - b.top) * 100)).toBeLessThan(0.001);
  });

  it("rejects a geometry_source that is neither detected nor calibrated", () => {
    const good = buildEvidence(PAGE, 5);
    for (const bad of ["", "Detected", "estimated", null, 1, undefined]) {
      expect(validEvidence({ ...good, geometry_source: bad })).toBe(false);
    }
    expect(validEvidence({ ...good, geometry_source: "detected" })).toBe(true);
  });

  it("rejects a Line_Crop URL with a missing, empty or other g token, or extra query parameters", () => {
    const good = buildEvidence(PAGE, 5);
    const bare = good.line_crop_url.replace(CROP_QUERY, "");
    for (const url of [
      bare,
      `${bare}?g=`,
      `${bare}?g=geo-2026-11-25a`,
      `${bare}?g=${GEOMETRY_VERSION.toUpperCase()}`,
      `${bare}?g=${GEOMETRY_VERSION}&x=1`,
      `${bare}?h=${GEOMETRY_VERSION}`,
    ]) {
      expect(validEvidence({ ...good, line_crop_url: url }), url).toBe(false);
    }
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
    expect(validEvidence({ ...good, line_crop_url: good.line_crop_url.replace("/5?", "/6?") })).toBe(false);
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
    expect(Buffer.from(a.jpeg).equals(Buffer.from(b.jpeg))).toBe(true);

    const meta = await sharp(a.jpeg).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.channels).toBe(1);
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    const w = a.box.right - a.box.left;
    const h = a.box.bottom - a.box.top;
    expect(meta.width).toBe(1600);
    expect(meta.height).toBe(Math.max(1, Math.round((h * 1600) / w)));

    const other = await renderLineCrop(page, 13);
    expect(Buffer.from(other.jpeg).equals(Buffer.from(a.jpeg))).toBe(false);
  });

  it("cuts the Line_Band of the geometry computed from the decoded image, and returns that geometry and box", async () => {
    const page = await syntheticPage(860, 980);
    const gray = await decodeGray(page);
    const { geometry } = computeGeometry(gray);
    for (const line of [1, 15, 30]) {
      const r = await renderLineCrop(page, line);
      expect(r.geometry).toEqual(geometry);
      expect(r.box).toEqual(lineCropPixelBox(geometry.bands[line - 1], gray.width, gray.height));
      // The same cut, made independently from the same raster, gives the same bytes.
      const { left, top, right, bottom } = r.box;
      const expected = await sharp(gray.data, { raw: { width: gray.width, height: gray.height, channels: 1 } })
        .extract({ left, top, width: right - left, height: bottom - top })
        .resize(1600, Math.max(1, Math.round(((bottom - top) * 1600) / (right - left))), { kernel: "lanczos3", fit: "fill" })
        .toColourspace("b-w")
        .jpeg({ quality: 80 })
        .toBuffer();
      expect(Buffer.from(r.jpeg).equals(expected)).toBe(true);
    }
  });

  it("falls back to the Calibrated_Geometry on a page with no printed rules, and the box matches the Evidence box", async () => {
    const page = await syntheticPage(430, 490);
    const r = await renderLineCrop(page, 3);
    expect(r.geometry.source).toBe("calibrated");
    expect(r.geometry.bands).toEqual(CALIBRATED.bands);
    expect(r.box).toEqual(lineCropPixelBox(CALIBRATED.bands[2], 430, 490));
    // The Evidence band (percent, 4 decimals) lies inside the pixel box, within one pixel.
    const e = buildEvidence(PAGE, 3, r.geometry).line_box_pct;
    expect(Math.abs(r.box.top - (e.y / 100) * 490)).toBeLessThan(1.01);
    expect(Math.abs(r.box.bottom - ((e.y + e.h) / 100) * 490)).toBeLessThan(1.01);
  });

  it("rejects a bad line and an undecodable image", async () => {
    const page = await syntheticPage(200, 240);
    await expect(renderLineCrop(page, 0)).rejects.toThrow(RangeError);
    await expect(renderLineCrop(page, 31)).rejects.toThrow(RangeError);
    await expect(renderLineCrop(page, 1.5)).rejects.toThrow(RangeError);
    await expect(renderLineCrop(new Uint8Array([1, 2, 3]), 1)).rejects.toBeInstanceOf(ImageDecodeError);
  });

  it("decodes the image once per render", async () => {
    const page = await syntheticPage(430, 490);
    const spy = vi.spyOn(decodeSemaphore, "run");
    try {
      await renderLineCrop(page, 5);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  // Free sanity check on a real, read-only page from the local cache (skipped when absent).
  const cacheDir = fileURLToPath(new URL("../../../data/cache/pages", import.meta.url));
  const real = fs.existsSync(cacheDir)
    ? fs.readdirSync(cacheDir).find((f) => f.endsWith(".jpg"))
    : undefined;
  it.skipIf(!real)("renders a real page at the box size", async () => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(cacheDir, real as string)));
    for (const line of [1, 30]) {
      const r = await renderLineCrop(bytes, line);
      const meta = await sharp(r.jpeg).metadata();
      const h = r.box.bottom - r.box.top;
      const w = r.box.right - r.box.left;
      expect([meta.width, meta.height, meta.channels]).toEqual([1600, Math.max(1, Math.round((h * 1600) / w)), 1]);
    }
  }, 60_000);
});
