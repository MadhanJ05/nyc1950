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
  noDataMask,
  noDataPixel,
  rgbToHsl,
  softCurve,
  TONE,
  toneTile,
  toneRaw,
  toneTileRaw,
  toneVersion,
  toneVersionInput,
  type Rgb,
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

describe("Muted_Tone hue (Tone_Version 2)", () => {
  /** Signed shortest hue distance in degrees. */
  const hueOff = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180;

  it("keeps blue and cyan shadows warm: no violet or green", () => {
    // Typical shadow colours of the 2024 aerial: deep blue, navy, teal, cyan-gray, and a saturated green.
    for (const src of [
      [20, 30, 70],
      [35, 40, 90],
      [20, 60, 70],
      [60, 80, 90],
      [30, 90, 40],
      [90, 40, 120],
    ] as Rgb[]) {
      const out = mutedPixel(...src);
      const [h, s] = rgbToHsl(...out);
      if (s === 0) continue; // neutral is warm enough
      expect(Math.abs(hueOff(h, TONE.warmHueDeg)), `${src} -> ${out} hue ${h.toFixed(1)}`).toBeLessThanOrEqual(31);
    }
  });

  it("is continuous across the hue opposite the warm hue", () => {
    const anti = (TONE.warmHueDeg + 180) % 360; // 214
    // Two source pixels either side of the anti-warm hue give near-identical outputs (the old rotation split them
    // to opposite sides of the wheel).
    expect(rgbToHsl(40, 85, 150)[0]).toBeGreaterThan(anti); // about 215.5
    expect(rgbToHsl(40, 88, 150)[0]).toBeLessThan(anti); // about 213.8
    const a = mutedPixel(40, 85, 150);
    const b = mutedPixel(40, 88, 150);
    expect(Math.abs(hueOff(rgbToHsl(...a)[0], rgbToHsl(...b)[0]))).toBeLessThan(5);
  });
});

/** Raw 256 x 256 RGB tile as a Uint8Array. */
const rawTile = (f: (x: number, y: number) => [number, number, number]) => new Uint8Array(rawImage(256, 256, f));

/** A photo-like tile: city-block texture with bright roofs and dark shadows, plus bright streets reaching the edge. */
function photoLike(x: number, y: number): [number, number, number] {
  const rnd = ((Math.imul(x * 73856093 ^ y * 19349663, 2654435761) >>> 0) % 41) - 20;
  if (x % 40 < 6 || y % 52 < 5) return [228 + (rnd >> 3), 228 + (rnd >> 3), 226 + (rnd >> 3)]; // bright streets
  const block = ((x >> 3) + (y >> 3)) % 3 === 0 ? 210 : 95; // roofs and shadows
  const v = Math.max(0, Math.min(255, block + rnd));
  return [v, v, v];
}

describe("No_Data (blank unphotographed areas, Tone_Version 2)", () => {
  const ink = hexToRgb(TONE.noData.ink);
  const isInkGrain = (p: ArrayLike<number>) => [0, 1, 2].every((c) => Math.abs(p[c] - ink[c]) <= TONE.noData.grain);

  it("tones a blank near-white tile to --ink with grain on both historic layers", () => {
    // The 1951 survey's blank areas are 236-255 with a little JPEG noise; 1924's are 205-240 with scan noise.
    const blank1951 = rawTile((x, y) => {
      const v = 252 + ((x * 7 + y * 13) % 4);
      return [v, v, Math.min(255, v + 1)];
    });
    const blank1924 = rawTile((x, y) => {
      const v = 222 + ((x * 5 + y * 11) % 7) - 3 + (x > 128 ? 6 : 0); // a scan-band step at x = 128
      return [v, v, v];
    });
    for (const [layer, tile] of [["1951", blank1951], ["1924", blank1924]] as const) {
      const mask = noDataMask(tile, 256, 256, layer);
      expect(mask.every((m) => m === 1), layer).toBe(true);
      const out = toneTileRaw(tile, 256, 256, layer);
      // Every pixel is checked; one assertion on the list of failing pixels keeps this cheap (65,536 `expect`
      // calls per layer cost about 0.7 s).
      const values = new Set<number>();
      const notInk: number[] = [];
      for (let p = 0; p < 256 * 256; p++) {
        if (!isInkGrain(out.subarray(p * 3, p * 3 + 3))) notInk.push(p);
        values.add(out[p * 3]);
      }
      expect(notInk.slice(0, 10), `${layer}: ${notInk.length} pixels not --ink with grain`).toEqual([]);
      expect(values.size, "grain present").toBeGreaterThan(1);
    }
  });

  it("leaves a photo-like tile (bright roofs and streets to the edge) entirely photo", () => {
    const tile = rawTile(photoLike);
    for (const layer of ["1951", "1924"] as const) {
      expect(noDataMask(tile, 256, 256, layer).some((m) => m === 1), layer).toBe(false);
      // Byte comparison, then the first differing byte if any (`toEqual` on 196,608 bytes costs about 0.4 s).
      const got = Buffer.from(toneTileRaw(tile, 256, 256, layer));
      const want = Buffer.from(toneRaw(tile, layer));
      const diff = got.equals(want) ? -1 : got.findIndex((b, i) => b !== want[i]);
      expect(diff, `${layer}: first byte that differs from the photo tone`).toBe(-1);
      expect(got.length).toBe(want.length);
    }
  });

  it("inks the blank part of a half-blank tile and keeps the photo part, with no bright fringe at the boundary", () => {
    const tile = rawTile((x, y) => (x < 100 ? [253, 253, 253] : photoLike(x, y)));
    const mask = noDataMask(tile, 256, 256, "1951");
    for (let y = 0; y < 256; y += 17) {
      expect(mask[y * 256 + 10]).toBe(1);
      expect(mask[y * 256 + 99]).toBe(1);
      expect(mask[y * 256 + 180]).toBe(0);
    }
  });

  it("keeps an enclosed bright flat area (a gas-holder roof) as photo", () => {
    const tile = rawTile((x, y) => ((x - 128) ** 2 + (y - 128) ** 2 < 50 ** 2 ? [255, 255, 255] : photoLike(x, y)));
    expect(noDataMask(tile, 256, 256, "1951").some((m) => m === 1)).toBe(false);
  });

  it("never marks the today layer (its Muted_Tone applies to every pixel)", () => {
    const blank = rawTile(() => [255, 255, 255]);
    expect(noDataMask(blank, 256, 256, "today").every((m) => m === 0)).toBe(true);
  });

  it("draws the grain from the pixel position only, so tiles are byte-identical across runs", () => {
    expect(noDataPixel(17, 200)).toEqual(noDataPixel(17, 200));
    for (let i = 0; i < 500; i++) expect(isInkGrain(noDataPixel(i, (i * 31) % 256))).toBe(true);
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
    expect(input).toContain('"algorithm":2');
    expect(input).toContain(TONE.shadow);
    expect(input).toContain(TONE.highlight);
    expect(input).toContain('"softness":0.15');
    expect(input).toContain('"gamma":');
    expect(input).toContain('"noData":');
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
