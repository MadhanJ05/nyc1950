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
  it("Home passes at perf 95, LCP 1.9 s", () => expect(v("home", 95, 1900)).toEqual([]));
  it("Home fails at perf 94", () => expect(v("home", 94, 1000).length).toBe(1));
  it("Home fails at LCP 2.0 s", () => expect(v("home", 100, 2000).length).toBe(1));
  it("Record passes at perf 90, LCP 3.9 s", () => expect(v("record", 90, 3900)).toEqual([]));
  it("Record fails at perf 89", () => expect(v("record", 89, 3000).length).toBe(1));
  it("Record fails at LCP 4.0 s", () => expect(v("record", 100, 4000).length).toBe(1));
  it("Record fails at accessibility 94", () => expect(v("record", 100, 3000, 0, 94).length).toBe(1));
  it("Record fails at CLS 0.05", () => expect(v("record", 100, 3000, 0.05).length).toBe(1));
});
