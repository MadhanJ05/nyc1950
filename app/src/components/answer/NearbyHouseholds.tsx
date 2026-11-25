import { PersonRow } from "@/components/PersonRow/PersonRow";
import { HouseholdGroup } from "@/components/HouseholdGroup/HouseholdGroup";
import type { NearbyHousehold } from "@/lib/reader/types";
import { evidenceReference, lineCropUrl as cropSrcOf, LINE_CROP_SIZE, noPersonAlt, sheetLabel, type AssetVersions } from "@/lib/ui/evidence";
import { ANSWER_TEXT } from "@/lib/ui/messages";
import type { ViewerOpen } from "@/lib/ui/pageViewer";
import styles from "./answer.module.css";

/**
 * The households at the nearest numbers (Req 37.3 to 37.7). A read household reuses PersonRow, so every person
 * carries ED, sheet and line with the Line_Crop as proof. A household that was not read shows its lines' crops only,
 * with "These lines weren't read." No person is shown that the reader did not return.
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
        {nearby.map((n) => (
          <article key={`${n.ed}|${n.file}|${n.first_line}`} className={styles.block} data-nearby-household="" data-relation={n.relation} data-status={n.line_status}>
            <h3 className={styles.blockHead}>
              {n.house_number_as_written} {street}
            </h3>
            <p className={`ref ${styles.note}`}>{ANSWER_TEXT.nearbyLabel}</p>
            {n.persons.length > 0 ? (
              <HouseholdGroup label={null}>
                {n.persons.map((p) => (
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
            ) : (
              <div className={styles.cropBox}>
                {n.line_evidence.map((ev) =>
                  ev.geometry_source === "detected" ? (
                    // eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG
                    <img
                      key={ev.line}
                      className={styles.crop}
                      src={cropSrcOf(ev.ed, ev.file, ev.line, versions)}
                      alt={noPersonAlt(ev.line)}
                      width={LINE_CROP_SIZE.width}
                      height={LINE_CROP_SIZE.height}
                      loading="lazy"
                    />
                  ) : (
                    <p key={ev.line} className={`ref ${styles.note}`}>
                      {evidenceReference(ev.ed, sheetLabel(n.header?.sheet_number, ev.image_index), ev.line)}
                    </p>
                  ),
                )}
                {n.line_status !== "no_persons" && <p className={styles.note}>{ANSWER_TEXT.notRead}</p>}
              </div>
            )}
            {n.suppressed_lines.length > 0 && <p className={styles.note}>{ANSWER_TEXT.withheld(n.suppressed_lines.length)}</p>}
            {n.also_on.length > 0 && <p className={styles.note}>{ANSWER_TEXT.alsoOn(n.also_on.length)}</p>}
          </article>
        ))}
      </div>
    </section>
  );
}
