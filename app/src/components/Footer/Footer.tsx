import Link from "next/link";
import styles from "./Footer.module.css";

/**
 * The footer of every screen: data credits, the Kiro credit and the Report_Link. `layout="panel"` stacks it for the
 * 424 px Map_App Panel, whatever the viewport width, and leaves the side margins to the Panel. `layout="compact"` is
 * the links row alone, for the compact Home_Card.
 */
export function Footer({ layout = "page" }: { layout?: "page" | "panel" | "compact" }) {
  // The compact Home_Card's foot (nyc-map Req 61.3): the two links on one small row. The data credits are on the
  // Attribution_Line and How it works, so the card stays short enough to leave the map in view.
  if (layout === "compact") {
    return (
      <footer className={`${styles.footer} ${styles.compact}`}>
        <ul className={styles.links}>
          <li>
            <Link href="/report">Report an error or request removal</Link>
          </li>
          <li>
            <a href="https://kiro.dev" rel="noopener noreferrer">
              Built with Kiro
            </a>
          </li>
        </ul>
      </footer>
    );
  }
  return (
    <footer className={layout === "panel" ? `${styles.footer} ${styles.panel}` : styles.footer}>
      <div className={layout === "panel" ? styles.inner : `wrap ${styles.inner}`}>
        <div className={styles.credits}>
          <p className={styles.line}>
            Every name is set as the enumerator wrote it, with the sheet and line it came from.
          </p>
          <ul className={styles.sources}>
            <li>
              Page images: U.S. National Archives 1950 census population schedules via AWS Open Data
            </li>
            <li>Maps: U.S. Census Bureau TIGER/Line 2024</li>
          </ul>
        </div>
        <ul className={styles.links}>
          <li>
            <Link href="/report">Report an error or request removal</Link>
          </li>
          <li>
            <a href="https://kiro.dev" rel="noopener noreferrer">
              Built with Kiro
            </a>
          </li>
        </ul>
      </div>
    </footer>
  );
}
