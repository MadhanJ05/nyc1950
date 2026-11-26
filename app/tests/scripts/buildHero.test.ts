// Hero_Builder determinism (nyc-map task 4.7; Req 29.1, 29.2). Offline: reads only the committed Fixture_Tile_Set
// through `fixtureTileSource()` (manifest-checked), makes no network request and writes no file.
//
// The committed files in app/public/map-hero/ are the first run (`hero:build`, its own process). This file is the
// second run: it renders each frame again from a fresh tile source under a different process-wide sharp thread count,
// and proves that the quality the builder's search finds is COMMITTED_QUALITY, without repeating the whole search:
// - the encoding at q is the committed file byte for byte, and within its cap;
// - the encoding at q + 1 is over the cap (or q is the top of the range).
// The search assumes size grows with quality, and under that assumption these two facts are exactly "q is the highest
// fitting quality", which is what `encodeWithinCap` returns. Its search logic is tested on a small synthetic frame.
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import {
  COMMITTED_QUALITY,
  encode,
  encodeWithinCap,
  ENCODER_THREADS,
  fixtureTileSource,
  HeroBuildError,
  type HeroFrame,
  OUT_DIR,
  QUALITY_RANGE,
  renderHeroFrame,
} from "../../scripts/build-hero";
import { HERO_IMAGES, heroFileName, type HeroFormat } from "../../src/lib/map/hero";
import type { ViewportClass } from "../../src/lib/map/camera";

const NAMES = ["hero-desktop.avif", "hero-desktop.webp", "hero-mobile.avif", "hero-mobile.webp"];
const FILES = (["desktop", "mobile"] as const).flatMap((viewport) =>
  (["avif", "webp"] as const).map((format) => ({ viewport, format, name: heroFileName(viewport, format) })),
);

interface Encoded {
  name: string;
  quality: number;
  cap: number;
  atQ: Buffer;
  /** null when q is the top of the format's quality range. */
  atNext: Buffer | null;
}

const frames = new Map<ViewportClass, HeroFrame>();
const encoded: Encoded[] = [];
let other = 0;
let concurrencyAfter = 0;

beforeAll(async () => {
  // The AVIF bytes depend on the thread count, so the builder must pin its own (ENCODER_THREADS) rather than follow
  // the process setting: this run uses a different one from the committed build.
  const previous = sharp.concurrency();
  other = (ENCODER_THREADS as number) === 1 ? 2 : 1;
  sharp.concurrency(other);
  try {
    const source = fixtureTileSource();
    for (const c of ["desktop", "mobile"] as const) frames.set(c, await renderHeroFrame(c, source));
    for (const f of FILES) {
      const frame = frames.get(f.viewport)!;
      const quality = COMMITTED_QUALITY[f.name];
      const atQ = await encode(frame, f.format, quality);
      const atNext = quality < QUALITY_RANGE[f.format].max ? await encode(frame, f.format, quality + 1) : null;
      encoded.push({ name: f.name, quality, cap: HERO_IMAGES[f.viewport].maxBytes[f.format], atQ, atNext });
    }
    concurrencyAfter = sharp.concurrency(); // encode restores the process setting
  } finally {
    sharp.concurrency(previous);
  }
}, 120_000);

describe("Hero_Builder core", () => {
  it("records a quality in range for each of the four Hero_Image files", () => {
    expect(Object.keys(COMMITTED_QUALITY).sort()).toEqual(NAMES);
    for (const f of FILES) {
      const q = COMMITTED_QUALITY[f.name];
      expect(Number.isInteger(q), f.name).toBe(true);
      expect(q, f.name).toBeGreaterThanOrEqual(QUALITY_RANGE[f.format].min);
      expect(q, f.name).toBeLessThanOrEqual(QUALITY_RANGE[f.format].max);
    }
  });

  it("renders frames at the Hero_Image sizes", () => {
    for (const [c, fr] of frames) {
      expect([fr.width, fr.height]).toEqual([HERO_IMAGES[c].width, HERO_IMAGES[c].height]);
      expect(fr.rgb.length).toBe(fr.width * fr.height * 3);
    }
  });

  it("gives the committed files in app/public/map-hero/ byte for byte on a second run, at another thread setting (Req 29.2)", () => {
    expect(concurrencyAfter).toBe(other);
    for (const e of encoded) {
      const committed = readFileSync(path.join(OUT_DIR, e.name));
      expect(e.atQ.length, e.name).toBe(committed.length);
      expect(e.atQ.equals(committed), `${e.name} at q${e.quality} differs from the committed file`).toBe(true);
    }
  });

  it("uses the highest quality within each cap (Req 29.1)", () => {
    for (const e of encoded) {
      expect(e.atQ.length, `${e.name} at q${e.quality}`).toBeLessThanOrEqual(e.cap);
      if (e.atNext !== null) {
        expect(e.atNext.length, `${e.name} at q${e.quality + 1} fits its cap, so q${e.quality} is not the search's answer`).toBeGreaterThan(e.cap);
      }
    }
  });
});

describe("encodeWithinCap", () => {
  // A small deterministic frame: a gradient with seeded noise, so size varies with quality.
  const W = 48;
  const H = 48;
  const rgb = Buffer.alloc(W * H * 3);
  let s = 12345;
  for (let i = 0; i < rgb.length; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    rgb[i] = (((i / 3) % W) * 4 + (s >>> 24) / 2) & 255;
  }
  const frame: HeroFrame = {
    viewport: "desktop",
    width: W,
    height: H,
    rgb,
    level: 13,
    tiles: 1,
    inkTiles: 0,
    inkFraction: 0,
    sourcePerOutput: 1,
  };

  for (const format of ["avif", "webp"] as HeroFormat[]) {
    const { min, max } = QUALITY_RANGE[format];

    it(`${format}: returns a fitting quality whose next quality does not fit, with its encoding`, async () => {
      const cap = (await encode(frame, format, (min + max) >> 1)).length;
      const r = await encodeWithinCap(frame, format, cap);
      expect(r.quality).toBeGreaterThanOrEqual(min);
      expect(r.quality).toBeLessThanOrEqual(max);
      expect(r.bytes.length).toBeLessThanOrEqual(cap);
      expect(r.bytes.equals(await encode(frame, format, r.quality))).toBe(true);
      if (r.quality < max) expect((await encode(frame, format, r.quality + 1)).length).toBeGreaterThan(cap);
    });

    it(`${format}: returns the top of the range when everything fits`, async () => {
      const r = await encodeWithinCap(frame, format, 1 << 30);
      expect(r.quality).toBe(max);
      expect(r.bytes.equals(await encode(frame, format, max))).toBe(true);
    });

    it(`${format}: fails with a clear message when the minimum quality is over the cap`, async () => {
      const floor = (await encode(frame, format, min)).length;
      await expect(encodeWithinCap(frame, format, floor - 1)).rejects.toThrow(HeroBuildError);
      await expect(encodeWithinCap(frame, format, floor - 1)).rejects.toThrow(/minimum quality .*nothing written/);
      const atFloor = await encodeWithinCap(frame, format, floor);
      expect(atFloor.bytes.length).toBeLessThanOrEqual(floor);
    });
  }
});
