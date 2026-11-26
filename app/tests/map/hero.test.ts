// Hero_Image files and geometry (nyc-map task 4.7; Req 29.1).
// Reads the committed files in app/public/map-hero/ (never rebuilds them) and checks the pure geometry of
// src/lib/map/hero.ts. The determinism test, which runs the builder core, is tests/scripts/buildHero.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { homePadding, VIEWPORTS, type ViewportClass } from "../../src/lib/map/camera";
import { HERO_IMAGES, heroCentreFraction, heroCentrePx, heroFileName, heroScale, type HeroFormat } from "../../src/lib/map/hero";

const HERO_DIR = path.resolve(__dirname, "../../public/map-hero");
const CLASSES: ViewportClass[] = ["desktop", "mobile"];
const FORMATS: HeroFormat[] = ["avif", "webp"];
const KB = 1024;

describe("committed Hero_Image files", () => {
  it("are listed with the sizes and caps of Req 29.1", () => {
    expect(HERO_IMAGES.desktop).toMatchObject({ width: 1600, height: 1000, maxBytes: { avif: 70 * KB, webp: 110 * KB } });
    expect(HERO_IMAGES.mobile).toMatchObject({ width: 780, height: 1688, maxBytes: { avif: 45 * KB, webp: 70 * KB } });
  });

  for (const c of CLASSES) {
    for (const f of FORMATS) {
      it(`${heroFileName(c, f)} has the right format, dimensions and size`, async () => {
        const bytes = readFileSync(path.join(HERO_DIR, heroFileName(c, f)));
        expect(bytes.length).toBeGreaterThan(0);
        expect(bytes.length).toBeLessThanOrEqual(HERO_IMAGES[c].maxBytes[f]);
        const meta = await sharp(bytes).metadata();
        // sharp reports AVIF as "heif" with the av1 compression.
        if (f === "avif") {
          expect(meta.format).toBe("heif");
          expect(meta.compression).toBe("av1");
        } else {
          expect(meta.format).toBe("webp");
        }
        expect([meta.width, meta.height]).toEqual([HERO_IMAGES[c].width, HERO_IMAGES[c].height]);
        expect(meta.channels).toBe(3); // no alpha
      });
    }
  }
});

describe("Hero_Image geometry", () => {
  it("heroScale is image px per CSS px of the reference Viewport, the same on both axes", () => {
    for (const c of CLASSES) {
      const k = heroScale(c);
      expect(k * VIEWPORTS[c].width).toBeCloseTo(HERO_IMAGES[c].width, 9);
      expect(k * VIEWPORTS[c].height).toBeCloseTo(HERO_IMAGES[c].height, 9);
    }
    expect(heroScale("desktop")).toBeCloseTo(10 / 9, 12);
    expect(heroScale("mobile")).toBe(2);
  });

  it("heroCentrePx is the centre of the padded visible area, scaled to the image", () => {
    for (const c of CLASSES) {
      const v = VIEWPORTS[c];
      const p = homePadding(v);
      const k = heroScale(c);
      const [x, y] = heroCentrePx(c);
      // Within a hundredth of an image px: the committed Home_Camera is rounded to 6 decimals.
      expect(Math.abs(x - ((p.left + v.width - p.right) / 2) * k)).toBeLessThan(0.01);
      expect(Math.abs(y - ((p.top + v.height - p.bottom) / 2) * k)).toBeLessThan(0.01);
    }
    // The values the Hero_Builder reported (task 4.6).
    const [dx, dy] = heroCentrePx("desktop");
    expect(dx).toBeCloseTo(1035.6, 1);
    expect(dy).toBeCloseTo(500, 1);
    const [mx, my] = heroCentrePx("mobile");
    expect(mx).toBeCloseTo(390, 1);
    expect(my).toBeCloseTo(784, 1);
  });

  it("heroCentreFraction is heroCentrePx over the image size", () => {
    for (const c of CLASSES) {
      const [x, y] = heroCentrePx(c);
      const [fx, fy] = heroCentreFraction(c);
      expect(fx).toBeCloseTo(x / HERO_IMAGES[c].width, 12);
      expect(fy).toBeCloseTo(y / HERO_IMAGES[c].height, 12);
      expect(fx).toBeGreaterThan(0);
      expect(fx).toBeLessThan(1);
      expect(fy).toBeGreaterThan(0);
      expect(fy).toBeLessThan(1);
    }
    // 64.72% / 50% (desktop) and 50% / 46.45% (mobile), to a hundredth of a percent.
    const pct = (c: ViewportClass) => heroCentreFraction(c).map((f) => f * 100);
    const [dfx, dfy] = pct("desktop");
    expect(Math.abs(dfx - 64.72)).toBeLessThan(0.01);
    expect(Math.abs(dfy - 50)).toBeLessThan(0.01);
    const [mfx, mfy] = pct("mobile");
    expect(Math.abs(mfx - 50)).toBeLessThan(0.01);
    expect(Math.abs(mfy - 46.45)).toBeLessThan(0.01);
  });
});
