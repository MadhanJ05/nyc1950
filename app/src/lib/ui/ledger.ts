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

/**
 * The words of the ledger while scanning. One district keeps the single-district sentence. Several districts add
 * "district k of n", the Place_Label when there is one, and the Lookup totals; the estimate appears only after the
 * first scan response (Req 40.5), and the pre-response sentences say what is known from counts alone (Req 40.6, 40.7).
 */
export function ledgerText(l: Ledger): string {
  const parts: string[] = [];
  if (l.edCount <= 1) parts.push(PROGRESS_TEXT.scanning(l.ed, l.scanned, l.total));
  else {
    parts.push(`District ${l.ed}${l.placeLabel ? ` \u00b7 ${l.placeLabel}` : ""} \u00b7 ${l.edIndex} of ${l.edCount}`);
    parts.push(`${l.scanned} of ${l.total} sheets scanned`);
    parts.push(`${l.read} of ${Math.min(l.totalPages, l.pageCap)} pages`);
  }
  if (l.failed > 0) parts.push(`${l.failed} could not be read`);
  if (l.etaSeconds !== null) parts.push(etaText(l.etaSeconds));
  else if (l.read === 0 && l.edCount > 1) {
    parts.push(`${l.totalPages} pages across ${l.edCount} districts`);
    if (l.totalPages >= 100) parts.push("This can take a few minutes");
    if (l.pageCap < l.totalPages) parts.push(`We'll read up to ${l.pageCap} of ${l.totalPages} pages`);
  }
  return parts.join(" \u00b7 ");
}
