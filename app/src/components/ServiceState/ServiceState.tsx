import type { ServiceStateModel } from "@/lib/ui/serviceState";
import { FETCH_FAILED_TEXT, TRY_AGAIN, UNCHECKED_LIST_HEADING, uncheckedPagesText } from "@/lib/ui/messages";
import styles from "./ServiceState.module.css";

/**
 * The Service_State (Req 16): what stopped, limited or left the Search unfinished, in plain words. The texts, the next
 * UTC midnight in the visitor's local time and the "Try again" rule come from `serviceStateModel` (lib/ui/serviceState.ts).
 * The people already found stay below it. It shows no error code, stack trace or identifier other than ED IDs and page
 * file names (Req 16.9).
 */
export function ServiceState({ model, onRetry }: { model: ServiceStateModel; onRetry?: () => void }) {
  const { lines, unchecked, capFiles, retry } = model;
  if (lines.length === 0 && unchecked.total === 0) return null;
  return (
    // data-screen: the stable code marker of the Service_State (nyc-map Req 5.2, Budget_Check).
    <div className={styles.state} data-service-state="" data-screen="service-state">
      {lines.map((l) => (
        <p key={l.key} className={styles.line} data-service-line={l.key}>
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
      {capFiles.length > 0 && (
        <details className={styles.files} data-unchecked-files="">
          <summary>{UNCHECKED_LIST_HEADING}</summary>
          <ul className="ref">
            {capFiles.map((e) => (
              <li key={e.ed}>
                {e.ed}: {e.files.join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}
      {retry && onRetry ? (
        <button type="button" className={styles.retry} onClick={onRetry}>
          {TRY_AGAIN}
        </button>
      ) : null}
    </div>
  );
}
