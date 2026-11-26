import { PersonRow } from "@/components/PersonRow/PersonRow";
import { HouseholdGroup } from "@/components/HouseholdGroup/HouseholdGroup";
import type { Evidence, NearbyHousehold } from "@/lib/reader/types";
import { evidenceReference, lineCropUrl as cropSrcOf, LINE_CROP_SIZE, noPersonAlt, sheetLabel, validPerson, type AssetVersions } from "@/lib/ui/evidence";
import { unshownLine } from "@/lib/ui/households";
import { nearbyAccounting } from "@/lib/ui/lineAccounting";
import { ANSWER_TEXT, cannotShowLinesText, noPersonLinesText, unreadAlt, unreadLinesText } from "@/lib/ui/messages";
import type { ViewerOpen } from "@/lib/ui/pageViewer";
import styles from "./answer.module.css";

/** The line Evidence of the given lines: the Line_Crop on a detected page, else the text reference. */
function LineEvidence({
  n,
  lines,
  crops,
  alt,
  versions,
  category,
}: {
  n: NearbyHousehold;
  lines: number[];
  crops: boolean;
  alt: (line: number) => string;
  versions: AssetVersions;
  /** nyc-map Req 18.12: the caption under each crop names its line and its Line_Accounting category. */
  category: "not read" | "no person recorded";
}) {
  const byLine = new Map<number, Evidence>(n.line_evidence.map((ev) => [ev.line, ev]));
  return lines.map((line) => {
    const ev = byLine.get(line);
    if (ev === undefined) return null;
    return crops && ev.geometry_source === "detected" ? (
      <figure key={line} className={styles.cropFigure}>
        {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG */}
        <img
          className={styles.crop}
          src={cropSrcOf(ev.ed, ev.file, ev.line, versions)}
          alt={alt(line)}
          width={LINE_CROP_SIZE.width}
          height={LINE_CROP_SIZE.height}
          loading="lazy"
        />
        <figcaption className={`label ${styles.cropCaption}`} data-crop-category={category}>
          Line {line} &middot; {category}
        </figcaption>
      </figure>
    ) : (
      <p key={line} className={`ref ${styles.note}`}>
        {evidenceReference(ev.ed, sheetLabel(n.header?.sheet_number, ev.image_index), ev.line)}
      </p>
    );
  });
}

/**
 * The households at the nearest numbers (Req 37.3 to 37.7). A read household reuses PersonRow, so every person
 * carries ED, sheet and line with the Line_Crop as proof. Every other line is accounted for by one Line_Accounting
 * statement with its crop beside it (nyc-map Req 1.2, 1.3): "These lines weren't read: lines …", "No person recorded
 * on line(s) …", "N line(s) withheld on request" or "N line(s) couldn't be shown". No Line_Crop is shown without a
 * Person_Row or a statement, and no person is shown that the reader did not return.
 */
export function NearbyHouseholds({
  nearby,
  street,
  versions,
  recordPath,
  onOpen,
}: {
  nearby: readonly NearbyHousehold[];
  street: string;
  versions: AssetVersions;
  recordPath: string;
  onOpen?: (req: ViewerOpen) => void;
}) {
  if (nearby.length === 0) return null;
  let row = 0;
  return (
    <section className={styles.section} data-nearby="">
      <h2 className={`label ${styles.sectionHeading}`}>{ANSWER_TEXT.nearbyHeading(street)}</h2>
      <div className={styles.nearby}>
        {nearby.map((n) => {
          const persons = n.persons.filter(validPerson);
          const unshown = n.persons.filter((p) => !validPerson(p)).map(unshownLine);
          const acc = nearbyAccounting(n, persons.map((p) => p.person.line), unshown);
          return (
            <article key={`${n.ed}|${n.file}|${n.first_line}`} className={styles.block} data-nearby-household="" data-relation={n.relation} data-status={n.line_status}>
              <h3 className={styles.blockHead}>
                {n.house_number_as_written} {street}
              </h3>
              <p className={`ref ${styles.note}`}>{ANSWER_TEXT.nearbyLabel}</p>
              {persons.length > 0 && (
                <HouseholdGroup label={null}>
                  {persons.map((p) => (
                    <PersonRow
                      key={`${p.evidence.file}-${p.evidence.line}`}
                      person={p}
                      segment={{ header: n.header, suppressed_lines: n.suppressed_lines, geometry_source: p.evidence.geometry_source }}
                      versions={versions}
                      index={row++}
                      recordPath={recordPath}
                      onOpen={onOpen}
                    />
                  ))}
                </HouseholdGroup>
              )}
              {acc.unread.lines.length > 0 && (
                <div className={styles.cropBox} data-unread-lines="">
                  <p className={styles.note}>{unreadLinesText(acc.unread.lines)}</p>
                  <LineEvidence n={n} lines={acc.unread.lines} crops={acc.unread.crops} alt={unreadAlt} versions={versions} category="not read" />
                </div>
              )}
              {acc.no_person.lines.length > 0 && (
                <div className={styles.cropBox} data-no-person-lines="">
                  <p className={styles.note}>{noPersonLinesText(acc.no_person.lines)}</p>
                  <LineEvidence n={n} lines={acc.no_person.lines} crops={acc.no_person.crops} alt={noPersonAlt} versions={versions} category="no person recorded" />
                </div>
              )}
              {acc.withheld.lines.length > 0 && (
                <p className={styles.note} data-withheld-lines="">
                  {ANSWER_TEXT.withheld(acc.withheld.lines.length)}
                </p>
              )}
              {acc.cannot_show.lines.length > 0 && (
                <p className={styles.note} data-cannot-show-lines="">
                  {cannotShowLinesText(acc.cannot_show.lines.length)}
                </p>
              )}
              {n.also_on.length > 0 && (
                <div data-also-on="">
                  {ANSWER_TEXT.alsoOn(n.also_on).map((text) => (
                    <p key={text} className={styles.note}>
                      {text}
                    </p>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
