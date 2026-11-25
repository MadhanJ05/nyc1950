// Leftover-directory check (experience 11.19; Req 34.2, 34.3). It is the only file of the vitest project "last", which
// starts after every other file has finished (vitest.config.ts). It fails the suite when any directory remains under
// tests/results/tmp/ that this run created, whatever its name. Entries that existed when the run started (written by earlier
// runs or by other scripts) are not this run's; scripts/e2e.sh repeats the check for its own run.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject, it } from "vitest";
import { TMP_ROOT } from "./ui/tmpDir";

/** Directories of `root` that are not in `before`. */
export function leftovers(root: string, before: readonly string[]): string[] {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const old = new Set(before);
  return names.filter((n) => !old.has(n) && statSync(join(root, n)).isDirectory()).sort();
}

describe("temporary directories", () => {
  it("leaves no directory created by this run under tests/results/tmp/", () => {
    expect(leftovers(TMP_ROOT, inject("tmpBefore"))).toEqual([]);
  });

  it("finds a planted directory with any prefix, and not one that was there before", () => {
    const root = mkdtempSync(join(TMP_ROOT, "leftovers-selftest-"));
    try {
      mkdirSync(join(root, "ds-planted-x"));
      mkdirSync(join(root, "unrelated-x"));
      expect(leftovers(root, ["unrelated-x"])).toEqual(["ds-planted-x"]);
      expect(leftovers(root, ["unrelated-x", "ds-planted-x"])).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
