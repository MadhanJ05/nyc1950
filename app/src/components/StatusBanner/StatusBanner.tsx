import type { LookupResult, Notice } from "@/lib/reader/types";
import type { ServiceKind } from "@/lib/ui/orchestrator";
import { bannerNotices, isIncomplete, uncheckedSummary } from "@/lib/ui/notices";
import {
  FETCH_FAILED_TEXT,
  foundUnconfirmedText,
  NOTICE_TEXT,
  SERVICE_TEXT,
  TRY_AGAIN,
  uncheckedPagesText,
} from "@/lib/ui/messages";
import styles from "./StatusBanner.module.css";

/**
 * What the Search says besides the people (Req 8.13, 16.1-16.8): the `found_unconfirmed` statement, the notices that
 * are real stops, the Service_State, and the unchecked Pages. Everything already found stays below it.
 *
 * `reader_unavailable` as a notice is a banner only while the result is incomplete (see lib/ui/notices.ts): a
 * fully cached `found` record never says the reader is resting. A Service_State that stopped the Search (an HTTP
 * failure) is always shown.
 *
 * The final Service_State table (next UTC midnight, unchecked Pages per cap) is task 7.4; this shows the fixed texts
 * of the requirements and the unchecked Pages per ED.
 */
export function StatusBanner({
  result,
  notices,
  service,
  houseNumber,
  fallbackMessage,
  onRetry,
}: {
  result: LookupResult | null;
  notices: readonly Notice[];
  service: ServiceKind | null;
  /** The house number of the first match, for the `found_unconfirmed` statement. */
  houseNumber?: string;
  /** API text shown only when nothing else explains the end of the Search (Req 16.9). */
  fallbackMessage?: string;
  onRetry?: () => void;
}) {
  const shown = bannerNotices(result, notices);
  const unchecked = uncheckedSummary(result);
  const unconfirmed = result?.outcome === "found_unconfirmed" && houseNumber !== undefined;
  const lines: { key: string; text: string }[] = [];
  for (const n of shown) {
    if (service === n) continue; // said once, below
    lines.push({ key: `notice:${n}`, text: NOTICE_TEXT[n] });
  }
  if (service !== null) lines.push({ key: `service:${service}`, text: SERVICE_TEXT[service] });
  const retry = service !== null || (result !== null && isIncomplete(result) && result.outcome === "incomplete");

  if (!unconfirmed && lines.length === 0 && unchecked.total === 0 && !fallbackMessage) return null;

  return (
    <div className={styles.banner} role="status" data-status-banner="">
      {unconfirmed && <p className={styles.statement}>{foundUnconfirmedText(houseNumber)}</p>}
      {lines.map((l) => (
        <p key={l.key} className={styles.line}>
          {l.text}
        </p>
      ))}
      {unchecked.total > 0 && (
        <ul className={`ref ${styles.unchecked}`}>
          {unchecked.eds.map((e) => (
            <li key={e.ed}>{uncheckedPagesText(e.ed, e.pages)}</li>
          ))}
          {unchecked.fetchFailed > 0 && <li>{FETCH_FAILED_TEXT}</li>}
        </ul>
      )}
      {lines.length === 0 && !unconfirmed && unchecked.total === 0 && fallbackMessage ? <p className={styles.line}>{fallbackMessage}</p> : null}
      {retry && onRetry ? (
        <button type="button" className={styles.retry} onClick={onRetry}>
          {TRY_AGAIN}
        </button>
      ) : null}
    </div>
  );
}
