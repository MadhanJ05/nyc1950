import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { verdict } from "../../scripts/lighthouse-check.mjs";

const scores = (perf: number, a11y = 100, bp = 100, seo = 100) => ({
  performance: perf / 100,
  accessibility: a11y / 100,
  "best-practices": bp / 100,
  seo: seo / 100,
});
const v = (page: string, perf: number, lcpMs: number, cls = 0, a11y = 100): string[] =>
  verdict({ page, scores: scores(perf, a11y), lcpMs, cls });

describe("lighthouse-check verdict (Req 27.3, 27.4)", () => {
  it("Home passes at 100 in all four, LCP 1.19 s, CLS 0", () => expect(v("home", 100, 1190)).toEqual([]));
  it("Home fails at perf 99", () => expect(v("home", 99, 1000).length).toBe(1));
  it("Home fails at accessibility 99", () => expect(v("home", 100, 1000, 0, 99).length).toBe(1));
  it("Home fails at LCP 1.2 s", () => expect(v("home", 100, 1200).length).toBe(1));
  it("Home fails at any CLS above 0", () => {
    expect(v("home", 100, 1000, 0.001).length).toBe(1);
    expect(v("home", 100, 1000, 0.0001).length).toBe(1);
  });
  it("Record passes at perf 94, LCP 3.1 s", () => expect(v("record", 94, 3100)).toEqual([]));
  it("Record fails at perf 93", () => expect(v("record", 93, 2000).length).toBe(1));
  it("Record fails at LCP 3.2 s", () => expect(v("record", 100, 3200).length).toBe(1));
  it("Record fails at accessibility 94", () => expect(v("record", 100, 2000, 0, 94).length).toBe(1));
  it("Record fails at CLS 0.05", () => expect(v("record", 100, 2000, 0.05).length).toBe(2));
  // nyc-map Req 29.9, 29.10: CLS exactly 0 on the Map_Record and the Map_Exhibition.
  it("Record fails at any CLS above 0", () => expect(v("record", 100, 2000, 0.001).length).toBe(1));
  it("Exhibition passes at perf 90 with no LCP floor", () => expect(v("exhibition", 90, 9000)).toEqual([]));
  it("Exhibition fails at perf 89, accessibility 94 or any CLS", () => {
    expect(v("exhibition", 89, 2000).length).toBe(1);
    expect(v("exhibition", 100, 2000, 0, 94).length).toBe(1);
    expect(v("exhibition", 100, 2000, 0.001).length).toBe(1);
  });
});
