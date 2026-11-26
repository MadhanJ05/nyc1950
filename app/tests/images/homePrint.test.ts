// Print_Builder tests (experience spec 11.6; Req 32.2, 32.3).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { measurePaperBox, PAPER_THRESHOLD, PRINT_ASPECT, PRINT_BOTTOM, PRINT_CROP_BOX, PRINT_CSS_HEIGHT, PRINT_CSS_WIDTH, PRINT_INK, PRINT_MAX_BYTES, PRINT_PAPER } from "@/lib/images/homePrint";
import { computeGeometry } from "@/lib/reader/lineGeometry";
import { buildHomePrint, FIXTURE_PATH, OUT_DIR } from "../../scripts/build-home-print";
import { decodeGrayFile } from "../../scripts/verify-geometry";
import { makeTmpDir } from "../ui/tmpDir";

// Shared across cases: the fixture is decoded once, and the first Print_Builder run is reused by the test against the
// committed files (it is a full, independent build; a third build would only repeat it). Its files are read into memory
// at once, because makeTmpDir removes the directory after each test.
const PRINT_FILES = ["print.avif", "print.webp"] as const;
let fixtureImg: ReturnType<typeof decodeGrayFile> | undefined;
const fixture = () => (fixtureImg ??= decodeGrayFile(FIXTURE_PATH));
let firstRun: Promise<{ ok: boolean; files: Record<string, Buffer> }> | undefined;
const firstBuild = () =>
  (firstRun ??= (async () => {
    const dir = makeTmpDir("home-print-a-");
    const result = await buildHomePrint(dir);
    const files: Record<string, Buffer> = {};
    if (result.ok) for (const f of PRINT_FILES) files[f] = readFileSync(join(dir, f));
    return { ok: result.ok, files };
  })());

describe("Home_Print crop box", () => {
  it("ends above the first population line and holds no pixel of one", async () => {
    const img = await fixture();
    expect([img.width, img.height]).toEqual([2400, 2869]);
    const { geometry } = computeGeometry(img);
    expect(geometry.source).toBe("detected");
    // Line 1 starts at 0.2763 of the page height (792.6 px). Bands are fractions of the height.
    const firstLineTop = geometry.bands[0]!.top * img.height;
    const boxBottom = PRINT_CROP_BOX.top + PRINT_CROP_BOX.height;
    expect(firstLineTop).toBeGreaterThan(780);
    expect(boxBottom).toBeLessThanOrEqual(firstLineTop - 15);
    // Every population band lies wholly below the box, so no pixel of any of them is inside it.
    for (const band of geometry.bands) expect(band.top * img.height).toBeGreaterThanOrEqual(boxBottom);
  });

  it("keeps the numbered column-index row whole (no ink row of it cut by the bottom edge)", async () => {
    const img = await fixture();
    // The index numerals end at about y = 766; the next printed rule starts at 773. The box must end in between.
    const ink = (y: number) => {
      let n = 0;
      for (let x = 300; x < 2100; x++) if (img.data[y * img.width + x]! < 110) n++;
      return n / 1800;
    };
    const bottom = PRINT_CROP_BOX.top + PRINT_CROP_BOX.height;
    expect(bottom).toBe(PRINT_BOTTOM);
    expect(ink(bottom - 1)).toBeLessThan(0.1);
    expect(ink(bottom)).toBeLessThan(0.1);
    // No long dark run (a printed rule) inside the box's last rows or just beyond it.
    expect(ink(bottom + 5)).toBeGreaterThan(0.1);
  });

  it("starts inside the paper on the left, top and right, so no black microfilm border is in the crop", async () => {
    const img = await fixture();
    // The committed box is what the measurement finds: the first paper column/row (median luminance above the threshold, worst
    // of 12 bands along the edge) plus the inset.
    const m = measurePaperBox(img);
    expect(PRINT_CROP_BOX.left).toBe(m.left);
    expect(PRINT_CROP_BOX.top).toBe(m.top);
    expect(PRINT_CROP_BOX.left + PRINT_CROP_BOX.width - 1).toBe(m.right);
    // The border was there: the unshifted scan starts black.
    expect(img.data[300 * img.width + 5]).toBeLessThan(PAPER_THRESHOLD);
    expect(img.data[5 * img.width + 1200]).toBeLessThan(PAPER_THRESHOLD);
    // Along the first column and row of the crop (and the last column) almost no pixel is film-black.
    const { left, top, width, height } = PRINT_CROP_BOX;
    let cols = 0, rows = 0, last = 0;
    for (let y = top; y < top + height - 10; y++) {
      if (img.data[y * img.width + left]! < PAPER_THRESHOLD) cols++;
    }
    for (let x = left; x < left + width; x++) if (img.data[top * img.width + x]! < PAPER_THRESHOLD) rows++;
    for (let y = top; y < top + height - 10; y++) if (img.data[y * img.width + left + width - 1]! < 20) last++;
    expect(cols / (height - 10)).toBeLessThan(0.01);
    expect(rows / width).toBeLessThan(0.01);
    expect(last / (height - 10)).toBeLessThan(0.05);
  });

  it("reserves a box with the crop's aspect", () => {
    expect(PRINT_ASPECT).toBeCloseTo(PRINT_CROP_BOX.width / PRINT_CROP_BOX.height, 6);
    expect(PRINT_CSS_WIDTH / PRINT_CSS_HEIGHT).toBeCloseTo(PRINT_ASPECT, 1);
  });
});

describe("Print_Builder output", () => {
  it("gives byte-identical files on two runs, each at most 40 KB", async () => {
    const ra = await firstBuild();
    const b = makeTmpDir("home-print-b-");
    const rb = await buildHomePrint(b);
    expect(ra.ok && rb.ok).toBe(true);
    for (const f of PRINT_FILES) {
      const bytesA = ra.files[f]!;
      expect(bytesA.equals(readFileSync(join(b, f)))).toBe(true);
      expect(bytesA.length).toBeLessThanOrEqual(PRINT_MAX_BYTES);
    }
  }, 60_000);

  it("is a warm duotone from ink #2E241B to paper #F3EDE1, never colder than its ends", async () => {
    expect(PRINT_INK).toEqual([0x2e, 0x24, 0x1b]);
    expect(PRINT_PAPER).toEqual([0xf3, 0xed, 0xe1]);
    const { data, info } = await sharp(join(OUT_DIR, "print.webp")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let warm = 0;
    for (let i = 0; i < data.length; i += 3) if (data[i]! >= data[i + 1]! - 2 && data[i + 1]! >= data[i + 2]! - 2) warm++;
    expect(warm / (data.length / 3)).toBeGreaterThan(0.99); // R >= G >= B (within codec noise): no cold pixel
    // Brightest area is the paper colour, darkest is near the ink colour.
    const lum = (i: number) => data[i]! * 0.3 + data[i + 1]! * 0.6 + data[i + 2]! * 0.1;
    const sorted = Array.from({ length: data.length / 3 }, (_, k) => lum(k * 3)).sort((a, b) => a - b);
    expect(sorted[Math.floor(sorted.length * 0.5)]!).toBeGreaterThan(200);
    expect(sorted[Math.floor(sorted.length * 0.002)]!).toBeLessThan(110);
    expect(info.channels).toBe(3);
  });

  it("matches the committed files, each at most 40 KB and the size of the crop", async () => {
    for (const f of ["print.avif", "print.webp"]) {
      expect(statSync(join(OUT_DIR, f)).size).toBeLessThanOrEqual(PRINT_MAX_BYTES);
    }
    const meta = await sharp(join(OUT_DIR, "print.webp")).metadata();
    expect(meta.width! / meta.height!).toBeCloseTo(PRINT_ASPECT, 1);
    const built = await firstBuild();
    expect(built.ok).toBe(true);
    for (const f of PRINT_FILES) {
      expect(built.files[f]!.equals(readFileSync(join(OUT_DIR, f)))).toBe(true);
    }
  }, 60_000);

  it("writes nothing when the limit is not reachable", async () => {
    // A noise image cannot reach 40 KB at quality 20.
    const dir = makeTmpDir("home-print-d-");
    const noise = Buffer.alloc(2400 * 2869 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const fixture = join(dir, "noise.png");
    await sharp(noise, { raw: { width: 2400, height: 2869, channels: 3 } }).png().toFile(fixture);
    const r = await buildHomePrint(join(dir, "out"), fixture);
    expect(r.ok).toBe(false);
    expect(() => statSync(join(dir, "out"))).toThrow();
  }, 120_000);
});
