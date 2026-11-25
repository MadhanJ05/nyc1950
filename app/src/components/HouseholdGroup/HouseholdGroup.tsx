import type { ReactNode } from "react";
import { RECORD_TEXT, UNIT_LABEL } from "@/lib/ui/messages";
import styles from "./HouseholdGroup.module.css";

/**
 * One Household_Group (Req 8.4): a unit label exactly as written in the left column ("unit not written" when the
 * enumerator wrote none for the first lines), the people of the household on the right.
 */
export function HouseholdGroup({ label, children }: { label: string | null; children: ReactNode }) {
  return (
    <section className={styles.group} aria-label={label === null ? RECORD_TEXT.unitNotWritten : `${UNIT_LABEL} ${label}`} data-household="">
      <div className={styles.unit}>
        {label === null ? (
          <p className="label">{RECORD_TEXT.unitNotWritten}</p>
        ) : (
          <>
            <p className="label">{UNIT_LABEL}</p>
            <p className={styles.written}>{label}</p>
          </>
        )}
      </div>
      <div className={styles.people}>{children}</div>
    </section>
  );
}
