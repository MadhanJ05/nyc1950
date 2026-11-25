import type { CallbackSheet } from "@/lib/ui/households";
import { callbackSheetsLabel, RECORD_TEXT } from "@/lib/ui/messages";
import styles from "./CallbackNote.module.css";

/**
 * The Callback_Note (Req 8.16): shown only when a matched Page is a Callback_Sheet (sheet 71 or later), with the
 * sheet number of each such Page as written. Renders nothing for an empty list.
 */
export function CallbackNote({ sheets }: { sheets: readonly CallbackSheet[] }) {
  if (sheets.length === 0) return null;
  return (
    <aside className={styles.note} aria-label="Callback sheet" data-callback-note="">
      <p>{RECORD_TEXT.callbackNote}.</p>
      <p className={`ref ${styles.sheets}`}>{callbackSheetsLabel(sheets.map((s) => s.sheet))}</p>
    </aside>
  );
}
