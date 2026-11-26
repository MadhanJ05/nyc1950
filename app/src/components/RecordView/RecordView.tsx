"use client";

import dynamic from "next/dynamic";
import { useMemo, type ReactNode } from "react";
import { AddressHeading } from "@/components/AddressHeading/AddressHeading";
import { CallbackNote } from "@/components/CallbackNote/CallbackNote";
import { FactsList } from "@/components/FactsList/FactsList";
import { HeaderBlock, type HeaderPage } from "@/components/HeaderBlock/HeaderBlock";
import { usePageViewer } from "@/components/PageViewer/usePageViewer";
import { MatchSection } from "@/components/MatchSection/MatchSection";
import { ReportLink } from "@/components/ReportLink/ReportLink";
import { SidesText } from "@/components/SidesText/SidesText";
import type { MapDistrict } from "@/components/ThenAndNowMap/ThenAndNowMap";
import { StatusBanner } from "@/components/StatusBanner/StatusBanner";
import type { CoveredCity, LookupResult, Notice, SegmentOut, MatchOut } from "@/lib/reader/types";
import type { ResolveResponse } from "@/lib/resolver/types";
import { validPerson, type AssetVersions } from "@/lib/ui/evidence";
import { factRows } from "@/lib/ui/facts";
import { callbackSheets, groupHouseholds, unshownLine } from "@/lib/ui/households";
import { MAP_TEXT, NO_SHOWN_PERSONS, RECORD_TEXT, summaryText } from "@/lib/ui/messages";
import type { ServiceKind } from "@/lib/ui/orchestrator";
import { recordUrl as recordPathOf } from "@/lib/ui/recordUrl";
import styles from "./RecordView.module.css";

// The map is a separate chunk, loaded after the record has rendered (Req 27.6). Its Map_Tile is fetched by the map itself.
const ThenAndNowMap = dynamic(() => import("@/components/ThenAndNowMap/ThenAndNowMap").then((m) => m.ThenAndNowMap), {
  ssr: false,
  loading: () => <div className={styles.mapReserve} aria-hidden="true" />,
});

/**
 * The districts the map shows: the EDs of the matches, in order, each with the Sides and the geometry of its Candidate.
 * An ED without a Candidate in the Resolve_Response is left out, since there is nothing to draw or to say about it.
 */
export function mapDistricts(matches: readonly { ed: string }[], resolve: ResolveResponse | null): MapDistrict[] {
  const out: MapDistrict[] = [];
  for (const m of matches) {
    if (out.some((d) => d.ed === m.ed)) continue;
    const c = resolve?.candidates.find((x) => x.ed === m.ed);
    if (c) out.push({ ed: c.ed, sides: c.sides, geometry: c.geometry });
  }
  return out;
}

/** A segment as shown: only valid persons, plus the lines of the persons that were left out (Req 8.10, 8.15). */
export type ShownSegment = SegmentOut & { unshown_lines: (number | null)[] };
export type ShownMatch = Omit<MatchOut, "segments"> & { segments: ShownSegment[] };

/**
 * The matches with only the persons that `validPerson` lets through (Req 8.10): what is counted is what is shown.
 * The lines of the persons left out are kept apart, so that a left-out person's line is not called "no person
 * recorded" (that would claim the line is empty), and is not listed as a person either.
 */
export function shownMatches(result: LookupResult | null): ShownMatch[] {
  return (result?.matches ?? []).map((m) => ({
    ...m,
    segments: m.segments.map((s) => {
      // A person on a suppressed line is dropped here too (nyc-map Req 30.3): the reader already withholds them, and
      // the line is still counted as withheld by its Line_Accounting.
      const suppressed = new Set(s.suppressed_lines ?? []);
      const kept = s.persons.filter((p) => !suppressed.has((p as { person?: { line?: number } | null }).person?.line ?? NaN));
      return { ...s, persons: kept.filter(validPerson), unshown_lines: kept.filter((p) => !validPerson(p)).map(unshownLine) };
    }),
  }));
}

/** Whether a result has matches to lay out as a record. */
export const hasRecord = (result: LookupResult | null): boolean => (result?.matches.length ?? 0) > 0;

/**
 * The Record_Page body (design section 8): heading, facts and header on one row, the status banner, the Callback_Note,
 * the households of each match, and the Report_Link. Without a result it shows the heading and the reserved area
 * (`pending`, such as the compact progress line), so the arrival of the result moves nothing above the households
 * (Req 8.20).
 *
 * Nothing here reads a field that is not a Person_Record field of the five shown, and nothing shows race.
 */
export function RecordView({
  address,
  city,
  result,
  resolve,
  notices,
  service,
  versions,
  pending,
  fallbackMessage,
  onRetry,
  rendering = "client",
}: {
  address: string;
  city: CoveredCity;
  result: LookupResult | null;
  resolve: ResolveResponse | null;
  notices: readonly Notice[];
  service: ServiceKind | null;
  versions: AssetVersions;
  /** Shown in the reserved area while there is no result to lay out. */
  pending?: ReactNode;
  /** API text for an end of the Search that has no result to lay out (Req 16.9). */
  fallbackMessage?: string;
  onRetry?: () => void;
  /** `"server"`: the final state, rendered on the server from the caches (Req 33). No reservation, no Reel. */
  rendering?: "client" | "server";
}) {
  const recordPath = recordPathOf(city, address);
  const viewer = usePageViewer(versions);
  const matches = hasRecord(result) ? shownMatches(result) : [];
  const segments = matches.flatMap((m) => m.segments);
  const districts = useMemo(() => mapDistricts(result?.matches ?? [], resolve), [result, resolve]);

  const withPersons = segments.filter((s) => s.persons.length > 0);
  const personCount = withPersons.reduce((n, s) => n + s.persons.length, 0);
  const householdCount = matches.reduce((n, m) => n + groupHouseholds(m.segments).length, 0);
  const sheetCount = new Set(withPersons.map((s) => `${s.ed}/${s.file}`)).size;

  // One header per Page, from its first segment, in segment order.
  const pages = new Map<string, HeaderPage>();
  for (const s of segments) if (!pages.has(`${s.ed}/${s.file}`)) pages.set(`${s.ed}/${s.file}`, s);

  const first = segments[0];
  const reportTarget = first
    ? { url: recordPath, ed: first.ed, file: first.file, line: first.first_line }
    : { url: recordPath };
  const houseNumber = matches[0]?.house_number;

  let index = 0;
  return (
    <div className={`wrap ${styles.record}`} data-record="" data-rendering={rendering}>
      <div className={styles.head}>
        <AddressHeading
          address={address}
          city={city}
          vanished={resolve?.address_exists_today === false}
          message={resolve?.message}
        />
        <div className={styles.meta}>
          {matches.length > 0 && (
            <>
              <FactsList rows={factRows(city, matches)} />
              <HeaderBlock pages={[...pages.values()]} />
            </>
          )}
        </div>
      </div>

      <div className={styles.body}>
        {matches.length === 0 ? (
          <>
            <StatusBanner
              result={result}
              notices={notices}
              service={service}
              fallbackMessage={fallbackMessage ?? result?.message}
              onRetry={onRetry}
            />
            {pending}
          </>
        ) : (
          <>
            <StatusBanner
              result={result}
              notices={notices}
              service={service}
              houseNumber={houseNumber}
              onRetry={onRetry}
            />
            {personCount > 0 ? (
              <p className={styles.summary}>
                {summaryText({ persons: personCount, households: householdCount, sheets: sheetCount })}
              </p>
            ) : (
              <p className={styles.summary}>{NO_SHOWN_PERSONS}</p>
            )}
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
                  />
                );
              })}
            </div>
            {districts.length > 0 && resolve !== null && (
              <section className={styles.thenNow} aria-labelledby="then-now-heading">
                <h2 id="then-now-heading" className={`ref ${styles.thenNowHeading}`}>
                  {MAP_TEXT.heading}
                </h2>
                <ThenAndNowMap
                  districts={districts}
                  address={address}
                  mapPosition={resolve.map_position}
                  addressExistsToday={resolve.address_exists_today}
                />
                {/* A district with no geometry already shows its Sides inside the map block (Req 13.10); not twice. */}
                <SidesText districts={districts.filter((d) => d.geometry !== null)} />
              </section>
            )}
            <p className={styles.report}>
              <ReportLink target={reportTarget}>{RECORD_TEXT.reportLink}</ReportLink>
            </p>
          </>
        )}
      </div>
      {viewer.viewer}
    </div>
  );
}
