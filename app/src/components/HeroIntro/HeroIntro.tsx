"use client";

import type { ReactNode } from "react";
import { useSearch } from "@/components/SearchApp/SearchApp";
import styles from "./HeroIntro.module.css";

/**
 * The hero's eyebrow, heading and intro paragraph (Req 2.8). While a Search is running they collapse (height and
 * opacity, 400 ms, the Design_Tokens easing), so that the form, the Ledger_Line and the whole Reel fit in the first
 * viewport; they come back when the Search ends without a record or is cancelled. The collapsed block is `inert`, so
 * it takes no focus and is not read. The form state lives in the form: this component only reads `running`.
 */
export function HeroIntro({ children }: { children: ReactNode }) {
  const { running } = useSearch();
  return (
    <div className={styles.intro} data-collapsed={running ? "" : undefined} inert={running}>
      <div className={styles.inner}>{children}</div>
    </div>
  );
}
