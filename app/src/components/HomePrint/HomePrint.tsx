import { PRINT_ASPECT, PRINT_CSS_HEIGHT, PRINT_CSS_WIDTH } from "@/lib/images/homePrint";
import styles from "./HomePrint.module.css";

/** The Print_Caption (Req 32.7): fixed text, no person, no race. */
export const PRINT_CAPTION = "Population Schedule, Form P1 · District 31-533, sheet 7 · April 27, 1950";

/** The `alt` text (Req 32.8): what the picture is, with no person's name. */
export const PRINT_ALT =
  "The printed header of a 1950 census population schedule for district 31-533, sheet 7, dated April 27.";

/**
 * The Home_Print (Req 32): one real piece of the 1950 census, the printed header of a population schedule, lying under the
 * lamp. A server component with no JavaScript. The two `<source>` elements carry the media condition and the fallback
 * `<img>` has no `src` and no `srcSet`, so below 1100 px nothing is downloaded (Req 32.9). The `width` and `height`
 * attributes, with the aspect ratio of the frame, reserve the box (Req 32.12).
 */
export function HomePrint() {
  return (
    <div className={styles.root} data-home-print="">
      <picture className={styles.frame} style={{ "--print-aspect": PRINT_ASPECT } as React.CSSProperties}>
        <source media="(min-width: 1100px)" type="image/avif" srcSet="/home/print.avif" />
        <source media="(min-width: 1100px)" type="image/webp" srcSet="/home/print.webp" />
        <img className={styles.print} alt={PRINT_ALT} width={PRINT_CSS_WIDTH} height={PRINT_CSS_HEIGHT} decoding="async" />
      </picture>
      <p className={styles.caption}>{PRINT_CAPTION}</p>
    </div>
  );
}
