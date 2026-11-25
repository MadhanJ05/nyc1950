import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { copyData, DATA_FILES } from "../../scripts/copy-data.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const tmpBase = path.join(repoRoot, "tests", "results", "tmp");

function tempDir(prefix: string): string {
  mkdirSync(tmpBase, { recursive: true });
  return mkdtempSync(path.join(tmpBase, prefix));
}

describe("scaffold", () => {
  it("runs vitest", () => {
    expect(1 + 1).toBe(2);
  });

  it("copy-data copies the committed data files into a temp dir", () => {
    const dest = tempDir("copy-data-");
    const { copied } = copyData({ repoRoot, destDir: dest });
    for (const name of [
      "manhattan.geojson",
      "boston.geojson",
      "coverage.json",
    ]) {
      expect(readdirSync(dest)).toContain(name);
    }
    expect(copied.length).toBeGreaterThanOrEqual(3);
    expect(readFileSync(path.join(dest, "coverage.json"))).toEqual(
      readFileSync(path.join(repoRoot, "data", "ref", "coverage.json")),
    );
  });

  it("copy-data skips an absent optional file and fails on a missing required one", () => {
    const src = tempDir("copy-data-src-");
    const dest = tempDir("copy-data-dest-");
    mkdirSync(path.join(src, "data", "outlines"), { recursive: true });
    mkdirSync(path.join(src, "data", "ref"), { recursive: true });
    mkdirSync(path.join(src, "docs", "content"), { recursive: true });
    mkdirSync(path.join(src, "tests", "baselines"), { recursive: true });
    const files = DATA_FILES.filter((f: { required: boolean }) => f.required);
    expect(() => copyData({ repoRoot: src, destDir: dest, files })).toThrow(/required file missing/);

    for (const f of files) writeFileSync(path.join(src, f.src), "{}\n");
    const optional = { src: "data/ref/manhattan_block_rule.json", required: false };
    const result = copyData({ repoRoot: src, destDir: dest, files: [...files, optional] });
    expect(result.skipped).toEqual([optional.src]);
    expect(result.copied).toHaveLength(files.length);
  });
});
