"use client";

import { useEffect, useState } from "react";
import { nextSheet, sheetAt, sheetScroll } from "@/lib/map/sheet";
import type { SheetState } from "@/lib/map/camera";
import styles from "./MapShell.module.css";

const MOBILE = "(max-width: 899px)";
const REDUCED = "(prefers-reduced-motion: reduce)";

function go(state: SheetState): void {
  const smooth = !(window.matchMedia?.(REDUCED).matches ?? false);
  window.scrollTo({ top: sheetScroll(state, window.innerHeight), behavior: smooth ? "smooth" : "auto" });
}

/**
 * The Bottom_Sheet handle below 900 px (nyc-map task 14.2; Req 26): "Show more" steps peek -> half -> full, "Show less"
 * back to peek; `aria-expanded` is true only in `full`. A Search starting or a card opening brings the sheet to `half`
 * (Req 26.6), so the answer shows with the map above it. Hidden from 900 px, where the Panel is a column.
 */
export function SheetHandle() {
  const [state, setState] = useState<SheetState>("peek");
  useEffect(() => {
    const on = (): void => setState(sheetAt(window.scrollY, window.innerHeight));
    const half = (e: Event): void => {
      const d = (e as CustomEvent<{ kind?: string }>).detail;
      if (e.type === "po:card" && d?.kind === "none") return;
      if (window.matchMedia?.(MOBILE).matches && sheetAt(window.scrollY, window.innerHeight) === "peek") go("half");
    };
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("po:card", half);
    window.addEventListener("po:search-start", half);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("po:card", half);
      window.removeEventListener("po:search-start", half);
    };
  }, []);
  const label = state === "full" ? "Show less" : "Show more";
  return (
    <button
      type="button"
      className={styles.handle}
      aria-label={label}
      aria-expanded={state === "full"}
      data-sheet={state}
      onClick={() => go(nextSheet(state))}
    >
      <span className={styles.grip} aria-hidden="true" />
    </button>
  );
}
