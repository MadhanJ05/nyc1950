// Property 17: The Hero_Image and the live map align (nyc-map task 17.2; Validates: Requirements 29.4).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DESKTOP_MIN_WIDTH, HERO_REFERENCE_POINTS, VIEWPORTS } from "@/lib/map/camera";
import { heroOffsetPx, heroScreenPx, liveScreenPx } from "@/lib/map/heroAlign";

describe("Property 17: the Hero_Image and the live map align", () => {
  it("draws both reference points within 2 px at generated viewport sizes on both sides of the breakpoint", () => {
    const mobile = fc.record({ width: fc.integer({ min: 320, max: DESKTOP_MIN_WIDTH - 1 }), height: fc.integer({ min: 560, max: 1100 }) });
    const desktop = fc.record({ width: fc.integer({ min: DESKTOP_MIN_WIDTH, max: 2560 }), height: fc.integer({ min: 600, max: 1600 }) });
    fc.assert(
      fc.property(fc.oneof(mobile, desktop), (v) => {
        for (const p of HERO_REFERENCE_POINTS) expect(heroOffsetPx(v, p), `${v.width}x${v.height} at ${p}`).toBeLessThanOrEqual(2);
      }),
      { numRuns: 300 },
    );
  });

  it("puts the reference points inside the frame at both reference Viewports", () => {
    for (const v of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
      for (const p of HERO_REFERENCE_POINTS) {
        const [x, y] = liveScreenPx(v, p);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(v.width);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(v.height);
        const [hx, hy] = heroScreenPx(v, p);
        expect(Math.abs(hx - x) + Math.abs(hy - y)).toBeLessThan(1e-6);
      }
    }
  });
});
