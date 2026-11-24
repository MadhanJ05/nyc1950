// Property 3: crop geometry matches pipeline/lib.py and respects limits (page-reader task 2.4).
// Validates: Requirements 3.6.
// The golden table is written by pipeline/crop_golden.py from the real lib.crop(). Local files only.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { BOX_STRIP, BOX_TOP, MAX_EDGE, MAX_PIXELS, cropBox, makeCrop, type Box } from "../../src/lib/reader/images";

interface Golden {
  schema_version: number;
  geometry_order: string[];
  boxes: Record<string, number[]>;
  max_edge: number;
  max_pixels: number;
  rows: { box: string; W: number; H: number; geometry: number[] }[];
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
