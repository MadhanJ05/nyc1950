// Page_Scan parsing. Spec: .kiro/specs/page-reader/design.md, section 6.
// `scanPage` (fetch, crop, call, parse, cache) is added by a later task.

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
