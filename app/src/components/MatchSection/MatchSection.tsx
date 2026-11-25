import { HouseholdGroup } from "@/components/HouseholdGroup/HouseholdGroup";
import { SheetThumbnail } from "@/components/SheetThumbnail/SheetThumbnail";
import { PersonRow } from "@/components/PersonRow/PersonRow";
import type { Evidence, MatchOut, PersonOut, SegmentOut } from "@/lib/reader/types";
import { calibratedSheets, withheldSheets, lineCropUrl as lineCropSrc, noPersonAlt, sheetLabel, detectedCaption, type AssetVersions } from "@/lib/ui/evidence";
import type { ViewerOpen } from "@/lib/ui/pageViewer";
import { groupHouseholds, noPersonLines, showNoPersonCrops } from "@/lib/ui/households";
import {
  EVIDENCE_TEXT,
  RECORD_TEXT,
  noPersonLinesText,
  SEGMENT_NOT_READ_TEXT,
  STREET_AS_WRITTEN,
  withheldLinesText,
} from "@/lib/ui/messages";
import styles from "./MatchSection.module.css";

const UNREAD = new Set(["not_read", "read_failed", "pending"]);

/**
 * One Line_Match of the record (Req 8.4, 8.12, 8.14, 8.15): the street note above the households, the Written_Streets
 * as written, the Household_Groups with their people, then, per segment, the withheld-lines statement and the
 * No_Person_Lines. `match.segments[].persons` must already be filtered through `validPerson` by the caller, so the
 * counts and the screen agree.
 */
export function MatchSection({
  match,
  heading,
  startIndex,
  versions,
  recordPath,
  onOpen,
  onPreload,
}: {
  match: Omit<MatchOut, "segments"> & { segments: (SegmentOut & { unshown_lines?: (number | null)[] })[] };
  /** Accessible heading of the region, for example "Households at 74 E 7th St, district 31-533". */
  heading: string;
  /** Row index of the match's first person among all rows of the record, for the develop stagger. */
  startIndex: number;
  versions: AssetVersions;
  recordPath: string;
  /** Opens the Page_Viewer. */
  onOpen?: (req: ViewerOpen) => void;
  /** Hover or focus of an opener: preloads the viewer. */
  onPreload?: (evidence: Evidence | null) => void;
}) {
  const groups = groupHouseholds(match.segments);
  const segmentOf = new Map<PersonOut, SegmentOut>();
  for (const s of match.segments) for (const p of s.persons) segmentOf.set(p, s);
  let index = startIndex;
  const sheets = calibratedSheets(match.segments, versions);
  const withheldPages = withheldSheets(match.segments);
  // The low-confidence note is a property of the match: said once, next to the sheet reference(s) (Req 10.8).
  const matchSheets = [...new Set(match.segments.map((s) => sheetLabel(s.header?.sheet_number, s.image_index)))];

  return (
    <section className={styles.match} aria-labelledby={`match-${match.ed}-${startIndex}`} data-match="">
      <h2 id={`match-${match.ed}-${startIndex}`} className="visually-hidden">
        {heading}
      </h2>

      {match.street_note && <p className={styles.streetNote}>{match.street_note}</p>}
      {match.written_streets.length > 0 && (
        <p className={styles.written}>
          <span className="label">{STREET_AS_WRITTEN}</span>{" "}
          <span className={styles.writtenValue}>{match.written_streets.join(" \u00b7 ")}</span>
        </p>
      )}

      {match.low_confidence && (
        <p className={`ref ${styles.low}`} data-low-confidence="">
          {matchSheets.map((n) => `SHEET ${n}`).join(", ")} &middot; {RECORD_TEXT.lowConfidenceNote}
        </p>
      )}

      {sheets.length > 0 && (
        <div className={styles.sheets} data-calibrated-sheets="">
          {sheets.map((c) => (
            <SheetThumbnail key={`${c.ed}/${c.file}`} sheet={c} onOpen={onOpen} onPreload={onPreload} />
          ))}
        </div>
      )}

      {withheldPages.length > 0 && (
        <div className={styles.withheldSheets} data-withheld-sheets="">
          {withheldPages.map((w) => (
            <div key={`${w.ed}/${w.file}`} className={styles.withheldSheet} data-withheld-sheet="">
              <p className="ref">{w.caption}</p>
              <p>{EVIDENCE_TEXT.withheldNote}</p>
            </div>
          ))}
        </div>
      )}

      {groups.map((g, gi) => (
        <HouseholdGroup key={`${gi}:${g.label ?? ""}`} label={g.label}>
          {g.persons.map((p) => {
            const seg = segmentOf.get(p)!;
            return (
              <PersonRow
                key={`${p.evidence.file}:${p.evidence.line}:${p.person.surname}:${p.person.given_name}`}
                person={p}
                segment={seg}
                versions={versions}
                index={index++}
                recordPath={recordPath}
                onOpen={onOpen}
                onPreload={onPreload}
              />
            );
          })}
        </HouseholdGroup>
      ))}

      {match.segments.map((s) => {
        const sheet = sheetLabel(s.header?.sheet_number, s.image_index);
        const empty = noPersonLines(s, s.unshown_lines);
        const withheld = s.suppressed_lines.length;
        const unread = UNREAD.has(s.status);
        if (withheld === 0 && empty.length === 0 && !unread) return null;
        return (
          <div key={`${s.file}:${s.first_line}`} className={styles.segment} data-segment-extras="">
            {unread && <p className={styles.line}>{SEGMENT_NOT_READ_TEXT(sheet, s.first_line, s.last_line)}</p>}
            {withheld > 0 && (
              <p className={styles.line} data-withheld-lines="">
                {withheldLinesText(withheld)}
              </p>
            )}
            {empty.length > 0 && (
              <div className={styles.empty} data-no-person-lines="">
                <p className={styles.line}>{noPersonLinesText(empty)}</p>
                {showNoPersonCrops(s) && (
                  <ul className={styles.crops}>
                    {empty.map((n) => (
                      <li key={n}>
                        <figure className={styles.crop}>
                          {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG */}
                          <img
                            className={styles.cropImg}
                            src={lineCropSrc(s.ed, s.file, n, versions)}
                            alt={noPersonAlt(n)}
                            width={800}
                            height={60}
                            loading="lazy"
                            decoding="async"
                          />
                          <figcaption className={`ref ${styles.cap}`}>
                            {detectedCaption(sheet, n)} &middot; DISTRICT {s.ed}
                          </figcaption>
                        </figure>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
