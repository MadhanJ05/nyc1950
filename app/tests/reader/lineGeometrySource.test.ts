// Source test (page-reader task 24.10, Req 19.1): a line's position comes from lineGeometry.ts and from nothing else.
// Reads source files only: no network, no model call.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const READER_DIR = fileURLToPath(new URL("../../src/lib/reader/", import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx|json)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** The calibrated numbers, the old fixed-formula row percentages and the removed names. */
const FORBIDDEN: [string, RegExp][] = [
  ["calibrated line 1 centre 28.5", /(?<![\d.])28\.5(?![\d])/],
  ["calibrated pitch 1.283", /(?<![\d.])1\.283(?![\d])/],
  ["old row percentage 17 %", /(?<![\d.])17\s*%/],
  ["old row percentage 69 %", /(?<![\d.])69\s*%/],
  ["old constant ROWS_TOP_PCT", /\bROWS_TOP_PCT\b/],
  ["old constant ROWS_BOTTOM_PCT", /\bROWS_BOTTOM_PCT\b/],
  ["old constant X_LEFT_PCT", /\bX_LEFT_PCT\b/],
  ["old constant X_RIGHT_PCT", /\bX_RIGHT_PCT\b/],
  ["old constant MARGIN_PITCHES", /\bMARGIN_PITCHES\b/],
  ["old function lineCropBox", /\blineCropBox\b/],
];

describe("no fixed line formula outside lineGeometry.ts (Req 19.1)", () => {
  const files = sourceFiles(READER_DIR);

  it("scans the reader source files", () => {
    const names = files.map((f) => path.basename(f));
    expect(names).toContain("lineGeometry.ts");
    expect(names).toContain("evidence.ts");
    expect(names).toContain("handlers.ts");
  });

  it("holds no calibrated constant, old row percentage or removed name in any other file", () => {
    const hits: string[] = [];
    for (const f of files) {
      if (path.basename(f) === "lineGeometry.ts") continue;
      const text = readFileSync(f, "utf8");
      for (const [what, re] of FORBIDDEN) {
        if (re.test(text)) hits.push(`${path.relative(READER_DIR, f)}: ${what}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("lineGeometry.ts does hold the calibrated constants (the check is not vacuous)", () => {
    const text = readFileSync(path.join(READER_DIR, "lineGeometry.ts"), "utf8");
    expect(FORBIDDEN[0][1].test(text)).toBe(true);
    expect(FORBIDDEN[1][1].test(text)).toBe(true);
  });
});
