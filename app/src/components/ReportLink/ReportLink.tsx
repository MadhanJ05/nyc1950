import { reportHref, type ReportTarget } from "@/lib/ui/report";
import styles from "./ReportLink.module.css";

/**
 * The Report_Link (Req 8.18): "Report an error or request removal", on the page and, in a short form, on every
 * Person_Row. It links to `/report?url=&ed=&file=&line=`; the page behind it arrives in task 9.4.
 *
 * `label` is the accessible name when the visible text is a short form. It must start with the visible text, so the
 * visible words are part of the name (WCAG 2.5.3).
 */
export function ReportLink({
  target,
  children,
  label,
  className,
}: {
  target: ReportTarget;
  children: string;
  label?: string;
  className?: string;
}) {
  return (
    <a className={`${styles.link} ${className ?? ""}`.trim()} href={reportHref(target)} aria-label={label} data-report-link="">
      {children}
    </a>
  );
}
