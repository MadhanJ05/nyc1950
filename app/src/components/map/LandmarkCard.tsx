"use client";

import { useEffect, useRef, useState } from "react";
import { compareView, HOME_CAMERA, mapPadding, viewportClass, type LonLat } from "@/lib/map/camera";
import { getMapController, type Card } from "@/lib/map/controller";
import manifest from "@/lib/map/dataManifest.json";
import type { MapWorld } from "@/lib/map/world";
import { backLabel } from "@/lib/map/backLabel";
import { BackLink } from "./PlaceCard";
import { ShareButton } from "./ShareButton";
import styles from "./PlaceCard.module.css";

export interface LandmarkProps {
  id: string;
  /** The Landmark's name as the card heading shows it; `title` is the drawn label (Latin-1 only). */
  name: string;
  title: string;
  /** Its name today (card text). */
  today: string | null;
  kind: string;
  status_1950: string | null;
  fate: string | null;
  built: string | null;
  note: string | null;
  confidence: string | null;
  from_route?: boolean;
  sources: string;
  min_zoom?: number;
  /** The feature's geometry, kept for the Compare_Action (task 13.6). */
  geometry?: { type: string; coordinates: unknown };
}

/** The point a Landmark is compared at: its Point, or the middle vertex of its longest line. */
export function landmarkTarget(g: LandmarkProps["geometry"]): LonLat | null {
  if (!g) return null;
  if (g.type === "Point") return g.coordinates as LonLat;
  const lines = (g.type === "MultiLineString" ? g.coordinates : g.type === "LineString" ? [g.coordinates] : []) as LonLat[][];
  const longest = lines.reduce<LonLat[]>((a, b) => (b.length > a.length ? b : a), []);
  return longest.length ? longest[Math.floor(longest.length / 2)] : null;
}

/** The fixed strings of the Landmark_Card (Req 50.2). */
export const LANDMARK_TEXT = {
  medium: "Some details are less certain; see the sources.",
  route: "Route drawn along today's streets from the 1950 description; approximate.",
  close: "Close",
  loading: "Looking up this landmark",
  compare: "Compare with today",
} as const;

/** The 1950 status line of each `status_1950` (a fixed string, Req 50.2). */
export const LANDMARK_STATUS: Readonly<Record<string, string>> = Object.freeze({
  standing: "Standing in April 1950",
  operating: "Operating in April 1950",
  under_construction: "Under construction in April 1950",
});

let cache: Promise<Map<string, LandmarkProps>> | null = null;

/** The Landmark_Set's features by id, fetched once from our origin (the map's worker already fetched the same file). */
function landmarks(): Promise<Map<string, LandmarkProps>> {
  const file = (manifest as Record<string, unknown>).landmarks;
  cache ??= typeof file === "string"
    ? fetch(`/map-data/${file}`)
        .then((r) => r.json())
        .then((fc: { features: { properties: LandmarkProps & { nb?: boolean }; geometry?: LandmarkProps["geometry"] }[] }) =>
          new Map(fc.features.filter((f) => !f.properties.nb).map((f) => [f.properties.id, { ...f.properties, geometry: f.geometry }])),
        )
    : Promise.resolve(new Map());
  return cache;
}

/**
 * The Landmark_Card (nyc-map task 7.12; Req 50): only Landmark_Set text and the fixed strings above. Close or Escape
 * shows the Panel content again.
 */
export function LandmarkCard({ world = "home", segments = null }: { world?: MapWorld; segments?: readonly string[] | null }) {
  const back = backLabel(segments);
  const controller = getMapController({ camera: HOME_CAMERA[viewportClass({ width: window.innerWidth, height: window.innerHeight })] });
  const [card, setCard] = useState<Card>(() => controller.getState().card);
  const [lm, setLm] = useState<LandmarkProps | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => controller.subscribeTo((s) => s.card, setCard), [controller]);
  const id = card.kind === "landmark" ? card.id : null;
  useEffect(() => {
    let live = true;
    setLm(null);
    if (id) void landmarks().then((m) => live && setLm(m.get(id) ?? null));
    return () => {
      live = false;
    };
  }, [id]);
  // No scroll: the Bottom_Sheet's position is the SheetHandle's (it goes to half as a card opens), not the focus's.
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), [id, lm]);
  const close = (): void => {
    controller.closeCard();
    document.querySelector<HTMLElement>("[data-map-island] canvas")?.focus();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!id) return null;
  let sources: { title: string; url: string }[] = [];
  try {
    sources = lm ? JSON.parse(lm.sources) : [];
  } catch {
    sources = [];
  }
  return (
    <section className={styles.card} aria-labelledby="landmark-heading" data-landmark-card={id}>
      {back ? <BackLink label={back} onClick={close} /> : null}
      <div className={styles.top}>
        <p className={`label ${styles.eyebrow}`}>1950 landmark</p>
        <button type="button" className={styles.close} onClick={close} aria-label={LANDMARK_TEXT.close}>
          <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 14 14">
            <path d="M2 2l10 10M12 2L2 12" />
          </svg>
        </button>
      </div>
      <h2 id="landmark-heading" ref={headingRef} tabIndex={-1} className={styles.heading} aria-live="polite">
        {lm ? lm.name : LANDMARK_TEXT.loading}
      </h2>
      {lm ? (
        <>
          {lm.today ? <p className={styles.text}>Today: {lm.today}</p> : null}
          {lm.status_1950 && LANDMARK_STATUS[lm.status_1950] ? <p className={styles.year}>{LANDMARK_STATUS[lm.status_1950]}</p> : null}
          {lm.built ? <p className={styles.text}>Built {lm.built}</p> : null}
          {lm.fate ? <p className={styles.text}>{lm.fate}</p> : null}
          {lm.note ? <p className={styles.text}>{lm.note}</p> : null}
          {lm.confidence === "medium" ? <p className={styles.text}>{LANDMARK_TEXT.medium}</p> : null}
          {lm.from_route ? <p className={styles.text}>{LANDMARK_TEXT.route}</p> : null}
          {sources.length ? (
            <ul className={styles.sources}>
              {sources.map((s) => (
                <li key={s.url}>
                  <a href={s.url} rel="noopener noreferrer">
                    {s.title}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          {landmarkTarget(lm.geometry) ? (
            <button
              type="button"
              className={styles.secondaryAction}
              onClick={() => {
                const at = landmarkTarget(lm.geometry);
                if (!at) return;
                const v = { width: window.innerWidth, height: window.innerHeight };
                const s = controller.getState();
                const c = compareView(at, s.camera.zoom, lm.min_zoom ?? 15, s.yearView, v, mapPadding(v, "half"));
                // A card move: instant under reduced motion and on the Map_Exhibition (Req 24.10).
                const still = (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false) || world === "exhibition";
                if (c.yearView !== s.yearView) controller.setYearView(c.yearView);
                controller.setDivider(c.divider);
                controller.flyTo(c.camera, { reducedMotion: still });
              }}
              data-compare-action=""
            >
              {LANDMARK_TEXT.compare}
            </button>
          ) : null}
          <ShareButton />
        </>
      ) : null}
    </section>
  );
}
