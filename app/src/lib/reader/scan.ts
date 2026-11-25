// Page_Scan parsing and `scanPage`. Spec: .kiro/specs/page-reader/design.md, section 6.

import { makeScanCrops } from "./images";
import type { Page } from "./pageIndex";
import {
  SCAN_CALL_NOMINAL_MS,
  runModelPage,
  type Deadline,
  type PageOpDeps,
  type PageStop,
} from "./pageOps";
import { parseScan } from "./parse";
import { SCAN_REQUEST } from "./prompts";
import type { PageScan, ScanEntry } from "./types";

export { parseScan };


// ---------- scanPage ----------

export type ScanPageResult =
  | { state: "scanned"; scan: PageScan; cached: boolean }
  | { state: "fetch_failed" }
  | { state: "scan_failed" }
  /** Not finished in this request: the deadline, a cap, the budget or a missing model client stopped it. */
  | { state: "unscanned"; stop: PageStop };

/**
 * cache check -> guard -> fetch (1 retry) -> crop (Address_Crop only) -> call (1 retry) -> parse -> put.
 *
 * - A cached Page_Scan is returned with no S3 request and no model call (Req 6.3).
 * - An accepted scan, including one with zero entries, is written to the cache before this returns
 *   (Req 4.4, 6.4). A failed page writes nothing (Req 3.7, 4.5).
 * - Failed attempts are counted in the attempt ledger (`f:` fetch, `s:` scan). A page is `fetch_failed` or
 *   `scan_failed` after 2 failed attempts; an attempt cut by the request deadline counts, and the page is
 *   returned `unscanned` for the next request to retry.
 */
export async function scanPage(page: Page, deps: PageOpDeps, deadline: Deadline): Promise<ScanPageResult> {
  const cached = await deps.cache.getScan(page);
  if (cached !== null) return { state: "scanned", scan: cached, cached: true };

  const r = await runModelPage(page, deps, deadline, {
    kind: "scan",
    ledger: "s",
    request: SCAN_REQUEST,
    makeCrops: async (bytes) => {
      const { address, street } = await makeScanCrops(bytes);
      return [address, street];
    },
    nominalTimeoutMs: SCAN_CALL_NOMINAL_MS,
    parse: parseScan,
  });
  switch (r.state) {
    case "ok":
      await deps.cache.putScan(page, r.value);
      return { state: "scanned", scan: r.value, cached: false };
    case "fetch_failed":
      return { state: "fetch_failed" };
    case "model_failed":
      return { state: "scan_failed" };
    case "unfinished":
      return { state: "unscanned", stop: r.stop };
  }
}
