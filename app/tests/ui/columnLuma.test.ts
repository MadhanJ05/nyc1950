// Pure helpers of the Lamp_Vignette seam check in e2e/scenarios.spec.ts (Req 30.3).
import { describe, expect, it } from "vitest";
import { luma709, maxStep, pickColumn } from "../../e2e/columnLuma";

describe("columnLuma helpers", () => {
  it("converts with the Rec. 709 weights", () => {
    expect(luma709(255, 255, 255)).toBeCloseTo(255, 6);
    expect(luma709(14, 13, 11)).toBeCloseTo(13.3, 0);
  });

  it("finds a seam step and ignores a listed hairline", () => {
    const v = [13, 13, 14, 14, 20, 20, 20, 13];
    expect(maxStep(v)).toEqual({ step: 7, row: 6 });
    expect(maxStep(v, [4, 7]).step).toBe(1);
    expect(maxStep([13, 13, 20, 20, 20, 20], [2]).step).toBe(0);
    expect(maxStep([13, 14, 15, 16, 17]).step).toBe(1);
  });

  it("picks a free column nearest the lamp and none when every column is covered", () => {
    const x = pickColumn([{ left: 0, right: 600 }], 1440, 0.5, 900);
    expect(x).toBe(720);
    expect(pickColumn([{ left: 0, right: 1440 }], 1440, 0.5, 900)).toBeNull();
  });
});
