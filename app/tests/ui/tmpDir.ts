// Temporary directories of the Component_Tests (Req 34.1). `makeTmpDir(prefix)` creates a directory under
// tests/results/tmp/ and removes it in `afterEach`, also when the test failed. Importing this file registers the cleanup hook
// for the importing test file; call `makeTmpDir` from a test or from `beforeEach`, not from `beforeAll`.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";

export const TMP_ROOT = join(__dirname, "..", "..", "..", "tests", "results", "tmp");

/** The prefixes of Req 34.1: a directory with one of them left under TMP_ROOT after the suite is a failure. */
export const TRACKED_PREFIXES = ["ds-bad-", "refresh-", "ds-index-", "route-no_coverage-", "copy-data-", "ds-"] as const;

const created: string[] = [];

function cleanup(): void {
  while (created.length > 0) rmSync(created.pop()!, { recursive: true, force: true });
}

// Registered when a test file imports this module: runs after every test of that file, passed or failed.
afterEach(cleanup);

export function makeTmpDir(prefix: string): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, prefix));
  created.push(dir);
  return dir;
}
