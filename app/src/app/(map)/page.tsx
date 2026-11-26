import Link from "next/link";
import { Door } from "@/components/Door/Door";
import { Footer } from "@/components/Footer/Footer";
import { HeroIntro } from "@/components/HeroIntro/HeroIntro";
import { HomeSearch } from "@/components/HomeSearch/HomeSearch";
import { SearchApp } from "@/components/SearchApp/SearchApp";
import { assetVersions } from "@/lib/content/assetVersions";
import { HOODS, loadExhibition } from "@/lib/content/exhibition";
import { buildTimeFixtureMode } from "@/lib/fixtures/serverMode";
import { FIXTURE_STRIP_PAGES } from "@/lib/ui/reel";
import styles from "./page.module.css";

/**
 * Map_Home (nyc-map task 5.8; Req 12.1, 14.1, 29.5, 37.2). Statically prerendered. The `(map)` layout's MapShell draws
 * the Hero_Image behind the Panel and loads the MapIsland on the first Map_Intent; this page fills the Panel slot.
 *
 * For now the Panel holds the existing Home content (the question, the address form and the two doors), without its old
 * Reading_Room Shell: MapShell already gives the skip link, the brand line, `<main id="main">` and the one Grain. The
 * Home_Print is not shown here (Req 15.6). The Home_Card and the Map_Search_Field replace this content in task 8.1, and
 * task 8.9 retires the old Home components. `data-map-search-field` makes focus or input in the form a Map_Intent.
 */
export default async function MapHome() {
  const [versions, doors] = await Promise.all([assetVersions(), Promise.all(HOODS.map((h) => loadExhibition(h)))]);
  return (
    <>
      <SearchApp mode="home" versions={versions} standIns={buildTimeFixtureMode() === "on" ? FIXTURE_STRIP_PAGES : null}>
        <section className={styles.hero} aria-labelledby="question">
          <HeroIntro>
            <p className={`label ${styles.eyebrow}`}>1950 census · Manhattan and Boston</p>
            <h1 id="question" className={styles.question}>
              Who lived here <em>before you?</em>
            </h1>
            <p className={`lede ${styles.lede}`}>
              Type an address. We read the original 1950 census page, in the enumerator&rsquo;s own handwriting, and
              bring back the people who lived there.
            </p>
          </HeroIntro>
          <div className={styles.search} data-map-search-field="">
            <HomeSearch />
          </div>
          <nav className={styles.explore} aria-label="Explore">
            <p className="label">Or begin with a neighborhood that was erased</p>
            <ul className={styles.doors}>
              {doors.map((d) => (
                <li key={d.info.slug}>
                  <Door href={`/erased/${d.info.slug}`} name={d.info.name} city={d.info.cityName} sentence={d.door} />
                </li>
              ))}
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
