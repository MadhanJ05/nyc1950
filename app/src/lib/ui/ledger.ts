// The progress ledger across districts (experience Req 6.3, 6.4, 40; design 21.4). Pure: no DOM, no clock.
// Every figure is a count the server returned or a duration measured between two `deps.now()` instants. No timer
// drives a figure.
import type { LookupStarted, Progress } from "../reader/types";
import { PROGRESS_TEXT } from "./messages";

export interface Ledger {
  ed: string;
  /** Sheets scanned in the current ED. */
  scanned: number;
  /** Sheets of the current ED. */
  total: number;
  sides: string[];
  /** 1-based position of the current ED among the candidate EDs, and their number. */
  edIndex: number;
  edCount: number;
  placeLabel: string | null;
  /** Pages scanned in the whole Lookup (the sum of the server's per-ED counts), and the Pages of all candidate EDs. */
  read: number;
  totalPages: number;
  pageCap: number;
  failed: number;
  /** Seconds, from measured time only; null until the first scan response. */
  etaSeconds: number | null;
}

export interface LedgerTiming {
  firstScanSentAt: number | null;
  lastScanAt: number | null;
}

export function ledgerOf(
  started: LookupStarted | null,
  progress: Progress | null,
  ed: string,
  sides: readonly string[],
  placeLabel: string | null,
  timing: LedgerTiming,
): Ledger {
  const ep = progress?.eds.find((e) => e.ed === ed);
  const st = started?.eds.find((e) => e.ed === ed);
  const read = progress?.eds.reduce((n, e) => n + e.scanned, 0) ?? 0;
  const failed = progress?.eds.reduce((n, e) => n + e.failed.length, 0) ?? 0;
  const totalPages = started?.total_pages ?? progress?.eds.reduce((n, e) => n + e.page_total, 0) ?? 0;
  const pageCap = started?.page_cap ?? totalPages;
  let etaSeconds: number | null = null;
  if (timing.firstScanSentAt !== null && timing.lastScanAt !== null && read > 0) {
    const perPage = (timing.lastScanAt - timing.firstScanSentAt) / 1000 / read;
    etaSeconds = Math.max(0, perPage * (Math.min(totalPages, pageCap) - read - failed));
  }
  const idx = started?.eds.findIndex((e) => e.ed === ed) ?? -1;
  return {
    ed,
    scanned: ep?.scanned ?? 0,
    total: ep?.page_total ?? st?.page_count ?? 0,
    sides: [...sides],
    edIndex: idx < 0 ? 1 : idx + 1,
    edCount: started?.eds.length ?? 1,
    placeLabel,
    read,
    totalPages,
    pageCap,
    failed,
    etaSeconds,
  };
}

/** "About 2 minutes left", "Less than a minute left" (Req 40.5). */
export function etaText(etaSeconds: number): string {
  if (etaSeconds < 60) return "Less than a minute left";
  const m = Math.ceil(etaSeconds / 60);
  return `About ${m} ${m === 1 ? "minute" : "minutes"} left`;
}

/** The length caps of the two ledger lines (nyc-map Req 4.4). */
export const LEDGER_PRIMARY_MAX = 40;
export const LEDGER_DETAIL_MAX = 48;

/** The two lines of the ledger while scanning: a short primary line and at most one quieter detail line. */
export interface LedgerLines {
  primary: string;
  /** Null when there is nothing to add to the primary line. */
  detail: string | null;
}

const SEP = " \u00b7 ";

/**
 * The words of the ledger while scanning (nyc-map Req 4.1 to 4.3, keeping experience Req 40.2 to 40.9).
 *
 * Primary: "District {ED} · sheet {k} of {n}" for one ED, "District {ED} · {i} of {m} districts" for several. No
 * Place_Label and no Boundary_Text Sides (the Sides appear in the Record_Panel facts list).
 *
 * Detail, in this order: the Lookup_Page_Count with the Lookup page total (several EDs only; capped at the page cap as
 * before), the Duration_Estimate once a scan response has arrived (Req 40.5), and "{k} couldn't be read" when pages
 * failed (Req 40.8). Before the first scan response the detail says what is known from counts alone: the cap
 * sentence when the cap is below the total (Req 40.7), else the count and, for a total of at least a hundred, "This can take a few
 * minutes" (Req 40.6; the district count of that sentence is on the primary line).
 *
 * The detail line never exceeds LEDGER_DETAIL_MAX: parts are admitted by priority (the page count, then the failed
 * count, then the estimate or the pre-response sentence) and a part that would overflow is left out. Counts are
 * facts the server returned, so they win over the estimate.
 */
export function ledgerLines(l: Ledger): LedgerLines {
  const several = l.edCount > 1;
  const primary = several ? `District ${l.ed}${SEP}${l.edIndex} of ${l.edCount} districts` : PROGRESS_TEXT.scanning(l.ed, l.scanned, l.total);

  const beforeResponse = l.etaSeconds === null && l.read === 0;
  const capped = l.pageCap < l.totalPages;
  let count: string | null = several ? `${l.read} of ${Math.min(l.totalPages, l.pageCap)} pages` : null;
  let soft: string | null = null;
  if (l.etaSeconds !== null) soft = etaText(l.etaSeconds);
  else if (beforeResponse && capped) {
    // The cap sentence states the figures of the count (0 read, up to the cap), so it takes the count's place.
    soft = `We'll read up to ${l.pageCap} of ${l.totalPages} pages`;
    count = null;
  } else if (beforeResponse && several && l.totalPages >= 100) soft = "This can take a few minutes";
  const failed = l.failed > 0 ? `${l.failed} couldn't be read` : null;

  // Admit by priority, render in reading order.
  const admitted = new Set<string>();
  let length = 0;
  for (const part of [count, failed, soft]) {
    if (part === null) continue;
    const next = length === 0 ? part.length : length + SEP.length + part.length;
    if (next > LEDGER_DETAIL_MAX) continue;
    admitted.add(part);
    length = next;
  }
  const detail = [count, soft, failed].filter((p): p is string => p !== null && admitted.has(p)).join(SEP);
  return { primary, detail: detail === "" ? null : detail };
}
