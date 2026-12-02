import Link from "next/link";
import { Footer } from "@/components/Footer/Footer";
import { MapPlaceFacts, MapSearch, MapSearchBar } from "@/components/map/MapSearch";
import { SearchApp } from "@/components/SearchApp/SearchApp";
import { assetVersions } from "@/lib/content/assetVersions";
import { loadExhibition } from "@/lib/content/exhibition";
import { buildTimeFixtureMode } from "@/lib/fixtures/serverMode";
import { FIXTURE_STRIP_PAGES } from "@/lib/ui/reel";
import styles from "./page.module.css";

/**
 * Map_Home (nyc-map tasks 5.8 and 8.1; Req 12.1, 14.1, 15, 16, 29.5, 37.2). Statically prerendered. The `(map)` layout's
 * MapShell draws the Hero_Image behind the Panel and loads the MapIsland on the first Map_Intent; this page fills the
 * Panel slot with the Home_Card: the question, the lede, the Map_Search_Field (one Manhattan address field, "Search
 * 1950", one Try_Chip), the San Juan Hill door with its one sourced sentence, and the How_It_Works link. No Boston chip,
 * door or Suggestion (Req 15.3); a Boston address typed into the field goes to the Boston Record_URL (Req 16.4).
 * `data-map-search-field` makes focus or input in the form a Map_Intent.
 */
export default async function MapHome() {
  const [versions, sanJuanHill] = await Promise.all([assetVersions(), loadExhibition("san-juan-hill")]);
  return (
    <>
      <SearchApp
        mode="home"
        versions={versions}
        standIns={buildTimeFixtureMode() === "on" ? FIXTURE_STRIP_PAGES : null}
        bar={
          <div className={styles.bar} data-map-search-field="">
            <MapSearchBar />
          </div>
        }
        facts={<MapPlaceFacts />}
      >
        {/* The compact Home_Card (Req 61.3, 29 Nov 2026): the question, one sentence, the search, one row of chips; the
            map stays the page. */}
        <section className={styles.hero} aria-labelledby="question" data-home-card="">
          <h1 id="question" className={`${styles.question} ${styles.intro}`}>
            Walk New York <em>in 1950.</em>
          </h1>
          <p className={`lede ${styles.lede} ${styles.intro}`}>
            Every street under its 1950 name, the 1951 aerial survey and a photograph of its buildings from 1939–41.
            Tap any building, or type a Manhattan address to meet the people who lived there in April 1950.
          </p>
          <div className={styles.search}>
            <MapSearch />
          </div>
          <nav className={`${styles.explore} ${styles.intro}`} aria-label="Explore">
            <ul className={styles.chips}>
              <li>
                <Link className={styles.door} href={`/erased/${sanJuanHill.info.slug}`} title={sanJuanHill.door}>
                  <span className={styles.doorName}>{sanJuanHill.info.name}</span>
                  <span className={styles.doorNote}>erased for Lincoln Center</span>
                  <span aria-hidden="true">&rarr;</span>
                </Link>
              </li>
              <li>
                <Link className={styles.more} href="/how-it-works">
                  How it works
                </Link>
              </li>
            </ul>
          </nav>
        </section>
      </SearchApp>
      {/* The old Shell's footer (credits and the Report_Link), stacked for the Panel; task 16.3 owns the Panel foot. */}
      <Footer layout="compact" />
    </>
  );
}
