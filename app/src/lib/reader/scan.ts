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
import { SCAN_REQUEST } from "./prompts";
import type { PageScan, ScanEntry } from "./types";

/** A schema-valid raw entry: the five Scan_Entry fields, possibly with extra fields. */
type RawEntry = ScanEntry & Record<string, unknown>;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function hasScanEntryShape(x: unknown): x is RawEntry {
  return (
    isRecord(x) &&
    typeof x.line === "number" &&
    Number.isFinite(x.line) &&
    typeof x.house_number === "string" &&
    typeof x.unit === "string" &&
    typeof x.street === "string" &&
    (x.confidence === "high" || x.confidence === "low")
  );
}

/**
 * Parse the Scan_Model output (or a cached Page_Scan, which has the same `entries` shape)
 * into a Page_Scan.
 *
 * - Returns `null` when the call was cut off (`stopReason === "max_tokens"`), when the text is
 *   not JSON, or when it does not match the schema (an `entries` array of objects with the five
 *   Scan_Entry fields of the right types).
 * - Keeps only entries whose `line` is an integer 1..30; the first entry of a repeated line wins.
 * - Rebuilds every kept entry from exactly the five Scan_Entry fields, so any other field is
 *   dropped. Values are not trimmed or changed.
 * - Sorts by line. A scan with zero entries is accepted.
 */
export function parseScan(text: string | null, stopReason?: string | null): PageScan | null {
  if (stopReason === "max_tokens") return null;
  if (typeof text !== "string") return null;

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return null;
  const rawEntries: unknown[] = raw.entries;
  if (!rawEntries.every(hasScanEntryShape)) return null;

  const byLine = new Map<number, ScanEntry>();
  for (const e of rawEntries as RawEntry[]) {
    if (!Number.isInteger(e.line) || e.line < 1 || e.line > 30) continue;
    if (byLine.has(e.line)) continue;
    byLine.set(e.line, {
      line: e.line,
      house_number: e.house_number,
      unit: e.unit,
      street: e.street,
      confidence: e.confidence,
    });
  }
  const entries = [...byLine.values()].sort((a, b) => a.line - b.line);
  return { v: 1, entries };
}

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
