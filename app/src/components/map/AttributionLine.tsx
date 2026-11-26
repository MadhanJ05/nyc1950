import styles from "./AttributionLine.module.css";

/** The licence of the NYC aerial surveys (Req 31.2). */
export const CC_BY_URL = "https://creativecommons.org/licenses/by/4.0/";

/**
 * The Attribution_Line at the bottom right of the Map_View (nyc-map Req 12.5, 31.1 to 31.3; design section 13), brought
 * forward from task 16.3 in its minimal form: the line for the Hero_Image (Req 31.3), which is also true of the live map
 * until the street, PLUTO and landmark layers arrive. Task 16.3 extends it to the full line with the years in view, the
 * TIGER/Line and NYC PLUTO credits and the "NYC PLUTO" link.
 *
 * Rendered by MapShell after the Panel, so its link comes last in the focus order (design section 12), in a
 * complementary landmark of its own. Server-rendered and fixed at its final place over the backdrop, so it never moves
 * anything (Req 29.12). A plain link to the licence text: nothing is requested from another host.
 */
export function AttributionLine({ years = "1951" }: { years?: string }) {
  return (
    <aside className={styles.line} aria-label="Map credits" data-attribution-line="">
      <p className={`${styles.chip} ${styles.photo}`}>
        {/* Then and now (task 13.3) shows two surveys; the island sets data-year on the shell for the Year_Switch. */}
        <span className={styles.y1951}>Aerial surveys {years} and 2024</span>
        <span className={styles.y1924}>Aerial surveys 1924 and 2024</span>
        <span className={styles.yToday}>Aerial survey 2024</span> · © City of New York,{" "}
        <a href={CC_BY_URL} aria-label="CC BY 4.0 licence text" rel="license noopener noreferrer">
          CC BY 4.0
        </a>{" "}
        · Census: National Archives
      </p>
      {/* The Drawn_Map (nyc-map Req 58): its own sources. Shown instead of the line above while the Base is Map. */}
      <p className={`${styles.chip} ${styles.drawn}`}>
        Map: U.S. Census TIGER/Line 2024, 1950 shoreline from the City of New York 1951 aerial · Census: National Archives
      </p>
    </aside>
  );
}
