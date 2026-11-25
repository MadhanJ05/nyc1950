import { ledgerLines, type LedgerLines } from "@/lib/ui/ledger";
import type { SearchState } from "@/lib/ui/orchestrator";
import { PROGRESS_TEXT } from "@/lib/ui/messages";
import styles from "./ProgressLine.module.css";

/**
 * The words of the progress line for one Search state: facts of the APIs only (experience Req 6.3), as a short
 * primary line and at most one detail line (nyc-map Req 4.1, 4.2). Outside the scan there is no detail line.
 */
export function progressLines(s: Pick<SearchState, "phase" | "ledger">): LedgerLines {
  if (s.phase === "resolving") return { primary: PROGRESS_TEXT.resolving, detail: null };
  if (s.phase === "starting") return { primary: PROGRESS_TEXT.starting, detail: null };
  if (s.phase === "reading") return { primary: PROGRESS_TEXT.reading, detail: null };
  if (s.ledger !== null) return ledgerLines(s.ledger);
  return { primary: PROGRESS_TEXT.starting, detail: null };
}

/**
 * A compact progress line with a cancel button, used until the reels exist (task 4.4). The two lines change only when
 * the state changes, which happens on an API response; a changed line fades in over 300 ms (keyed on its text), and
 * not at all under reduced motion (nyc-map Req 4.5).
 */
export function ProgressLine({ state, onCancel }: { state: Pick<SearchState, "phase" | "ledger">; onCancel: () => void }) {
  const { primary, detail } = progressLines(state);
  return (
    <div className={styles.line} data-progress="">
      <div className={`ref ${styles.lines}`} role="status">
        <p key={primary} className={styles.text} data-ledger-primary="">
          {primary}
        </p>
        {detail !== null && (
          <p key={detail} className={styles.detail} data-ledger-detail="">
            {detail}
          </p>
        )}
      </div>
      <button type="button" className={styles.cancel} onClick={onCancel}>
        {PROGRESS_TEXT.cancel}
      </button>
    </div>
  );
}
