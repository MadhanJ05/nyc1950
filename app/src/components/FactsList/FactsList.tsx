import type { FactRow } from "@/lib/ui/facts";
import styles from "./FactsList.module.css";

/** The facts of the record as a definition list: city, district, sheet and lines, date as written (Req 8.1). */
export function FactsList({ rows }: { rows: readonly FactRow[] }) {
  return (
    <dl className={styles.facts} data-facts="">
      {rows.map((r) => (
        <div key={r.key} className={styles.row}>
          <dt className="label">{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
