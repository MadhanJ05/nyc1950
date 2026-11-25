// Leftover-directory check (experience 11.19; Req 34.2, 34.3). It is the only file of the vitest project "last", which
// starts after every other file has finished (vitest.config.ts). It fails the suite when a directory with one of the six
// prefixes of Req 34.1 that this run created remains under tests/results/tmp/. Directories older than the run (left by
// earlier runs, before the tests cleaned up after themselves) are not this run's; scripts/e2e.sh repeats the glob.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject, it } from "vitest";
import { TMP_ROOT, TRACKED_PREFIXES } from "./ui/tmpDir";

/** Directories of `root` whose name starts with one of `prefixes`. */
export function leftovers(root: string, prefixes: readonly string[], since = 0): string[] {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names.filter((n) => prefixes.some((p) => n.startsWith(p)) && statSync(join(root, n)).isDirectory() && statSync(join(root, n)).mtimeMs >= since).sort();
}

describe("temporary directories", () => {
  it("leaves none of the six tracked prefixes under tests/results/tmp/", () => {
    expect(leftovers(TMP_ROOT, TRACKED_PREFIXES, inject("runStart"))).toEqual([]);
  });

  it("finds a planted directory with a tracked prefix, and only that", () => {
    const root = mkdtempSync(join(TMP_ROOT, "leftovers-selftest-"));
    try {
      mkdirSync(join(root, "ds-planted-x"));
      mkdirSync(join(root, "unrelated-x"));
      expect(leftovers(root, TRACKED_PREFIXES)).toEqual(["ds-planted-x"]);
      expect(leftovers(root, TRACKED_PREFIXES, Date.now() + 60_000)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
