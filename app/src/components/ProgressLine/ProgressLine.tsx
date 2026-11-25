import type { SearchState } from "@/lib/ui/orchestrator";
import { PROGRESS_TEXT } from "@/lib/ui/messages";
import styles from "./ProgressLine.module.css";

/** The words of the compact progress line for one Search state: facts of the APIs only (Req 6.3). */
export function progressText(s: Pick<SearchState, "phase" | "ledger">): string {
  if (s.phase === "resolving") return PROGRESS_TEXT.resolving;
  if (s.phase === "starting") return PROGRESS_TEXT.starting;
  if (s.phase === "reading") return PROGRESS_TEXT.reading;
  if (s.ledger !== null) return PROGRESS_TEXT.scanning(s.ledger.ed, s.ledger.scanned, s.ledger.total);
  return PROGRESS_TEXT.starting;
}

/**
 * A compact progress line with a cancel button, used until the reels exist (task 4.4). It has no motion, so reduced
 * motion needs no override.
 */
export function ProgressLine({ state, onCancel }: { state: Pick<SearchState, "phase" | "ledger">; onCancel: () => void }) {
  const sides = state.ledger?.sides ?? [];
  return (
    <div className={styles.line} data-progress="">
      <p className={`ref ${styles.text}`} role="status">
        {progressText(state)}
      </p>
      {sides.length > 0 && state.phase === "scanning" && <p className={`ref ${styles.sides}`}>Bounded by {sides.join(" \u00b7 ")}</p>}
      <button type="button" className={styles.cancel} onClick={onCancel}>
        {PROGRESS_TEXT.cancel}
      </button>
    </div>
  );
}
