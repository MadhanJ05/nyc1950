import { HouseholdGroup } from "@/components/HouseholdGroup/HouseholdGroup";
import { PersonRow } from "@/components/PersonRow/PersonRow";
import type { MatchOut, PersonOut, SegmentOut } from "@/lib/reader/types";
import { lineCropUrl as lineCropSrc, noPersonAlt, sheetLabel, detectedCaption, type AssetVersions } from "@/lib/ui/evidence";
import { groupHouseholds, noPersonLines, showNoPersonCrops } from "@/lib/ui/households";
import {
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
}: {
  match: Omit<MatchOut, "segments"> & { segments: (SegmentOut & { unshown_lines?: (number | null)[] })[] };
  /** Accessible heading of the region, for example "Households at 74 E 7th St, district 31-533". */
  heading: string;
  /** Row index of the match's first person among all rows of the record, for the develop stagger. */
  startIndex: number;
  versions: AssetVersions;
  recordPath: string;
}) {
  const groups = groupHouseholds(match.segments);
  const segmentOf = new Map<PersonOut, SegmentOut>();
  for (const s of match.segments) for (const p of s.persons) segmentOf.set(p, s);
  let index = startIndex;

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

      {groups.map((g, gi) => (
        <HouseholdGroup key={`${gi}:${g.label ?? ""}`} label={g.label}>
          {g.persons.map((p) => {
            const seg = segmentOf.get(p)!;
            return (
              <PersonRow
                key={`${p.evidence.file}:${p.evidence.line}:${p.person.surname}:${p.person.given_name}`}
                person={p}
                segment={seg}
                lowConfidence={match.low_confidence}
                versions={versions}
                index={index++}
                recordPath={recordPath}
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
