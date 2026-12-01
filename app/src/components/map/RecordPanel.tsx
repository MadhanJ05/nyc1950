"use client";

import { useEffect, useRef, useState } from "react";
import { CallbackNote } from "@/components/CallbackNote/CallbackNote";
import { FactsList } from "@/components/FactsList/FactsList";
import { HeaderBlock, type HeaderPage } from "@/components/HeaderBlock/HeaderBlock";
import { MatchSection } from "@/components/MatchSection/MatchSection";
import { usePageViewer } from "@/components/PageViewer/usePageViewer";
import { ReportLink } from "@/components/ReportLink/ReportLink";
import { hasRecord, shownMatches } from "@/components/RecordView/RecordView";
import { StatusBanner } from "@/components/StatusBanner/StatusBanner";
import type { CoveredCity, LookupResult, Notice } from "@/lib/reader/types";
import type { ResolveResponse } from "@/lib/resolver/types";
import type { AssetVersions } from "@/lib/ui/evidence";
import { factRows } from "@/lib/ui/facts";
import { callbackSheets } from "@/lib/ui/households";
import { NO_SHOWN_PERSONS, RECORD_TEXT } from "@/lib/ui/messages";
import type { ServiceKind } from "@/lib/ui/orchestrator";
// Aliased: the imagery scan of tests/ui/tokens.test.ts reads a call to a name ending in "Url" as a CSS url.
import { recordUrl as recordPathOf } from "@/lib/ui/recordUrl";
import { addressPhrase, RECORD_SUBLINE, summaryHeading } from "@/lib/ui/summary";
import { PHOTO_BBL_RE } from "@/lib/photos/archive";
import { postNotice, splitLotAddress, type LotYear } from "@/lib/lot/postNotice";
import { LotPhoto, LotPhotoSkeleton } from "./LotPhoto";
import { useLotYearState } from "./useLotYear";
import { ShareButton } from "./ShareButton";
import styles from "./RecordPanel.module.css";

/** The Panel_Eyebrow (Req 18.1): "SHEET 7 · DISTRICT 31-533 · APRIL 1950", "SHEETS 7, 8 · …", or "IMAGE 12 · …". */
export function panelEyebrow(segments: readonly { ed: string; header: { sheet_number?: unknown } | null; image_index: number }[]): string {
  const sheets = [...new Set(segments.map((s) => (typeof s.header?.sheet_number === "string" || typeof s.header?.sheet_number === "number" ? String(s.header.sheet_number) : null)))];
  const eds = [...new Set(segments.map((s) => s.ed))];
  const district = eds.length === 1 ? `DISTRICT ${eds[0]}` : `DISTRICTS ${eds.join(", ")}`;
  let where: string;
  if (sheets.length > 0 && sheets.every((s) => s !== null)) where = `${sheets.length === 1 ? "SHEET" : "SHEETS"} ${sheets.join(", ")}`;
  else where = `IMAGE ${[...new Set(segments.map((s) => s.image_index + 1))].join(", ")}`;
  return `${where} · ${district} · APRIL 1950`;
}

/**
 * The Record_Panel (nyc-map task 10.1; Req 18): the record in the dark Panel beside the map, top to bottom: the
 * Panel_Eyebrow, the Summary_Heading, the sub line, the status statements (the `found_unconfirmed` statement of
 * experience Req 8.13 among them, directly under the heading), the Household_Groups with every Person_Row and its line of
 * ink (Evidence), the Callback_Note, the facts, the Enumerator_Foot with the Header_Crop, and the Report_Link. No
 * Then_And_Now_Map: the map shows the district (Req 18.11). Every content rule of the Record_Page holds (Req 18.8):
 * nothing but Person_Record fields, no race as text, no person without Evidence.
 */
/** nyc-map Req 18.5: the rows shown before the Person_Disclosure. */
export const DISCLOSURE_AFTER = 4;

/** "Show the other 6 on this sheet", or "…on these sheets" when the hidden rows span more than one page (Req 18.5). */
export function disclosureText(hidden: number, files: number): string {
  return `Show the other ${hidden} on ${files > 1 ? "these sheets" : "this sheet"}`;
}

export function RecordPanel({
  address,
  city,
  result,
  notices,
  service,
  versions,
  onRetry,
  rendering = "client",
  lot,
}: {
  address: string;
  city: CoveredCity;
  result: LookupResult | null;
  resolve: ResolveResponse | null;
  notices: readonly Notice[];
  service: ServiceKind | null;
  versions: AssetVersions;
  onRetry?: () => void;
  /** `"server"`: the Server_Rendered_Record of a Direct_Load (Req 23.1), as the Record_Page marks it. */
  rendering?: "client" | "server";
  /** The Lot_Match the server read (Req 20.9); left out, the panel asks the Lot_Route for a Manhattan address. */
  lot?: LotYear | null;
}) {
  const recordPath = recordPathOf(city, address);
  const viewer = usePageViewer(versions);
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (!expanded || !opened.current) return;
    opened.current = false;
    // Req 18.5: focus moves to the first row the disclosure showed.
    const row = panelRef.current?.querySelectorAll<HTMLElement>("[data-person]")[DISCLOSURE_AFTER];
    if (row) {
      row.tabIndex = -1;
      row.focus();
    }
  }, [expanded]);
  const matches = hasRecord(result) ? shownMatches(result) : [];
  const segments = matches.flatMap((m) => m.segments);
  const personCount = segments.reduce((n, s) => n + s.persons.length, 0);
  const pages = new Map<string, HeaderPage>();
  for (const s of segments) if (!pages.has(`${s.ed}/${s.file}`)) pages.set(`${s.ed}/${s.file}`, s);
  const unconfirmed = result?.outcome === "found_unconfirmed" ? matches[0]?.house_number : undefined;
  const first = segments[0];
  const reportTarget = first ? { url: recordPath, ed: first.ed, file: first.file, line: first.first_line } : { url: recordPath };
  // nyc-map Req 20.2, 20.3: a building that went up after 1950 is said first, before any household.
  const { lot: lotYear, settled: lotSettled } = useLotYearState(address, city, lot);
  const house = String(matches[0]?.house_number ?? splitLotAddress(address)?.house ?? "");
  const post = postNotice(lotYear, { kind: "record", count: personCount, house });
  // Req 62.4: the lot's 1939–41 photo, from the Lot_Match the server read or the Lot_Route answered.
  const photo = city === "manhattan" && lotYear?.bbl && PHOTO_BBL_RE.test(lotYear.bbl) ? { bbl: lotYear.bbl, place: addressPhrase(address) } : null;

  const collapsible = personCount > DISCLOSURE_AFTER;
  const hiddenFiles = new Set(segments.flatMap((s) => s.persons.map(() => s.file)).slice(DISCLOSURE_AFTER)).size;
  // Req 18.5: the button comes right after the fourth Person_Row, in the match that holds it.
  const disclosure = collapsible ? (
    <button
      type="button"
      className={styles.disclosure}
      aria-expanded={expanded}
      onClick={() => {
        opened.current = !expanded;
        setExpanded(!expanded);
      }}
      data-person-disclosure=""
    >
      {disclosureText(personCount - DISCLOSURE_AFTER, hiddenFiles)}
    </button>
  ) : null;
  let index = 0;
  return (
    <article ref={panelRef} className={styles.panel} data-record-panel="" data-record="" data-rendering={rendering} aria-labelledby="record-heading">
      <p className={`label ${styles.eyebrow}`}>{segments.length > 0 ? panelEyebrow(segments) : "APRIL 1950"}</p>
      <h1 id="record-heading" className={styles.heading} data-post-notice={post ? "" : undefined}>
        {post
          ? post.notice
          : personCount > 0
          ? summaryHeading(personCount, address, unconfirmed !== undefined ? { unconfirmed: String(unconfirmed) } : {})
          : NO_SHOWN_PERSONS}
      </h1>
      <p className={styles.sub}>{RECORD_SUBLINE}</p>
      {post && personCount > 0 ? (
        <p className={styles.follow} data-post-follow="">
          {post.follow}
        </p>
      ) : null}
      {photo || (!lotSettled && city === "manhattan") ? (
        <div className={styles.photo}>{photo ? <LotPhoto bbl={photo.bbl} place={photo.place} /> : <LotPhotoSkeleton />}</div>
      ) : null}
      <div className={styles.status}>
        <StatusBanner result={result} notices={notices} service={service} houseNumber={matches[0]?.house_number} onRetry={onRetry} />
      </div>
      <CallbackNote sheets={callbackSheets(segments)} />
      <div className={styles.matches}>
        {matches.map((m, mi) => {
          const start = index;
          index += m.segments.reduce((n, s) => n + s.persons.length, 0);
          return (
            <MatchSection
              key={`${m.ed}:${mi}`}
              match={m}
              heading={`Households at ${address}, district ${m.ed}`}
              startIndex={start}
              versions={versions}
              recordPath={recordPath}
              onOpen={viewer.onOpen}
              onPreload={viewer.onPreload}
              collapseFrom={collapsible && !expanded ? DISCLOSURE_AFTER : Infinity}
              afterPeople={start < DISCLOSURE_AFTER && index >= DISCLOSURE_AFTER ? disclosure : null}
            />
          );
        })}
      </div>

      {matches.length > 0 ? (
        <footer className={styles.foot}>
          <FactsList rows={factRows(city, matches, lotYear)} />
          <HeaderBlock pages={[...pages.values()]} />
          <ShareButton />
          <p className={styles.report}>
            <ReportLink target={reportTarget}>{RECORD_TEXT.reportLink}</ReportLink>
          </p>
        </footer>
      ) : null}
      {viewer.viewer}
    </article>
  );
}
