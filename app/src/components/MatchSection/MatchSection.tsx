import type { ReactNode } from "react";
import { HouseholdGroup } from "@/components/HouseholdGroup/HouseholdGroup";
import { SheetThumbnail } from "@/components/SheetThumbnail/SheetThumbnail";
import { PersonRow } from "@/components/PersonRow/PersonRow";
import type { Evidence, MatchOut, PersonOut, SegmentOut } from "@/lib/reader/types";
import { calibratedSheets, withheldSheets, lineCropUrl as lineCropSrc, noPersonAlt, sheetLabel, detectedCaption, type AssetVersions } from "@/lib/ui/evidence";
import type { ViewerOpen } from "@/lib/ui/pageViewer";
import { groupHouseholds } from "@/lib/ui/households";
import { segmentAccounting } from "@/lib/ui/lineAccounting";
import {
  EVIDENCE_TEXT,
  RECORD_TEXT,
  cannotShowLinesText,
  noPersonLinesText,
  STREET_AS_WRITTEN,
  unreadAlt,
  unreadLinesText,
  withheldLinesText,
} from "@/lib/ui/messages";
import styles from "./MatchSection.module.css";

/** The Line_Accounting category a crop's caption names (nyc-map Req 18.12). */
export type CropCategory = "not read" | "no person recorded";
/** "Line 11 · not read", "Line 13 · no person recorded" (nyc-map Req 18.12). */
export const cropCategoryCaption = (n: number, c: CropCategory): string => `Line ${n} \u00b7 ${c}`;

/**
 * The Line_Crops of lines without a Person_Row, each beside the statement that accounts for it (nyc-map Req 1.2), and
 * captioned with its line and category (Req 18.12), so a crop without a Person_Row always says what it is.
 */
function LineCrops({
  segment,
  lines,
  alt,
  versions,
  category,
}: {
  segment: SegmentOut;
  lines: number[];
  alt: (n: number) => string;
  versions: AssetVersions;
  category: CropCategory;
}) {
  const sheet = sheetLabel(segment.header?.sheet_number, segment.image_index);
  return (
    <ul className={styles.crops}>
      {lines.map((n) => (
        <li key={n}>
          <figure className={styles.crop}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG */}
            <img
              className={styles.cropImg}
              src={lineCropSrc(segment.ed, segment.file, n, versions)}
              alt={alt(n)}
              width={800}
              height={60}
              loading="lazy"
              decoding="async"
            />
            <figcaption className={`ref ${styles.cap}`}>
              <span className={styles.capLine}>
                {detectedCaption(sheet, n)} &middot; DISTRICT {segment.ed}
              </span>
              <span className={`label ${styles.capLine}`} data-crop-category={category}>
                {cropCategoryCaption(n, category)}
              </span>
            </figcaption>
          </figure>
        </li>
      ))}
    </ul>
  );
}

/**
 * One Line_Match of the record (Req 8.4, 8.12, 8.14, 8.15): the street note above the households, the Written_Streets
 * as written, the Household_Groups with their people, then, per segment, the Line_Accounting statements
 * (nyc-map Req 1): Unread_Lines, withheld lines, No_Person_Lines and lines that cannot be shown. `match.segments[].persons` must already be filtered through `validPerson` by the caller, so the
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
  collapseFrom = Infinity,
  afterPeople,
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
  /** nyc-map Req 18.5: rows from this record-wide index on are behind the Person_Disclosure (hidden, still rendered). */
  collapseFrom?: number;
  /** Shown right after the households, before the Line_Accounting statements: the Person_Disclosure (Req 18.5). */
  afterPeople?: ReactNode;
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

      {groups.map((g, gi) => {
        const first = index;
        // A Household_Group whose every row is behind the Person_Disclosure is hidden with them (Req 18.5).
        const allHidden = first >= collapseFrom;
        const group = (
          <HouseholdGroup key={`${gi}:${g.label ?? ""}`} label={g.label}>
            {g.persons.map((p) => {
              const seg = segmentOf.get(p)!;
              const i = index++;
              return (
                <PersonRow
                  key={`${p.evidence.file}:${p.evidence.line}:${p.person.surname}:${p.person.given_name}`}
                  person={p}
                  segment={seg}
                  versions={versions}
                  index={i}
                  recordPath={recordPath}
                  onOpen={onOpen}
                  onPreload={onPreload}
                  hidden={i >= collapseFrom}
                  firstHidden={i === collapseFrom}
                />
              );
            })}
          </HouseholdGroup>
        );
        return collapseFrom === Infinity ? (
          group
        ) : (
          <div key={`${gi}:${g.label ?? ""}`} hidden={allHidden || undefined} style={allHidden ? undefined : { display: "contents" }}>
            {group}
          </div>
        );
      })}
      {afterPeople}

      {match.segments.map((s) => {
        // Line_Accounting (nyc-map Req 1.1, 1.4): every line of the segment is a Person_Row above, or one statement here.
        const { unread, withheld, no_person: empty, cannot_show: unshown } = segmentAccounting(s, s.unshown_lines);
        if (unread.lines.length + withheld.lines.length + empty.lines.length + unshown.lines.length === 0) return null;
        return (
          <div key={`${s.file}:${s.first_line}`} className={styles.segment} data-segment-extras="">
            {unread.lines.length > 0 && (
              <div className={styles.empty} data-unread-lines="">
                <p className={styles.line}>{unreadLinesText(unread.lines)}</p>
                {unread.crops && <LineCrops segment={s} lines={unread.lines} alt={unreadAlt} versions={versions} category="not read" />}
              </div>
            )}
            {withheld.lines.length > 0 && (
              <p className={styles.line} data-withheld-lines="">
                {withheldLinesText(withheld.lines.length)}
              </p>
            )}
            {empty.lines.length > 0 && (
              <div className={styles.empty} data-no-person-lines="">
                <p className={styles.line}>{noPersonLinesText(empty.lines)}</p>
                {empty.crops && <LineCrops segment={s} lines={empty.lines} alt={noPersonAlt} versions={versions} category="no person recorded" />}
              </div>
            )}
            {unshown.lines.length > 0 && (
              <p className={styles.line} data-cannot-show-lines="">
                {cannotShowLinesText(unshown.lines.length)}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}
