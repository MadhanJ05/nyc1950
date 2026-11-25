import type { LookupResult, Notice } from "@/lib/reader/types";
import type { ServiceKind } from "@/lib/ui/orchestrator";
import { foundUnconfirmedText } from "@/lib/ui/messages";
import { hasServiceState, safeFallback, serviceStateModel } from "@/lib/ui/serviceState";
import { ServiceState } from "@/components/ServiceState/ServiceState";
import styles from "./StatusBanner.module.css";

/**
 * What the Search says besides the people (Req 8.13, 16.1-16.9): the `found_unconfirmed` statement and the
 * Service_State component (states, notices, unchecked Pages, "Try again"). Everything already found stays below it.
 *
 * `reader_unavailable` as a notice is a banner only while the result is incomplete (see lib/ui/notices.ts): a
 * fully cached `found` record never says the reader is resting. A Service_State that stopped the Search (an HTTP
 * failure) is always shown. API message text is shown only when nothing else explains the end of the Search.
 */
export function StatusBanner({
  result,
  notices,
  service,
  houseNumber,
  fallbackMessage,
  onRetry,
  now,
}: {
  result: LookupResult | null;
  notices: readonly Notice[];
  service: ServiceKind | null;
  /** The house number of the first match, for the `found_unconfirmed` statement. */
  houseNumber?: string;
  /** API text shown only when nothing else explains the end of the Search (Req 16.9). */
  fallbackMessage?: string;
  onRetry?: () => void;
  /** The clock for the budget reset time; the current time when omitted. */
  now?: Date;
}) {
  const model = serviceStateModel({ result, notices, service, now: now ?? new Date() });
  const unconfirmed = result?.outcome === "found_unconfirmed" && houseNumber !== undefined;
  const state = hasServiceState(model);
  const fallback = safeFallback(fallbackMessage);

  if (!unconfirmed && !state && !fallback) return null;

  return (
    <div className={styles.banner} role="status" data-status-banner="">
      {unconfirmed && <p className={styles.statement}>{foundUnconfirmedText(houseNumber)}</p>}
      <ServiceState model={model} onRetry={onRetry} />
      {!state && !unconfirmed && fallback ? <p className={styles.line}>{fallback}</p> : null}
    </div>
  );
}
