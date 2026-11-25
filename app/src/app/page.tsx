import Link from "next/link";
import { HeroIntro } from "@/components/HeroIntro/HeroIntro";
import { HomeSearch } from "@/components/HomeSearch/HomeSearch";
import { SearchApp } from "@/components/SearchApp/SearchApp";
import { Shell } from "@/components/Shell/Shell";
import { Door } from "@/components/Door/Door";
import { HomePrint } from "@/components/HomePrint/HomePrint";
import { assetVersions } from "@/lib/content/assetVersions";
import { HOODS, loadExhibition } from "@/lib/content/exhibition";
import { buildTimeFixtureMode } from "@/lib/fixtures/serverMode";
import { FIXTURE_STRIP_PAGES } from "@/lib/ui/reel";
import styles from "./page.module.css";

// Home on the Reading_Room surface: the question, the address form and the way into the two exhibitions.
// The two doors lead to the Exhibition_Pages; each shows one sourced sentence of the page text. SearchApp runs the Search that the form starts and, when it ends
// with a record, shows the record in place of this hero.
export default async function Home() {
  const [versions, doors] = await Promise.all([assetVersions(), Promise.all(HOODS.map((h) => loadExhibition(h)))]);
  return (
    <Shell surface="room" modeAt="build">
      <SearchApp mode="home" versions={versions} standIns={buildTimeFixtureMode() === "on" ? FIXTURE_STRIP_PAGES : null}>
      <section className={`wrap ${styles.hero}`} aria-labelledby="question">
        <div className={styles.printWrap}>
          <HomePrint />
        </div>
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
        <div className={styles.search}>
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
    </Shell>
  );
}
