import { ANSWER_TEXT, reasonText } from "@/lib/ui/messages";
import type { SearchReport } from "@/lib/reader/types";
import styles from "./answer.module.css";

/** The reasons the pages themselves give, one line per code (Req 37.8). An unknown code renders nothing and is logged. */
export function AbsenceReasons({ reasons, street }: { reasons: SearchReport["reasons"]; street: string }) {
  const lines: string[] = [];
  for (const r of reasons) {
    const t = reasonText(r.code, r.evidence, street);
    if (t === null) console.info(JSON.stringify({ code: "unknown_reason", reason: String(r.code) }));
    else lines.push(t);
  }
  if (lines.length === 0) return null;
  return (
    <section className={styles.section} data-reasons="">
      <h2 className={`label ${styles.sectionHeading}`}>{ANSWER_TEXT.reasonsHeading}</h2>
      <ul className={styles.reasons}>
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </section>
  );
}
