// Property 3: crop geometry matches pipeline/lib.py and respects limits (page-reader task 2.4).
// Validates: Requirements 3.6.
// The golden table is written by pipeline/crop_golden.py from the real lib.crop(). Local files only.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  BOX_HEADER,
  BOX_STREET,
  BOX_STRIP,
  BOX_TOP,
  MAX_EDGE,
  MAX_PIXELS,
  cropBox,
  makeCrop,
  makeScanCrops,
  makeStreetCrop,
  type Box,
} from "../../src/lib/reader/images";

interface Golden {
  schema_version: number;
  geometry_order: string[];
  boxes: Record<string, number[]>;
  max_edge: number;
  max_pixels: number;
  rows: { box: string; W: number; H: number; geometry: number[] }[];
  street_box: number[];
  street_rows: { W: number; H: number; geometry: number[] }[];
}

const GOLDEN_PATH = path.resolve(__dirname, "../../../tests/fixtures/crop_geometry_golden.json");
const golden: Golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, "utf8"));
const BOXES: Record<string, Box> = { strip: BOX_STRIP, top: BOX_TOP };

describe("crop geometry parity with pipeline/lib.py (Property 3)", () => {
  it("the table has the expected layout and both boxes match lib.py", () => {
    expect(golden.schema_version).toBe(1);
    expect(golden.geometry_order).toEqual(["left", "top", "right", "bottom", "width", "height"]);
    expect(golden.boxes).toEqual({ strip: [...BOX_STRIP], top: [...BOX_TOP] });
    expect(golden.max_edge).toBe(MAX_EDGE);
    expect(golden.max_pixels).toBe(MAX_PIXELS);
    for (const name of ["strip", "top"]) {
      const rows = golden.rows.filter((r) => r.box === name);
      expect(rows.length).toBeGreaterThanOrEqual(2000);
    }
    // Corner sizes are present for both boxes.
    for (const name of ["strip", "top"]) {
      for (const [W, H] of [[1000, 1000], [1000, 8000], [8000, 1000], [8000, 8000]]) {
        expect(golden.rows.some((r) => r.box === name && r.W === W && r.H === H)).toBe(true);
      }
    }
  });

  it("every row equals cropBox, and every output is within the API limits", () => {
    const mismatches: string[] = [];
    let downscaled = 0;
    for (const r of golden.rows) {
      const g = cropBox(r.W, r.H, BOXES[r.box]);
      const got = [g.left, g.top, g.right, g.bottom, g.width, g.height];
      if (got.some((v, i) => v !== r.geometry[i])) {
        if (mismatches.length < 5) mismatches.push(`${r.box} ${r.W}x${r.H}: got ${got} want ${r.geometry}`);
      }
      expect(Math.max(g.width, g.height)).toBeLessThanOrEqual(MAX_EDGE);
      expect(g.width * g.height).toBeLessThanOrEqual(MAX_PIXELS);
      expect(g.width).toBeGreaterThan(0);
      expect(g.height).toBeGreaterThan(0);
      if (g.width !== g.right - g.left || g.height !== g.bottom - g.top) downscaled += 1;
    }
    expect(mismatches).toEqual([]);
    // The table must exercise the downscale path, not only the identity path.
    expect(downscaled).toBeGreaterThan(100);
  });
});

async function grayJpeg(width: number, height: number): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: { r: 190, g: 170, b: 140 } } })
    .jpeg({ quality: 70 })
    .toBuffer();
  return new Uint8Array(buf);
}

describe("makeCrop output size (Property 3)", () => {
  const cases: [string, Box, number, number][] = [
    ["strip, small page", BOX_STRIP, 1000, 1100],
    ["top, small page", BOX_TOP, 1000, 1100],
    ["strip, typical page", BOX_STRIP, 4300, 4900],
    ["top, typical page (downscaled)", BOX_TOP, 4300, 4900],
  ];
  for (const [label, box, W, H] of cases) {
    it(`${label}: single channel, exact predicted size`, async () => {
      const bytes = await grayJpeg(W, H);
      const want = cropBox(W, H, box);
      const out = await makeCrop(bytes, box);
      expect(out.geometry).toEqual(want);
      expect([out.width, out.height]).toEqual([want.width, want.height]);
      const meta = await sharp(out.jpeg).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.channels).toBe(1);
      expect([meta.width, meta.height]).toEqual([want.width, want.height]);
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(MAX_EDGE);
      expect((meta.width ?? 0) * (meta.height ?? 0)).toBeLessThanOrEqual(MAX_PIXELS);
    }, 30_000);
  }
});

// BOX_HEADER is not in the lib.py golden table (it has no Python counterpart): only its limits are checked.
describe("BOX_HEADER output limits (page-reader task 5.15, Req 18)", () => {
  it("is the box of the design", () => {
    expect([...BOX_HEADER]).toEqual([68, 3, 32, 11]);
  });

  it("stays within 2,576 px and 3,750,000 pixels for page sizes 1,000 to 8,000 px", () => {
    let checked = 0;
    for (let W = 1000; W <= 8000; W += 250) {
      for (let H = 1000; H <= 8000; H += 250) {
        const g = cropBox(W, H, BOX_HEADER);
        expect(Math.max(g.width, g.height)).toBeLessThanOrEqual(MAX_EDGE);
        expect(g.width * g.height).toBeLessThanOrEqual(MAX_PIXELS);
        expect(g.width).toBeGreaterThan(0);
        expect(g.height).toBeGreaterThan(0);
        checked += 1;
      }
    }
    expect(checked).toBe(29 * 29);
    // The two sizes of the design.
    const a = cropBox(4082, 4691, BOX_HEADER);
    expect([a.width, a.height]).toEqual([1307, 516]);
    const b = cropBox(4300, 4900, BOX_HEADER);
    expect([b.width, b.height]).toEqual([1376, 539]);
  });
});

// Street_Crop (Requirements 3.9 to 3.11, Property 41). The golden `street_rows` hold the box of lib.crop() for
// BOX_STREET and the ROTATED output size.
describe("Street_Crop geometry (Property 41)", () => {
  it("BOX_STREET is the box of the golden table", () => {
    expect([...BOX_STREET]).toEqual(golden.street_box);
    expect([...BOX_STREET]).toEqual([7.4, 17, 1.9, 52]);
    expect(golden.street_rows.length).toBeGreaterThanOrEqual(2000);
  });

  it("every street row equals cropBox (box exact, output size swapped by the rotation)", () => {
    const mismatches: string[] = [];
    for (const r of golden.street_rows) {
      const g = cropBox(r.W, r.H, BOX_STREET);
      const got = [g.left, g.top, g.right, g.bottom, g.height, g.width];
      if (got.some((v, i) => v !== r.geometry[i])) {
        if (mismatches.length < 5) mismatches.push(`${r.W}x${r.H}: got ${got} want ${r.geometry}`);
      }
      expect(Math.max(g.width, g.height)).toBeLessThanOrEqual(MAX_EDGE);
      expect(g.width * g.height).toBeLessThanOrEqual(MAX_PIXELS);
    }
    expect(mismatches).toEqual([]);
  });

  it("has the same rows as the Address_Crop on every page size", () => {
    for (const r of golden.street_rows) {
      const a = cropBox(r.W, r.H, BOX_STRIP);
      const s = cropBox(r.W, r.H, BOX_STREET);
      expect([s.top, s.bottom]).toEqual([a.top, a.bottom]);
    }
  });
});

async function marked(width: number, height: number): Promise<Uint8Array> {
  // White page with a dark block at the top and another at the bottom of the column 1 box.
  const g = cropBox(width, height, BOX_STREET);
  const w = g.right - g.left;
  const topMark = { input: { create: { width: w, height: 60, channels: 3 as const, background: { r: 0, g: 0, b: 0 } } }, left: g.left, top: g.top };
  const botMark = { input: { create: { width: w, height: 60, channels: 3 as const, background: { r: 0, g: 0, b: 0 } } }, left: g.left, top: g.bottom - 60 };
  const buf = await sharp({ create: { width, height, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([topMark, botMark])
    .jpeg({ quality: 90 })
    .toBuffer();
  return new Uint8Array(buf);
}

describe("makeStreetCrop and makeScanCrops (Requirements 3.9, 3.10)", () => {
  it("is single-channel, rotated clockwise (page top at the right end), sized as the geometry says", async () => {
    const W = 2400;
    const H = 3000;
    const crop = await makeStreetCrop(await marked(W, H));
    const g = cropBox(W, H, BOX_STREET);
    expect([crop.width, crop.height]).toEqual([g.height, g.width]);
    const meta = await sharp(crop.jpeg).metadata();
    expect(meta.channels).toBe(1);
    expect([meta.width, meta.height]).toEqual([crop.width, crop.height]);
    const { data, info } = await sharp(crop.jpeg).raw().toBuffer({ resolveWithObject: true });
    const colDark = (x: number): number => {
      let sum = 0;
      for (let y = 0; y < info.height; y++) sum += 255 - data[y * info.width + x];
      return sum / info.height;
    };
    const tenth = Math.floor(info.width / 10);
    const left = Array.from({ length: tenth }, (_, i) => colDark(i)).reduce((a, b) => a + b, 0);
    const right = Array.from({ length: tenth }, (_, i) => colDark(info.width - 1 - i)).reduce((a, b) => a + b, 0);
    // Both marks are 60 rows tall, so each end holds one mark; the page top is the RIGHT end.
    expect(right).toBeGreaterThan(5000);
    expect(left).toBeGreaterThan(5000);
    // A mark at the top only lands on the right end.
    const topOnly = await sharp(await marked(W, H)).composite([
      { input: { create: { width: g.right - g.left, height: 120, channels: 3, background: { r: 255, g: 255, b: 255 } } }, left: g.left, top: g.bottom - 120 },
    ]).jpeg({ quality: 90 }).toBuffer();
    const c2 = await makeStreetCrop(new Uint8Array(topOnly));
    const raw2 = await sharp(c2.jpeg).raw().toBuffer({ resolveWithObject: true });
    const dark = (x: number): number => {
      let sum = 0;
      for (let y = 0; y < raw2.info.height; y++) sum += 255 - raw2.data[y * raw2.info.width + x];
      return sum / raw2.info.height;
    };
    const t2 = Math.floor(raw2.info.width / 10);
    const l2 = Array.from({ length: t2 }, (_, i) => dark(i)).reduce((a, b) => a + b, 0);
    const r2 = Array.from({ length: t2 }, (_, i) => dark(raw2.info.width - 1 - i)).reduce((a, b) => a + b, 0);
    expect(r2).toBeGreaterThan(5000);
    expect(l2).toBeLessThan(500);
  });

  it("downscales a large page within the shared limits", async () => {
    const crop = await makeStreetCrop(await grayJpeg(8000, 8000));
    expect(Math.max(crop.width, crop.height)).toBeLessThanOrEqual(MAX_EDGE);
    expect(crop.width * crop.height).toBeLessThanOrEqual(MAX_PIXELS);
    expect(crop.width).toBeGreaterThan(crop.height);
  });

  it("makeScanCrops gives the Address_Crop first and the Street_Crop second, from one buffer", async () => {
    const bytes = await grayJpeg(3000, 3600);
    const both = await makeScanCrops(bytes);
    const a = await makeCrop(bytes, BOX_STRIP);
    const s = await makeStreetCrop(bytes);
    expect([both.address.width, both.address.height]).toEqual([a.width, a.height]);
    expect([both.street.width, both.street.height]).toEqual([s.width, s.height]);
  });

  it("an undecodable buffer throws ImageDecodeError for both functions", async () => {
    const junk = new Uint8Array([1, 2, 3, 4]);
    await expect(makeStreetCrop(junk)).rejects.toMatchObject({ name: "ImageDecodeError" });
    await expect(makeScanCrops(junk)).rejects.toMatchObject({ name: "ImageDecodeError" });
  });
});
