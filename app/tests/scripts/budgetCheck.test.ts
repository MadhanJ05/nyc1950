import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { isCountedChunk, noModuleScripts, overBudget, sumGzipBytes, uniqueChunks } from "../../scripts/budget-check.mjs";

// Budget_Check summing logic (Req 27.1, 27.2, 27.6). Offline: no build output needed.
describe("budget-check summing", () => {
  it("counts a chunk shared by several lists once, and normalises build paths", () => {
    const files = uniqueChunks([
      [".next/static/chunks/a.js", "/_next/static/chunks/b.js"],
      ["static/chunks/a.js", "static/chunks/c.js"],
    ]);
    expect(files).toEqual(["static/chunks/a.js", "static/chunks/b.js", "static/chunks/c.js"]);
  });

  it("excludes the Suggestion_Index data and non-script files", () => {
    expect(isCountedChunk("static/chunks/a.js")).toBe(true);
    expect(isCountedChunk("static/chunks/a.css")).toBe(false);
    expect(isCountedChunk("suggest/index.v1.json")).toBe(false);
    expect(isCountedChunk("static/suggest/x.js")).toBe(false);
  });

  it("sums gzip bytes over unique counted chunks only", () => {
    const sizes: Record<string, number> = { "static/chunks/a.js": 100, "static/chunks/b.js": 250 };
    const total = sumGzipBytes(
      [["static/chunks/a.js", "static/chunks/b.js"], ["static/chunks/a.js", "suggest/index.json"]],
      (f: string) => sizes[f],
    );
    expect(total).toBe(350);
  });

  it("excludes noModule scripts (never fetched by Chromium) and nothing else", () => {
    const html = '<script src="/_next/static/chunks/a.js" async=""></script><script src="/_next/static/chunks/poly.js" noModule=""></script>';
    const nomod = noModuleScripts(html);
    expect(nomod).toEqual(["/_next/static/chunks/poly.js"]);
    const sizes: Record<string, number> = { "static/chunks/a.js": 100, "static/chunks/poly.js": 400, "static/chunks/b.js": 50 };
    const lists = [["/_next/static/chunks/a.js", "/_next/static/chunks/poly.js", ".next/static/chunks/b.js"]];
    expect(sumGzipBytes(lists, (f: string) => sizes[f], nomod)).toBe(150);
    expect(sumGzipBytes(lists, (f: string) => sizes[f])).toBe(550);
  });

  it("fails strictly above the limit and passes at it", () => {
    expect(overBudget(170_000, 170)).toBe(false);
    expect(overBudget(170_001, 170)).toBe(true);
  });
});
