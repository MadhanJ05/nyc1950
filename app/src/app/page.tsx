import Link from "next/link";
import { HeroIntro } from "@/components/HeroIntro/HeroIntro";
import { HomeSearch } from "@/components/HomeSearch/HomeSearch";
import { SearchApp } from "@/components/SearchApp/SearchApp";
import { Shell } from "@/components/Shell/Shell";
import { assetVersions } from "@/lib/content/assetVersions";
import { buildTimeFixtureMode } from "@/lib/fixtures/serverMode";
import { FIXTURE_STRIP_PAGES } from "@/lib/ui/reel";
import styles from "./page.module.css";

// Home on the Reading_Room surface: the question, the address form and the way into the two exhibitions.
// The doors (task 7.6) replace the plain links below. SearchApp runs the Search that the form starts and, when it ends
// with a record, shows the record in place of this hero.
export default async function Home() {
  const versions = await assetVersions();
  return (
    <Shell surface="room" modeAt="build">
      <SearchApp mode="home" versions={versions} standIns={buildTimeFixtureMode() === "on" ? FIXTURE_STRIP_PAGES : null}>
      <section className={`wrap ${styles.hero}`} aria-labelledby="question">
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
          <p className="label">Or begin with</p>
          <ul className={styles.links}>
            <li>
              <Link href="/erased/west-end">West End, Boston</Link>
            </li>
            <li>
              <Link href="/erased/san-juan-hill">San Juan Hill, Manhattan</Link>
            </li>
            <li>
              <Link href="/how-it-works">How it works</Link>
            </li>
          </ul>
        </nav>
      </section>
      </SearchApp>
    </Shell>
  );
}
