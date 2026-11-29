// Tone_Map example tests (nyc-map tasks 3.5 and 6A.5; Req 9.1, 9.9, 9.10, 56, 57.2).
// Properties 6, 9, 35, 36 and the restated 8 live in their own files. Synthetic in-memory images only.
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { loadColourMasks } from "../../src/lib/tiles/masks";
import {
  colourPixel,
  grayOf,
  hexToRgb,
  lightGradePixel,
  lightnessOf,
  keepLandPhotographed,
  noDataMask,
  noDataPixel,
  originalGray,
  rampAt,
  rgbToHsl,
  TONE,
  toneTile,
  toneRaw,
  toneTileRaw,
  toneVersion,
  toneVersionInput,
  type Rgb,
} from "@/lib/tiles/tone";

const STEERING = path.join(import.meta.dirname, "..", "..", "..", ".kiro", "steering", "design-system.md");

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

describe("TONE ramps (Req 56.2)", () => {
  it("are the steering's colour photo ramps, stop for stop", () => {
    const md = readFileSync(STEERING, "utf8");
    const row = (label: string): string[] => {
      const m = md.match(new RegExp(`\\| ${label} \\| ([^|]+) \\|`));
      if (!m) throw new Error(`no ${label} row in the steering`);
      return m[1].split("·").map((x) => x.trim().toUpperCase());
    };
    expect([...TONE.ramps.stone]).toEqual(row("built, stone"));
    expect([...TONE.ramps.brick]).toEqual(row("built, brick"));
    expect([...TONE.ramps.street]).toEqual(row("street"));
    expect([...TONE.ramps.park]).toEqual(row("park"));
    expect([...TONE.ramps.water]).toEqual(row("water"));
  });

  it("interpolate evenly between stops and keep their ends", () => {
    const stops = TONE.ramps.water.map(hexToRgb);
    expect(rampAt(stops, 0)).toEqual(stops[0]);
    expect(rampAt(stops, 1)).toEqual(stops[stops.length - 1]);
    const mid = rampAt(stops, 1 / 3);
    stops[1].forEach((v, c) => expect(mid[c]).toBeCloseTo(v, 6));
  });
});

describe("Colour_Tone (Req 56.2, 56.5)", () => {
  it("colours by class from the pixel's own lightness: water blue, park green, built warm", () => {
    const [r, g, b] = [128, 128, 128];
    const water = colourPixel(r, g, b, "1951", 1, 0, 0);
    const park = colourPixel(r, g, b, "1951", 0, 1, 0);
    const built = colourPixel(r, g, b, "1951");
    expect(water[2]).toBeGreaterThan(water[0]); // blue over red
    expect(park[1]).toBeGreaterThan(park[0]); // green over red
    expect(built[0]).toBeGreaterThanOrEqual(built[2]); // warm: red at least blue
  });

  it("is darker for a darker source pixel in every class (lightness from the photo)", () => {
    for (const cov of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) {
      const dark = colourPixel(40, 40, 40, "1951", ...cov);
      const light = colourPixel(200, 200, 200, "1951", ...cov);
      expect(dark.reduce((a, v) => a + v, 0), JSON.stringify(cov)).toBeLessThan(light.reduce((a, v) => a + v, 0));
    }
  });

  it("calms water: its lightness range is narrower than built's", () => {
    const span = (cov: [number, number, number]) => {
      const lo = colourPixel(10, 10, 10, "1951", ...cov).reduce((a, v) => a + v, 0);
      const hi = colourPixel(245, 245, 245, "1951", ...cov).reduce((a, v) => a + v, 0);
      return hi - lo;
    };
    expect(span([1, 0, 0])).toBeLessThan(span([0, 0, 0]));
  });

  it("draws a street at 55 % and never over water", () => {
    const base = colourPixel(128, 128, 128, "1951");
    const street = colourPixel(128, 128, 128, "1951", 0, 0, 1);
    expect(street).not.toEqual(base);
    expect(colourPixel(128, 128, 128, "1951", 1, 0, 1)).toEqual(colourPixel(128, 128, 128, "1951", 1, 0, 0));
  });

  it("depends on the gray value only, through the fixed levels", () => {
    expect(colourPixel(200, 100, 50, "1924")).toEqual(colourPixel(grayOf(200, 100, 50), grayOf(200, 100, 50), grayOf(200, 100, 50), "1924"));
    expect(lightnessOf(0, "1951")).toBe(0);
    expect(lightnessOf(255, "1951")).toBe(1);
  });
});

describe("Light_Grade and Original_View (Req 56.10, 57.2)", () => {
  it("keeps today's hue and lowers its saturation", () => {
    const src: Rgb = [40, 90, 200];
    const out = lightGradePixel(...src);
    const [h0, s0] = rgbToHsl(...src);
    const [h1, s1] = rgbToHsl(...out);
    expect(Math.abs(h1 - h0)).toBeLessThanOrEqual(2);
    expect(s1).toBeLessThanOrEqual(s0);
    expect(lightGradePixel(128, 128, 128)).toEqual([...lightGradePixel(128, 128, 128)].fill(lightGradePixel(128, 128, 128)[0]));
  });

  it("shows the original as the gray value through the levels only", () => {
    const [lo, hi] = TONE.levels["1951"];
    expect(originalGray(lo, lo, lo, "1951")).toBe(0);
    expect(originalGray(hi, hi, hi, "1951")).toBe(255);
    expect(originalGray(200, 100, 50, "1951")).toBe(originalGray(grayOf(200, 100, 50), grayOf(200, 100, 50), grayOf(200, 100, 50), "1951"));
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

  // nyc-map task 20 (Req 9.10 as amended 29 Nov 2026): a flat bright roof cut by a tile edge passed the pixel test and
  // was drawn as ink; the survey photographed all of Manhattan, so the Land_Mask clears No_Data there.
  it("keeps a blank-looking area on Manhattan land as photo, and leaves it ink off the island or with no address", () => {
    loadColourMasks(path.join(import.meta.dirname, "..", "..", "..", "data", "ref", "colour_masks.json"));
    const blank = new Uint8Array(256 * 256).fill(1);
    // 17/38612/49244 lies wholly on East Harlem land (two bright roofs there were inked before the fix).
    const onLand = blank.slice();
    keepLandPhotographed(onLand, { z: 17, x: 38612, y: 49244 }, 256, 256);
    expect(onLand.every((m) => m === 0)).toBe(true);
    // 14/4822/6155 is New Jersey, unphotographed in 1951: unchanged.
    const offIsland = blank.slice();
    keepLandPhotographed(offIsland, { z: 14, x: 4822, y: 6155 }, 256, 256);
    expect(offIsland.every((m) => m === 1)).toBe(true);
    // No address (the Hero_Builder's synthetic inputs, tests): the mask is kept as it is.
    const noAddr = blank.slice();
    keepLandPhotographed(noAddr, undefined, 256, 256);
    expect(noAddr.every((m) => m === 1)).toBe(true);
  });

  it("never marks the today layer (its Light_Grade applies to every pixel)", () => {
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

  it("hashes the algorithm version, every TONE constant, the Upstream_Layer names and the Colour_Mask_Data", () => {
    const input = toneVersionInput();
    expect(input).toContain('"algorithm":4');
    expect(input).toContain(TONE.ramps.water[0]);
    expect(input).toContain('"masks":');
    expect(toneVersionInput("aaaaaaaa")).not.toBe(toneVersionInput("bbbbbbbb"));
    expect(input).toContain('"softness":0.15');
    expect(input).toContain('"gamma":');
    expect(input).toContain('"noData":');
    expect(input).toContain("photo%3A1951");
    expect(input).toContain("photo%3A2024");
  });
});

describe("toneTile", () => {
  it("tones a 256 x 256 gray JPEG into a colour JPEG within 45 KB, no metadata", async () => {
    const src = await sharp(rawImage(256, 256, (x, y) => [(x + y) >> 1, (x + y) >> 1, (x + y) >> 1]), {
      raw: { width: 256, height: 256, channels: 3 },
    })
      .greyscale()
      .jpeg({ quality: 90 })
      .toBuffer();
    const out = await toneTile(src, "1951");
    await expectTiledJpeg(out);
    // With no address there are no Class_Masks: built colour, warm (red at least blue), JPEG noise aside.
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const mid = (128 * 256 + 128) * 3;
    expect(data[mid] + 2).toBeGreaterThanOrEqual(data[mid + 2]);
  });

  it("serves the Original_View as a single-channel JPEG within 45 KB", async () => {
    const src = await sharp(rawImage(256, 256, (x) => [x, 120, 255 - x]), { raw: { width: 256, height: 256, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
    const out = await toneTile(src, "1951", undefined, "original");
    expect(out.length).toBeLessThanOrEqual(45 * 1024);
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height, meta.channels]).toEqual(["jpeg", 256, 256, 1]);
  });

  it("tones a colour JPEG with EXIF and ICC into a graded JPEG within 45 KB with neither", async () => {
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
