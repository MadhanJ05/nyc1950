import type { Metadata } from "next";
import { Shell } from "@/components/Shell/Shell";
import styles from "./page.module.css";

export const metadata: Metadata = { title: "How it works" };

// Stub on the Record_Surface, so both surfaces can be checked. The method, the measured accuracy numbers, the
// data sources and the privacy notes arrive in a later group.
export default function HowItWorks() {
  return (
    <Shell surface="paper" current="how-it-works" modeAt="build">
      <article className={`wrap ${styles.page}`} aria-labelledby="title">
        <p className="label">Method and sources</p>
        <h1 id="title" className={styles.title}>
          How it <em>works</em>
        </h1>
        <p className={`lede ${styles.lede}`}>
          How each page is read, how accurate the readings are, where the data comes from, and how a person asks
          to be removed.
        </p>
      </article>
    </Shell>
  );
}
