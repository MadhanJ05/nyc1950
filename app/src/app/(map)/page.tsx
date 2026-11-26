import Link from "next/link";
import { Door } from "@/components/Door/Door";
import { Footer } from "@/components/Footer/Footer";
import { MapSearch } from "@/components/map/MapSearch";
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
      <SearchApp mode="home" versions={versions} standIns={buildTimeFixtureMode() === "on" ? FIXTURE_STRIP_PAGES : null}>
        <section className={styles.hero} aria-labelledby="question" data-home-card="">
          <p className={`label ${styles.eyebrow}`}>1950 census · Manhattan</p>
          <h1 id="question" className={styles.question}>
            Who lived here <em>before you?</em>
          </h1>
          <p className={`lede ${styles.lede}`}>
            Type a Manhattan address. We read the original 1950 census page, in the enumerator&rsquo;s own handwriting,
            and bring back the people who lived there.
          </p>
          <div className={styles.search} data-map-search-field="">
            <MapSearch />
          </div>
          <nav className={styles.explore} aria-label="Explore">
            <p className="label">Or begin with a neighborhood that was erased</p>
            <ul className={styles.doors}>
              <li>
                <Door
                  href={`/erased/${sanJuanHill.info.slug}`}
                  name={sanJuanHill.info.name}
                  city={sanJuanHill.info.cityName}
                  sentence={sanJuanHill.door}
                />
              </li>
            </ul>
            <p className={styles.more}>
              <Link href="/how-it-works">How it works</Link>
            </p>
          </nav>
        </section>
      </SearchApp>
      {/* The old Shell's footer (credits and the Report_Link), stacked for the Panel; task 16.3 owns the Panel foot. */}
      <Footer layout="panel" />
    </>
  );
}
