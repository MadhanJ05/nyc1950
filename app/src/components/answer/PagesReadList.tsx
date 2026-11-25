import { ANSWER_TEXT } from "@/lib/ui/messages";
import type { DistrictRead } from "@/lib/ui/answer";
import styles from "./answer.module.css";

/** "Pages we read": per district, in Scan_Order, `District {ed} · {read} of {total} pages` and the image numbers (Req 37.2, 38.3). */
export function PagesReadList({ districts, placeLabels }: { districts: readonly DistrictRead[]; placeLabels?: ReadonlyMap<string, string> }) {
  return (
    <details className={styles.details} data-pages-read="">
      <summary>{ANSWER_TEXT.pagesReadSummary}</summary>
      <ul className={styles.list}>
        {districts.map((d) => (
          <li key={d.ed} data-ed={d.ed}>
            {ANSWER_TEXT.districtLine(d.ed, d.read, d.total, d.placeId !== null ? (placeLabels?.get(d.placeId) ?? null) : null)}
            {d.ranges !== "" && <> &middot; {ANSWER_TEXT.images(d.ranges)}</>}
          </li>
        ))}
      </ul>
    </details>
  );
}
