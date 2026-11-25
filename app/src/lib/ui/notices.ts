// What the Record_Page and the progress line say about notices and service states
// (experience spec, design section 8 "StatusBanner"; Requirements 16.1, 16.2, 16.5, 16.7, 16.8).
// Browser-safe, pure.
//
// The reader adds a `reader_unavailable` notice to every scan and read response of a reader whose model is null
// (Fixture_Mode, or a deployment with no Anthropic key), even when the whole Lookup was served from cache. A notice
// that says "the reader is resting" next to a complete, cached `found` record would be false. So the notice is a
// banner only while the result is incomplete: unchecked Pages, a read that did not happen, or an outcome that says so.

import type { LookupResult, Notice } from "../reader/types";
import type { SearchState, ServiceKind } from "./orchestrator";

const NOT_READ = new Set(["not_read", "read_failed", "pending"]);

/**
 * Whether the Lookup left something undone: unchecked Pages, a segment whose lines were not read, or an outcome of
 * `incomplete` or `budget_exhausted`. A missing result is incomplete. `found`, `found_unconfirmed` and `not_found`
 * with every Page checked and every segment read are complete.
 */
export function isIncomplete(result: LookupResult | null): boolean {
  if (result === null) return true;
  if (result.outcome === "incomplete" || result.outcome === "budget_exhausted") return true;
  if (result.unchecked_pages.length > 0) return true;
  return result.matches.some((m) => m.segments.some((s) => NOT_READ.has(s.status)));
}

/**
 * The notices to show as banners. `reader_unavailable` is dropped when the result is complete (see above); every
 * other notice is a real stop and is kept. The order of arrival is kept.
 */
export function bannerNotices(result: LookupResult | null, notices: readonly Notice[]): Notice[] {
  return notices.filter((n) => n !== "reader_unavailable" || isIncomplete(result));
}

/**
 * The Service_State to show for a Search state. A failed Search shows its state as it is. A finished Search with a
 * result shows `reader_unavailable` only while the result is incomplete (see above); `budget_exhausted` and the
 * other states are kept because they come with their own evidence.
 */
export function effectiveService(s: Pick<SearchState, "phase" | "service" | "result">): ServiceKind | null {
  if (s.service === "reader_unavailable" && s.phase !== "failed" && !isIncomplete(s.result)) return null;
  return s.service;
}

export interface UncheckedSummary {
  /** `ed` and the number of its Pages that were not checked. */
  eds: { ed: string; pages: number }[];
  total: number;
  /** Pages the National Archives image store did not return (Req 16.7). */
  fetchFailed: number;
}

/** The unchecked Pages of a result, per ED in order of first appearance (Req 16.2, 16.3, 16.7). */
export function uncheckedSummary(result: LookupResult | null): UncheckedSummary {
  const per = new Map<string, number>();
  let fetchFailed = 0;
  for (const p of result?.unchecked_pages ?? []) {
    per.set(p.ed, (per.get(p.ed) ?? 0) + 1);
    if (p.status === "fetch_failed") fetchFailed++;
  }
  const eds = [...per].map(([ed, pages]) => ({ ed, pages }));
  return { eds, total: eds.reduce((n, e) => n + e.pages, 0), fetchFailed };
}
