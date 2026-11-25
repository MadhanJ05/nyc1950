import { MAP_TEXT } from "@/lib/ui/messages";
import styles from "./SidesText.module.css";

/**
 * The Boundary_Text Sides of each shown district, as plain text next to the map (Req 13.11). The streets are spelled as
 * the 1950 description gives them. It renders on the server and is not part of the dynamic map chunk, so the text is
 * in the first HTML and does not depend on the tile.
 */
export function SidesText({ districts }: { districts: readonly { ed: string; sides: readonly string[] }[] }) {
  if (districts.length === 0) return null;
  return (
    <div className={styles.sides} data-sides="">
      {districts.map((d) => (
        <p key={d.ed} className={styles.district}>
          <span className={`ref ${styles.ed}`}>District {d.ed}</span>
          {d.sides.length > 0 && (
            <span className={styles.streets}>
              {MAP_TEXT.sidesHeading} {d.sides.join(" \u00b7 ")}
            </span>
          )}
        </p>
      ))}
    </div>
  );
}
