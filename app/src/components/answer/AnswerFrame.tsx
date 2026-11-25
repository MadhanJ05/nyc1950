"use client";

import { AbsenceReasons } from "./AbsenceReasons";
import { NearbyHouseholds } from "./NearbyHouseholds";
import { PagesReadList } from "./PagesReadList";
import { SearchedDistrictsMap } from "./SearchedDistrictsMap";
import { ReportLink } from "@/components/ReportLink/ReportLink";
import type { LookupStarted, SearchReport } from "@/lib/reader/types";
import type { ResolveResponse } from "@/lib/resolver/types";
import { districtsRead } from "@/lib/ui/answer";
import type { AssetVersions } from "@/lib/ui/evidence";
import { ANSWER_TEXT, RECORD_TEXT } from "@/lib/ui/messages";
import type { ViewerOpen } from "@/lib/ui/pageViewer";
import styles from "./answer.module.css";

/**
 * The one answer of a Search that did not find the house number (Req 37 for `not_found`, Req 38 for `partial`). It is
 * self-contained: it reads only its props, so a side panel can host it. Blocks, top to bottom: the heading and the
 * report's own message verbatim (the only place a partial answer states its counts, nyc-map Req 3), the budget
 * statement and the Partial_Retry of a partial answer, the pages read, the nearby households, the reasons
 * the pages give, the searched districts, the report link. No block offers a district, a place or a choice; the only
 * button is the Partial_Retry, which starts a new Search for the same address.
 */
export function AnswerFrame({
  kind,
  address,
  report,
  started,
  resolve,
  versions,
  recordPath,
  onRetry,
  onOpen,
}: {
  kind: "not_found" | "partial";
  address: string;
  report: SearchReport;
  started: Pick<LookupStarted, "eds"> | null;
  resolve: ResolveResponse | null;
  versions: AssetVersions;
  recordPath: string;
  onRetry?: () => void;
  onOpen?: (req: ViewerOpen) => void;
}) {
  const districts = districtsRead(started, report);
  return (
    <section
      className={`wrap ${styles.answer}`}
      data-answer={kind}
      // The stable code markers of the Not_Found_Answer and the Partial_Answer (nyc-map Req 5.2, Budget_Check).
      data-screen={kind === "partial" ? "partial-answer" : "not-found-answer"}
      data-surface="paper"
    >
      <header className="head" style={{ display: "grid", gap: 12, paddingBlock: "28px", maxWidth: "52rem" }}>
        <p className="label">{address}</p>
        <h1 style={{ margin: 0, fontFamily: "var(--f-display)", fontWeight: 400, fontSize: "clamp(1.8rem, 1.3rem + 2vw, 2.8rem)", lineHeight: 1.1 }}>
          {kind === "not_found" ? ANSWER_TEXT.headingNotFound : ANSWER_TEXT.headingPartial}
        </h1>
        <p data-answer-message="" style={{ margin: 0, fontSize: "1.2rem", maxWidth: "46ch" }}>
          {report.message}
        </p>
      </header>
      <div className={styles.body}>
        {kind === "partial" && (
          <div className={styles.counts} data-partial-counts="">
            {/* The lead (`report.message`) already states pages_read, total_pages and every per-cause count (nyc-map
                Req 3.1), so this block repeats none of them: only the budget statement and the Partial_Retry. */}
            {report.stop === "daily_budget" && <p className={styles.budget}>{ANSWER_TEXT.budgetStop}</p>}
            {onRetry !== undefined && report.retry === "same_search" && (
              <>
                <button type="button" className={styles.retry} onClick={onRetry} data-partial-retry="">
                  {ANSWER_TEXT.retry}
                </button>
                <p className={styles.hint}>{ANSWER_TEXT.retryHint}</p>
              </>
            )}
          </div>
        )}
        <PagesReadList districts={districts} />
        <NearbyHouseholds nearby={report.nearby} street={report.street} versions={versions} recordPath={recordPath} onOpen={onOpen} />
        {kind === "not_found" && <AbsenceReasons reasons={report.reasons} street={report.street} />}
        <SearchedDistrictsMap address={address} eds={report.districts.map((d) => d.ed)} resolve={resolve} />
        <ReportLink target={{ url: recordPath }}>{RECORD_TEXT.reportLink}</ReportLink>
      </div>
    </section>
  );
}
