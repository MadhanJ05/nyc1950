// Tone_Map example tests (nyc-map task 3.5; Req 9.1, 9.2, 9.4, 9.5, 9.9, 9.10, 12.8).
// Properties 6 to 9 live in their own files (tasks 3.6 to 3.9). Synthetic in-memory images only.
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  duotoneLut,
  duotonePixel,
  grayOf,
  hexToRgb,
  mutedPixel,
  rgbToHsl,
  softCurve,
  TONE,
  toneTile,
  toneVersion,
  toneVersionInput,
} from "@/lib/tiles/tone";

const TOKENS = path.join(import.meta.dirname, "..", "..", "src", "app", "styles", "tokens.css");

/** A 256 x 256 raw RGB image from a per-pixel function. */
function rawImage(w: number, h: number, f: (x: number, y: number) => [number, number, number]): Buffer {
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = f(x, y);
      const i = (y * w + x) * 3;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
    }
  return buf;
}

/** Deterministic pseudo-random bytes (LCG), for a noisy worst-case tile. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 24;
  };
}

async function expectTiledJpeg(out: Uint8Array): Promise<void> {
  expect(out.length).toBeLessThanOrEqual(45 * 1024);
  expect([out[0], out[1], out[2]]).toEqual([0xff, 0xd8, 0xff]); // JPEG SOI
  const meta = await sharp(out).metadata();
  expect(meta.format).toBe("jpeg");
  expect([meta.width, meta.height]).toEqual([256, 256]);
  expect(meta.exif).toBeUndefined();
  expect(meta.icc).toBeUndefined();
  expect(meta.xmp).toBeUndefined();
}

describe("TONE constants", () => {
  it("uses the --sepia and --paper Design_Tokens as the Duotone end points (Req 12.8)", () => {
    const css = readFileSync(TOKENS, "utf8");
    expect(css).toMatch(new RegExp(`--sepia:\\s*${TONE.shadow};`, "i"));
    expect(css).toMatch(new RegExp(`--paper:\\s*${TONE.highlight};`, "i"));
    expect(TONE.shadow).toBe("#2E241B");
    expect(TONE.highlight).toBe("#F3EDE1");
  });

  it("halves saturation at most", () => {
    expect(TONE.mutedSaturation).toBeLessThanOrEqual(0.5);
  });
});

describe("Duotone LUT", () => {
  it("has 256 entries from the shadow to the highlight for each historic layer", () => {
    for (const layer of ["1951", "1924"] as const) {
      const lut = duotoneLut(layer);
      expect(lut).toHaveLength(256);
      expect(lut[0]).toEqual(hexToRgb("#2E241B"));
      expect(lut[255]).toEqual(hexToRgb("#F3EDE1"));
      // Monotonic in every channel.
      for (let i = 1; i < 256; i++) for (let c = 0; c < 3; c++) expect(lut[i][c]).toBeGreaterThanOrEqual(lut[i - 1][c]);
    }
  });

  it("clips at the layer levels and keeps the soft curve's end points", () => {
    const [black, white] = TONE.levels["1951"];
    expect(duotoneLut("1951")[black]).toEqual(hexToRgb(TONE.shadow));
    expect(duotoneLut("1951")[white]).toEqual(hexToRgb(TONE.highlight));
    expect(softCurve(0)).toBe(0);
    expect(softCurve(1)).toBe(1);
    expect(softCurve(0.5)).toBeCloseTo(0.5, 12);
  });

  it("depends only on the gray value of the source pixel", () => {
    expect(grayOf(0, 0, 0)).toBe(0);
    expect(grayOf(255, 255, 255)).toBe(255);
    expect(duotonePixel(200, 100, 50, "1951")).toEqual(duotoneLut("1951")[grayOf(200, 100, 50)]);
  });
});

describe("Muted_Tone", () => {
  it("keeps gray sources gray and at most halves a saturated source's saturation", () => {
    const [r, g, b] = mutedPixel(128, 128, 128);
    expect(r === g && g === b).toBe(true);
    const src = rgbToHsl(30, 140, 220)[1];
    const out = mutedPixel(30, 140, 220);
    expect(rgbToHsl(...out)[1]).toBeLessThanOrEqual(src / 2);
  });

  it("maps black and white into the shadow-to-highlight lightness range", () => {
    const lo = rgbToHsl(...hexToRgb(TONE.shadow))[2];
    const hi = rgbToHsl(...hexToRgb(TONE.highlight))[2];
    expect(rgbToHsl(...mutedPixel(0, 0, 0))[2]).toBeCloseTo(lo, 2);
    expect(rgbToHsl(...mutedPixel(255, 255, 255))[2]).toBeCloseTo(hi, 2);
  });
});

describe("toneVersion", () => {
  it("is 8 lowercase hex digits and stable across calls", () => {
    const v = toneVersion();
    expect(v).toMatch(/^[0-9a-f]{8}$/);
    expect(toneVersion()).toBe(v);
  });

  it("hashes the algorithm version, every TONE constant and the Upstream_Layer names", () => {
    const input = toneVersionInput();
    expect(input).toContain('"algorithm":1');
    expect(input).toContain(TONE.shadow);
    expect(input).toContain(TONE.highlight);
    expect(input).toContain('"softness":0.25');
    expect(input).toContain("photo%3A1951");
    expect(input).toContain("photo%3A2024");
  });
});

describe("toneTile", () => {
  it("tones a 256 x 256 gray JPEG into a Duotone JPEG within 45 KB, no metadata", async () => {
    const src = await sharp(rawImage(256, 256, (x, y) => [(x + y) >> 1, (x + y) >> 1, (x + y) >> 1]), {
      raw: { width: 256, height: 256, channels: 3 },
    })
      .greyscale()
      .jpeg({ quality: 90 })
      .toBuffer();
    const out = await toneTile(src, "1951");
    await expectTiledJpeg(out);
    // The toned pixels sit near the duotone line (JPEG noise aside): red above green above blue, like the ends.
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const mid = (128 * 256 + 128) * 3;
    expect(data[mid]).toBeGreaterThan(data[mid + 2]);
  });

  it("tones a colour JPEG with EXIF and ICC into a muted JPEG within 45 KB with neither", async () => {
    const src = await sharp(rawImage(256, 256, (x, y) => [x, y, 255 - x]), {
      raw: { width: 256, height: 256, channels: 3 },
    })
      .withMetadata({ exif: { IFD0: { Copyright: "upstream" } } })
      .withIccProfile("srgb")
      .jpeg({ quality: 90 })
      .toBuffer();
    const srcMeta = await sharp(src).metadata();
    expect(srcMeta.exif).toBeDefined();
    expect(srcMeta.icc).toBeDefined();
    await expectTiledJpeg(await toneTile(src, "today"));
    await expectTiledJpeg(await toneTile(src, "1924"));
  });

  it("steps quality down so a noisy tile still fits 45 KB", async () => {
    const rnd = lcg(7);
    const src = await sharp(rawImage(256, 256, () => [rnd(), rnd(), rnd()]), {
      raw: { width: 256, height: 256, channels: 3 },
    })
      .jpeg({ quality: 100 })
      .toBuffer();
    await expectTiledJpeg(await toneTile(src, "today"));
    await expectTiledJpeg(await toneTile(src, "1951"));
  });

  it("returns 256 x 256 for an input of another size", async () => {
    const src = await sharp(rawImage(64, 48, (x) => [x * 4, 100, 50]), { raw: { width: 64, height: 48, channels: 3 } })
      .jpeg()
      .toBuffer();
    await expectTiledJpeg(await toneTile(src, "1951"));
  });

  it("rejects bytes that are not an image", async () => {
    await expect(toneTile(new TextEncoder().encode("<html>no</html>"), "1951")).rejects.toThrow();
  });
});
