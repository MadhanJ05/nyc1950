import Link from "next/link";
import { HomeSearch } from "@/components/HomeSearch/HomeSearch";
import { Shell } from "@/components/Shell/Shell";
import styles from "./page.module.css";

// Home on the Reading_Room surface: the question, the address form and the way into the two exhibitions.
// The doors (task 7.6) replace the plain links below; the form's submit starts a Search from task 3.13.
export default function Home() {
  return (
    <Shell surface="room">
      <section className={`wrap ${styles.hero}`} aria-labelledby="question">
        <p className={`label ${styles.eyebrow}`}>1950 census · Manhattan and Boston</p>
        <h1 id="question" className={styles.question}>
          Who lived here <em>before you?</em>
        </h1>
        <p className={`lede ${styles.lede}`}>
          Type an address. We read the original 1950 census page, in the enumerator&rsquo;s own handwriting, and
          bring back the people who lived there.
        </p>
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
    </Shell>
  );
}
