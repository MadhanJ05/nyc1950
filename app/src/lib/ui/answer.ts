// What the Not_Found_Answer and the Partial_Answer show, computed from the two server objects only
// (experience Req 37, 38; design 21.2). Pure: no DOM.
import type { LookupResult, LookupStarted, SearchReport } from "../reader/types";

export interface AnswerModel {
  kind: "not_found" | "partial";
  report: SearchReport;
}

/** The answer of a finished Search, or null when the outcome is not `not_found` or `partial` or the report is missing. */
export function answerOf(result: LookupResult | null): AnswerModel | null {
  if (result === null || result.search_report === undefined) return null;
  if (result.outcome !== "not_found" && result.outcome !== "partial") return null;
  return { kind: result.outcome, report: result.search_report };
}

/** `1\u201327, 29\u201340` from sorted 1-based image numbers. */
export function compressRanges(nums: readonly number[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < nums.length) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
    out.push(j > i ? `${nums[i]}\u2013${nums[j]}` : `${nums[i]}`);
    i = j + 1;
  }
  return out.join(", ");
}

export interface DistrictRead {
  ed: string;
  placeId: string | null;
  read: number;
  total: number;
  /** The image numbers read, as compressed ranges. */
  ranges: string;
}

/** Read pages = the ED's pages from `started` minus the report's unread files (design 21.2). */
export function districtsRead(started: Pick<LookupStarted, "eds"> | null, report: SearchReport): DistrictRead[] {
  return report.districts.map((d) => {
    const pages = started?.eds.find((e) => e.ed === d.ed)?.pages ?? [];
    const unread = new Set(d.unread.map((u) => u.file));
    const nums = pages.flatMap((f, i) => (unread.has(f) ? [] : [i + 1]));
    return { ed: d.ed, placeId: d.place_id, read: d.pages_read, total: d.total_pages, ranges: pages.length > 0 ? compressRanges(nums) : "" };
  });
}

/**
 * The statements of a Partial_Answer beyond its lead (nyc-map task 8.6; Req 55.1): the budget sentence only when the
 * stop was the daily budget and the Search_Report `message` (the lead, shown verbatim) does not already say the
 * reading limit was reached, so it is said once.
 */
export function partialStatements(report: Pick<SearchReport, "stop" | "message">): { budget: boolean } {
  return { budget: report.stop === "daily_budget" && !/reading limit was reached/i.test(report.message) };
}
