import Link from "next/link";
import styles from "./Footer.module.css";

/** The footer of every screen: data credits, the Kiro credit and the Report_Link. */
export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`wrap ${styles.inner}`}>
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
