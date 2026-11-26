import type { CSSProperties } from "react";
import { EvidenceFigure } from "@/components/EvidenceFigure/EvidenceFigure";
import { ReportLink } from "@/components/ReportLink/ReportLink";
import type { Evidence, PersonOut, SegmentOut } from "@/lib/reader/types";
import type { ViewerOpen } from "@/lib/ui/pageViewer";
import { sheetLabel, validPerson, type AssetVersions } from "@/lib/ui/evidence";
import { RECORD_TEXT, SHOW_PERSON_REPORT } from "@/lib/ui/messages";
import { displayName, personLabel } from "@/lib/ui/personLabel";
import styles from "./PersonRow.module.css";

/** Names develop one after another; the stagger is 60 ms per row (Req 8.11) and stops growing after 15 rows. */
const STAGGER_ROWS = 15;

/**
 * One person of the record: the name as written in the display serif, then exactly five more fields (relationship,
 * age as written, birthplace, occupation, industry), then the evidence figure and a report link (design section 8).
 *
 * The single gate is `validPerson`: a person without an ED, file and line is not rendered (Req 8.10). The component
 * reads only the Person_Record fields it shows. `sex` is never read, and nothing here can show race (Req 8.9).
 *
 * The name fades in from 35% to 100% opacity over 500 ms (`develop`), by CSS only, so nothing moves. Screen readers
 * get the whole person at once from a visually hidden text that is the accessible name of the row (Req 25.5).
 */
export function PersonRow({
  person,
  segment,
  versions,
  index,
  recordPath,
  onOpen,
  onPreload,
  hidden = false,
  firstHidden = false,
}: {
  person: PersonOut;
  segment: Pick<SegmentOut, "header" | "suppressed_lines" | "geometry_source">;
  versions: AssetVersions;
  /** Position among all rows of the record, for the develop stagger. */
  index: number;
  /** The Record_URL path, for the report link. */
  recordPath: string;
  /** Opens the Page_Viewer. */
  onOpen?: (req: ViewerOpen) => void;
  /** Hover or focus of an opener: preloads the viewer. */
  onPreload?: (evidence: Evidence | null) => void;
  /** nyc-map Req 18.5, 18.6: a row behind the Person_Disclosure, in the markup but hidden until it is opened. */
  hidden?: boolean;
  /** The first such row, which takes focus when the disclosure opens. */
  firstHidden?: boolean;
}) {
  if (!validPerson(person)) return null;
  const { person: p, evidence } = person;
  const { relationship, age_as_written: age, birthplace, occupation, industry } = p;
  const sheet = sheetLabel(segment.header?.sheet_number, evidence.image_index);
  const labelId = `person-${evidence.file}-${evidence.line}`;
  const name = displayName(p);
  const notes: string[] = [];
  if (p.surname_from_ditto) notes.push(RECORD_TEXT.dittoNote);
  if (p.legibility === "unclear") notes.push(RECORD_TEXT.unclearNote);
  const work = [occupation, industry].map((s) => s.trim()).filter((s) => s !== "");
  const facts = [
    { key: "relationship", label: "Relationship", value: relationship.trim(), cls: styles.relationship },
    { key: "age", label: "Age", value: age.trim(), cls: styles.age },
    { key: "birthplace", label: "Birthplace", value: birthplace.trim(), cls: styles.born },
  ].filter((f) => f.value !== "");

  return (
    <article
      className={styles.person}
      aria-labelledby={labelId}
      data-person=""
      data-line={evidence.line}
      hidden={hidden || undefined}
      tabIndex={firstHidden ? -1 : undefined}
      data-disclosed-first={firstHidden ? "" : undefined}
      style={{ "--i": Math.min(index, STAGGER_ROWS) } as CSSProperties}
    >
      <p id={labelId} className="visually-hidden">
        {personLabel(person, sheet)}
      </p>
      <div className={styles.text}>
        <h3 className={styles.name} data-legibility={p.legibility}>
          {name}
        </h3>
        {facts.length > 0 && (
          <dl className={styles.facts}>
            {facts.map((f) => (
              <div key={f.key} className={f.cls}>
                <dt className="visually-hidden">{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {work.length > 0 && (
          <dl className={styles.work}>
            {occupation.trim() !== "" && (
              <div>
                <dt className="visually-hidden">Occupation</dt>
                <dd>{occupation.trim()}</dd>
              </div>
            )}
            {industry.trim() !== "" && (
              <div>
                <dt className="visually-hidden">Industry</dt>
                <dd>{industry.trim()}</dd>
              </div>
            )}
          </dl>
        )}
        {notes.length > 0 && (
          <ul className={`ref ${styles.notes}`}>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </div>
      <div className={styles.evidence}>
        <EvidenceFigure person={person} segment={segment} versions={versions} onOpen={onOpen} onPreload={onPreload} />
        <ReportLink
          className={styles.report}
          target={{ url: recordPath, ed: evidence.ed, file: evidence.file, line: evidence.line }}
          label={`${SHOW_PERSON_REPORT}, sheet ${sheet} line ${evidence.line}: report an error or request removal`}
        >
          {SHOW_PERSON_REPORT}
        </ReportLink>
      </div>
    </article>
  );
}
