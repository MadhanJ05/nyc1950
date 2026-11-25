// Print_Builder tests (experience spec 11.6; Req 32.2, 32.3).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { PRINT_ASPECT, PRINT_CROP_BOX, PRINT_CSS_HEIGHT, PRINT_CSS_WIDTH, PRINT_MAX_BYTES } from "@/lib/images/homePrint";
import { computeGeometry } from "@/lib/reader/lineGeometry";
import { buildHomePrint, FIXTURE_PATH, OUT_DIR } from "../../scripts/build-home-print";
import { decodeGrayFile } from "../../scripts/verify-geometry";
import { makeTmpDir } from "../ui/tmpDir";

describe("Home_Print crop box", () => {
  it("ends above the first population line and holds no pixel of one", async () => {
    const img = await decodeGrayFile(FIXTURE_PATH);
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
    const img = await decodeGrayFile(FIXTURE_PATH);
    // The index numerals end at about y = 766; the next printed rule starts at 773. The box must end in between.
    const ink = (y: number) => {
      let n = 0;
      for (let x = 300; x < 2100; x++) if (img.data[y * img.width + x]! < 110) n++;
      return n / 1800;
    };
    const bottom = PRINT_CROP_BOX.height;
    expect(ink(bottom - 1)).toBeLessThan(0.1);
    expect(ink(bottom)).toBeLessThan(0.1);
    // No long dark run (a printed rule) inside the box's last rows or just beyond it.
    expect(ink(bottom + 5)).toBeGreaterThan(0.1);
  });

  it("reserves a box with the crop's aspect", () => {
    expect(PRINT_ASPECT).toBeCloseTo(2400 / 770, 6);
    expect(PRINT_CSS_WIDTH / PRINT_CSS_HEIGHT).toBeCloseTo(PRINT_ASPECT, 1);
  });
});

describe("Print_Builder output", () => {
  it("gives byte-identical files on two runs, each at most 40 KB", async () => {
    const a = makeTmpDir("home-print-a-");
    const b = makeTmpDir("home-print-b-");
    const ra = await buildHomePrint(a);
    const rb = await buildHomePrint(b);
    expect(ra.ok && rb.ok).toBe(true);
    for (const f of ["print.avif", "print.webp"]) {
      const bytesA = readFileSync(join(a, f));
      expect(bytesA.equals(readFileSync(join(b, f)))).toBe(true);
      expect(bytesA.length).toBeLessThanOrEqual(PRINT_MAX_BYTES);
    }
  }, 60_000);

  it("matches the committed files, each at most 40 KB and the size of the crop", async () => {
    for (const f of ["print.avif", "print.webp"]) {
      expect(statSync(join(OUT_DIR, f)).size).toBeLessThanOrEqual(PRINT_MAX_BYTES);
    }
    const meta = await sharp(join(OUT_DIR, "print.webp")).metadata();
    expect(meta.width! / meta.height!).toBeCloseTo(PRINT_ASPECT, 1);
    const built = makeTmpDir("home-print-c-");
    await buildHomePrint(built);
    for (const f of ["print.avif", "print.webp"]) {
      expect(readFileSync(join(built, f)).equals(readFileSync(join(OUT_DIR, f)))).toBe(true);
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
