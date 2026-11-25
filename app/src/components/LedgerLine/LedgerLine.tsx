import { progressText } from "@/components/ProgressLine/ProgressLine";
import type { SearchState } from "@/lib/ui/orchestrator";
import styles from "./LedgerLine.module.css";

/**
 * The status line of the Reading_Screen (Req 6.3, 6.5). It states only what the APIs returned: the current ED, the
 * pages scanned and the page total, and the Sides of the ED's Candidate. When the scan ends with matches the line
 * is "Found · house · N lines" instead of the page figures. It is not a live region: the screen's own region
 * announces the changes at most every 5 s (Req 6.8).
 */
export function LedgerLine({
  state,
  found,
}: {
  state: Pick<SearchState, "phase" | "ledger">;
  /** `Found · 74 · 2 lines`, once the scan has ended with a match. */
  found: string | null;
}) {
  const sides = state.ledger?.sides ?? [];
  const main = found ?? progressText(state);
  return (
    <p className={`ref ${styles.ledger}`} data-ledger="">
      <span className={styles.main} data-found={found !== null ? "" : undefined}>
        {main}
      </span>
      {sides.length > 0 && state.ledger !== null && (
        <span className={styles.sides}>
          <span className={styles.dot} aria-hidden="true">
            {" \u00b7 "}
          </span>
          Bounded by {sides.join(" \u00b7 ")}
        </span>
      )}
    </p>
  );
}
