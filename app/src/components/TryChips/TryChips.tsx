import { exampleText, TRY_EXAMPLES, type TryExample } from "@/lib/ui/messages";
import styles from "./TryChips.module.css";

/** The two Try_Chips. Activating one fills both fields with its example; the form then focuses submit. */
export function TryChips({ onPick }: { onPick: (example: TryExample) => void }) {
  return (
    <div className={styles.row} data-try-chips="">
      <span className={`label ${styles.lead}`} id="try-label">
        Try
      </span>
      <ul className={styles.list} aria-labelledby="try-label">
        {TRY_EXAMPLES.map((e) => (
          <li key={e.address}>
            <button type="button" className={styles.chip} onClick={() => onPick(e)}>
              {exampleText(e)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
