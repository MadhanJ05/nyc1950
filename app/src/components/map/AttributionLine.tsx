import styles from "./AttributionLine.module.css";

/** The licence of the NYC aerial surveys (Req 31.2). */
export const CC_BY_URL = "https://creativecommons.org/licenses/by/4.0/";
/** NYC PLUTO on NYC Open Data, the dataset the Lot_Index is built from (data/fetch_data.sh, dataset 64uk-42ks). */
export const PLUTO_URL = "https://data.cityofnewyork.us/d/64uk-42ks";

/**
 * The Attribution_Line at the bottom right of the Map_View (nyc-map Req 12.5, 31.1 to 31.3; design section 13): the
 * surveys in view, the City of New York licence, the TIGER/Line streets, the NYC PLUTO building years and the
 * National Archives census, plus "Landmarks: sources on each card" while the Landmark_Layer is on. The island sets
 * `data-year`, `data-base` and `data-landmarks` on the shell; the line switches its parts with CSS only, so the Hero_Image
 * line (Req 31.3) is the same server-rendered text before the engine loads.
 *
 * Rendered by MapShell after the Panel, so its links come last in the focus order (design section 12), in a
 * complementary landmark of its own. Fixed at its final place over the backdrop, so it never moves anything
 * (Req 29.12). Plain links to the licence and the dataset: nothing is requested from another host.
 */
export function AttributionLine() {
  return (
    <aside className={styles.line} aria-label="Map credits" data-attribution-line="">
      <p className={`${styles.chip} ${styles.photo}`}>
        {/* The one survey in view (no today aerial since 30 Nov 2026); the island sets data-year on the shell. */}
        <span className={styles.y1951}>Aerial survey 1951</span>
        {/* nyc-map task 25: the 1951 aerial covers the whole city, the 1924 one is drawn for Manhattan only. */}
        <span className={styles.y1924}>Aerial survey 1924 (Manhattan only)</span> · © City of New York,{" "}
        <a href={CC_BY_URL} aria-label="CC BY 4.0 licence text" rel="license noopener noreferrer">
          CC BY 4.0
        </a>{" "}
        · Streets: U.S. Census Bureau TIGER/Line · Building years:{" "}
        <a href={PLUTO_URL} aria-label="NYC PLUTO on NYC Open Data" rel="noopener noreferrer">
          NYC PLUTO
        </a>
        , NYC Open Data · Census: National Archives
        <span className={styles.landmarks}> · Landmarks: sources on each card</span>
      </p>
      {/* The Drawn_Map (nyc-map Req 58): its own sources. Shown instead of the line above while the Base is Map. */}
      <p className={`${styles.chip} ${styles.drawn}`}>
        Map: U.S. Census TIGER/Line 2024, 1950 shoreline from the City of New York 1951 aerial · Census: National Archives
        <span className={styles.landmarks}> · Landmarks: sources on each card</span>
      </p>
    </aside>
  );
}
