// Property 16: the Divider width is proportional and monotonic (nyc-map task 13.2; Requirement 21.8), and the keys.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clipInset, pctAt, stepDivider, thenWidth } from "@/lib/map/divider";

describe("Property 16: the Divider width is proportional and monotonic", () => {
  it("thenWidth is p% of the width, clamped, and grows with p", () => {
    fc.assert(
      fc.property(fc.double({ min: -50, max: 150, noNaN: true }), fc.double({ min: -50, max: 150, noNaN: true }), fc.integer({ min: 0, max: 4000 }), (a, b, w) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        expect(thenWidth(lo, w)).toBeLessThanOrEqual(thenWidth(hi, w) + 1e-9);
        const c = Math.max(0, Math.min(100, a));
        expect(thenWidth(a, w)).toBeCloseTo((c / 100) * w, 6);
        expect(thenWidth(a, w)).toBeGreaterThanOrEqual(0);
        expect(thenWidth(a, w)).toBeLessThanOrEqual(w + 1e-9);
      }),
      { numRuns: 300 },
    );
  });
  it("a drag at the Divider's own x gives back its place", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 100, noNaN: true }), fc.integer({ min: 0, max: 500 }), fc.integer({ min: 1, max: 3000 }), (p, left, w) => {
        expect(pctAt(left + thenWidth(p, w), left, w)).toBeCloseTo(p, 6);
      }),
      { numRuns: 300 },
    );
  });
});

describe("Divider keys and clip", () => {
  it("steps 2 and 10, Home 0, End 100, clamped; other keys do nothing", () => {
    expect(stepDivider(78, "ArrowRight")).toBe(80);
    expect(stepDivider(1, "ArrowLeft")).toBe(0);
    expect(stepDivider(95, "PageUp")).toBe(100);
    expect(stepDivider(50, "Home")).toBe(0);
    expect(stepDivider(50, "End")).toBe(100);
    expect(stepDivider(50, "a")).toBeNull();
  });
  it("clips the today map left of the Divider", () => {
    expect(clipInset(50, 424, 1016)).toBe("inset(0 0 0 932px)");
  });
});
