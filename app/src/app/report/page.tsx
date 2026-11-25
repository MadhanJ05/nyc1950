import type { Metadata } from "next";
import { RemovalForm } from "@/components/RemovalForm/RemovalForm";
import { Shell } from "@/components/Shell/Shell";
import { REMOVAL_TEXT } from "@/lib/ui/removalForm";
import styles from "./page.module.css";

export const metadata: Metadata = { title: REMOVAL_TEXT.title };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

// The Removal_Form (Req 20). `searchParams` prefill the record page and, from a person's report link, the district,
// page file and line. Dynamic: the query string is part of the request.
export default async function ReportPage({ searchParams }: { searchParams: SearchParams }) {
  const q = await searchParams;
  return (
    <Shell surface="paper">
      <div className={`wrap ${styles.page}`}>
        <header className={styles.head}>
          <h1 className={styles.title}>{REMOVAL_TEXT.title}</h1>
          <p className="lede">{REMOVAL_TEXT.lede}</p>
        </header>
        <RemovalForm prefill={{ url: q.url, ed: q.ed, file: q.file, line: q.line }} />
      </div>
    </Shell>
  );
}
