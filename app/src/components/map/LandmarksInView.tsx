"use client";

import { useEffect, useState } from "react";
import styles from "./LandmarksInView.module.css";

/** Same values as lib/map/landmarksInView.ts; written out so this first-load file imports no map code. */
const IN_VIEW_EVENT = "po:landmarks-in-view";
const OPEN_LANDMARK_EVENT = "po:open-landmark";

type InView = { kind: "off" } | { kind: "none" } | { kind: "list"; items: { id: string; name: string; fate: string | null }[]; more: number };

export const IN_VIEW_TEXT = {
  heading: "Landmarks in view",
  none: "No 1950 landmarks in view.",
  off: "Landmarks are switched off.",
  more: (k: number) => `and ${k} more; zoom in to see them`,
} as const;

/**
 * The Landmarks_In_View (nyc-map task 7.14; Req 51): at the foot of the Panel, so nothing above it moves when it
 * changes; no live region. The live map sends the list (lib/map/live.ts) at most once per 300 ms after the camera stops;
 * nothing shows before the map is live. A link opens that Landmark_Card (its href is the Camera_URL of that card).
 */
/** The last list the live map sent, so a remounted list (PanelRouter's `foot`, task 17.3) shows it at once. */
let lastView: InView | null = null;

export function LandmarksInView() {
  const [view, setView] = useState<InView | null>(() => lastView);
  useEffect(() => {
    const on = (e: Event): void => {
      lastView = (e as CustomEvent<InView>).detail ?? null;
      setView(lastView);
    };
    window.addEventListener(IN_VIEW_EVENT, on);
    return () => window.removeEventListener(IN_VIEW_EVENT, on);
  }, []);
  if (view === null) return null;
  return (
    <section className={styles.inView} aria-labelledby="landmarks-in-view" data-landmarks-in-view={view.kind}>
      <h2 id="landmarks-in-view" className={`label ${styles.heading}`}>
        {IN_VIEW_TEXT.heading}
      </h2>
      {view.kind === "off" ? <p className={styles.text}>{IN_VIEW_TEXT.off}</p> : null}
      {view.kind === "none" ? <p className={styles.text}>{IN_VIEW_TEXT.none}</p> : null}
      {view.kind === "list" ? (
        <>
          <ul className={styles.list}>
            {view.items.map((l) => (
              <li key={l.id}>
                <a
                  href={`?landmark=${l.id}`}
                  aria-label={`${l.name}, 1950 landmark`}
                  onClick={(e) => {
                    e.preventDefault();
                    window.dispatchEvent(new CustomEvent(OPEN_LANDMARK_EVENT, { detail: { id: l.id } }));
                  }}
                >
                  {l.name}
                </a>
                {l.fate ? <span className={styles.fate}>{l.fate}</span> : null}
              </li>
            ))}
          </ul>
          {view.more > 0 ? <p className={styles.text}>{IN_VIEW_TEXT.more(view.more)}</p> : null}
        </>
      ) : null}
    </section>
  );
}
