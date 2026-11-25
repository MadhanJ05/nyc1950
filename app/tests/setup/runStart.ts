// Records which entries tests/results/tmp/ already holds when the run starts, so that the leftover-directory check
// (tests/zz-tmp-leftovers.test.ts, Req 34.3) counts every directory this run created, whatever its prefix, and not the
// ones an older run left behind.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    tmpBefore: string[];
  }
}

export default function setup(project: TestProject): void {
  let names: string[] = [];
  try {
    names = readdirSync(join(__dirname, "..", "..", "..", "tests", "results", "tmp"));
  } catch {
    // no tmp directory yet: nothing is older than this run
  }
  project.provide("tmpBefore", names);
}
