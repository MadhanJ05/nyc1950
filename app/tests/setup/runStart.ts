// Records when the run started, so that the leftover-directory check (tests/zz-tmp-leftovers.test.ts, Req 34.3) counts the
// directories this run created and not the ones an older run left behind.
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    runStart: number;
  }
}

export default function setup(project: TestProject): void {
  project.provide("runStart", Date.now() - 1000);
}
