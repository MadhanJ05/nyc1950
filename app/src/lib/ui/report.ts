// The Report_Link target (experience spec, design section 13; Requirements 8.18, 20.1).
// Browser-safe, pure. `/report?url=&ed=&file=&line=` prefills the Removal_Form. The page itself arrives in task 9.4,
// so until then the target is a 404.

export interface ReportTarget {
  /** The Record_URL path the visitor reports from. */
  url: string;
  ed?: string;
  file?: string;
  line?: number;
}

export function reportHref(t: ReportTarget): string {
  const q = new URLSearchParams();
  q.set("url", t.url);
  if (t.ed !== undefined) q.set("ed", t.ed);
  if (t.file !== undefined) q.set("file", t.file);
  if (t.line !== undefined && Number.isInteger(t.line)) q.set("line", String(t.line));
  return `/report?${q.toString()}`;
}
