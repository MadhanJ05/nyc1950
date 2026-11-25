import { progressLines } from "@/components/ProgressLine/ProgressLine";
import type { SearchState } from "@/lib/ui/orchestrator";
import styles from "./LedgerLine.module.css";

/**
 * The status lines of the Reading_Screen (experience Req 6.3, 6.5; nyc-map Req 4). They state only what the APIs
 * returned: a short primary line (the current ED and its sheets, or its position among several EDs) and at most one
 * detail line (the Lookup_Page_Count, the Duration_Estimate, the pages that couldn't be read). The Boundary_Text Sides
 * are not shown while scanning. When the scan ends with matches the primary line is "Found · house · N lines" and
 * there is no detail line.
 *
 * Each line is keyed on its text, so only a changed line remounts and fades in over 300 ms (none under reduced
 * motion); the text changes only when the state does, which is on an API response (nyc-map Req 4.5). It is not a
 * live region: the screen's own region announces the changes at most every 5 s (experience Req 6.8).
 */
export function LedgerLine({
  state,
  found,
}: {
  state: Pick<SearchState, "phase" | "ledger">;
  /** `Found · 74 · 2 lines`, once the scan has ended with a match. */
  found: string | null;
}) {
  const { primary, detail } = found !== null ? { primary: found, detail: null } : progressLines(state);
  return (
    <p className={`ref ${styles.ledger}`} data-ledger="">
      <span key={primary} className={styles.main} data-ledger-primary="" data-found={found !== null ? "" : undefined}>
        {primary}
      </span>
      {detail !== null && (
        <span key={detail} className={styles.detail} data-ledger-detail="">
          {detail}
        </span>
      )}
    </p>
  );
}
