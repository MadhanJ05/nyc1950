// The Service_State table (experience spec Requirement 16, task 7.4). Browser-safe, pure.
// One place decides which lines the visitor reads for a Search that was stopped, limited or left unfinished:
// the six Service_States, the reader notices, the unchecked Pages and the "Try again" button.

import type { LookupResult, Notice } from "../reader/types";
import { NOTICE_TEXT, RESULTS_BELOW, SERVICE_TEXT, budgetResetText } from "./messages";
import { bannerNotices, isIncomplete, uncheckedSummary, type UncheckedSummary } from "./notices";
import type { ServiceKind } from "./orchestrator";

/** The next 00:00 UTC strictly after `now` (the day on which the reading budget starts again). */
export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export interface LocaleOptions {
  /** BCP 47 tag; the visitor's own locale when undefined. */
  locale?: string;
  /** IANA zone; the visitor's own zone when undefined. */
  timeZone?: string;
}

/** The next UTC midnight in the visitor's local time, with the day word: "8:00 PM EDT tomorrow". */
export function localResetTime(now: Date, o: LocaleOptions = {}): string {
  const reset = nextUtcMidnight(now);
  const time = new Intl.DateTimeFormat(o.locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: o.timeZone,
  }).format(reset);
  const day = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: o.timeZone });
  return `${time} ${day.format(reset) === day.format(now) ? "today" : "tomorrow"}`;
}

/** `budget_exhausted`, as a Service_State and as a notice: the fixed text, the local reset time, and what is kept. */
export function budgetText(now: Date, hasResults: boolean, o: LocaleOptions = {}): string {
  return budgetResetText(NOTICE_TEXT.budget_exhausted, localResetTime(now, o), hasResults ? RESULTS_BELOW : null);
}

/** Pages left unchecked, per ED, with their file names (Req 16.2: "list the Pages left unchecked"). */
export function uncheckedFiles(result: LookupResult | null): { ed: string; files: string[] }[] {
  const per = new Map<string, string[]>();
  for (const p of result?.unchecked_pages ?? []) per.set(p.ed, [...(per.get(p.ed) ?? []), p.file]);
  return [...per].map(([ed, files]) => ({ ed, files }));
}

/**
 * An API message is only a fallback (Req 16.9) and never a stack trace, a code dump or an internal identifier. A
 * message that is long, spans lines or looks like code or JSON is dropped.
 */
export function safeFallback(message: string | null | undefined): string | undefined {
  if (typeof message !== "string") return undefined;
  const t = message.trim();
  if (t === "" || t.length > 200 || /[\r\n]|\s{4}at\s|^[{[]|\bat\s+\S+:\d+|Error:|Exception/.test(t)) return undefined;
  return t;
}

export interface ServiceStateModel {
  /** Fixed sentences: the Service_State once, then the notices that are real stops. */
  lines: { key: string; text: string }[];
  unchecked: UncheckedSummary;
  /** Files per ED, only when a cap notice says the search stopped at its limit. */
  capFiles: { ed: string; files: string[] }[];
  /** "Try again" starts a new Search for the same address. Not offered while the budget is used up: it would not help. */
  retry: boolean;
}

export interface ServiceStateInput {
  result: LookupResult | null;
  notices: readonly Notice[];
  service: ServiceKind | null;
  now: Date;
  locale?: string;
  timeZone?: string;
}

/** What the Service_State component shows. `lines` is empty and `unchecked.total` is 0 when there is nothing to say. */
export function serviceStateModel(i: ServiceStateInput): ServiceStateModel {
  const shown = bannerNotices(i.result, i.notices);
  const hasResults = (i.result?.matches.length ?? 0) > 0;
  const budget = () => budgetText(i.now, hasResults, i);
  const lines: ServiceStateModel["lines"] = [];
  for (const n of shown) {
    if (i.service === n) continue; // said once, as the Service_State
    lines.push({ key: `notice:${n}`, text: n === "budget_exhausted" ? budget() : NOTICE_TEXT[n] });
  }
  if (i.service !== null) {
    lines.push({ key: `service:${i.service}`, text: i.service === "budget_exhausted" ? budget() : SERVICE_TEXT[i.service] });
  }
  const capped = shown.includes("cap_pages") || shown.includes("cap_calls");
  const budgetOnly = lines.length > 0 && lines.every((l) => l.key.endsWith("budget_exhausted"));
  const retry =
    (i.service !== null && i.service !== "budget_exhausted") ||
    (i.result?.outcome === "incomplete" && isIncomplete(i.result)) ||
    (shown.includes("reader_unavailable") && !budgetOnly);
  return { lines, unchecked: uncheckedSummary(i.result), capFiles: capped ? uncheckedFiles(i.result) : [], retry };
}

/** True when the model has something to show. */
export const hasServiceState = (m: ServiceStateModel): boolean => m.lines.length > 0 || m.unchecked.total > 0;
