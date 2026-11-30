import Link from "next/link";
import type { ReactNode } from "react";
import { FixtureBadge } from "@/components/FixtureBadge/FixtureBadge";
import { heroPicture } from "@/lib/map/heroPicture";
import { AttributionLine } from "./AttributionLine";
import { MapBackdropRoute } from "./MapBackdropRoute";
import { LandmarksInView } from "./LandmarksInView";
import { PanelRouter } from "./PanelRouter";
import { SheetHandle } from "./SheetHandle";
import { ShellSearch } from "./ShellSearch";
import { SkipLink } from "./SkipLink";
import styles from "./MapShell.module.css";

/**
 * The frame of every Map_App screen, mounted once by `app/src/app/(map)/layout.tsx` (nyc-map design "Route layout",
 * section 4). A server component: the skip link, the MapBackdrop (Hero_Image or `--ink` ground, vignette, grain) with
 * the MapIsland mount, and the Panel slot with the brand line and `<main id="main">` holding the page content.
 *
 * `island` is the MapIsland mount slot; task 5.4 passes the `next/dynamic` island. Because the layout persists, the
 * island, its camera and its loaded Map_Data survive client navigation between the map routes.
 *
 * `fixtures`: the "Fixture data" badge (Req 15.5, experience Req 24.7) at the top of the Panel. The layout decides it on
 * the server from the environment the page is rendered in (`buildTimeFixtureMode()`), so Map_Home stays prerendered.
 * The Attribution_Line comes after the Panel, so its link is last in the focus order.
 */
export function MapShell({ children, island, fixtures = false }: { children: ReactNode; island?: ReactNode; fixtures?: boolean }) {
  return (
    <div className={styles.shell} data-map-shell="" data-fixtures={fixtures ? "on" : undefined}>
      <SkipLink className={styles.skip} />
      {/* The Panel comes before the map in the DOM, for the focus order of Req 27.3; the map is fixed behind it. */}
      <div className={styles.panel} data-panel-slot="">
        <SheetHandle />
        {fixtures ? (
          <div className={styles.badge}>
            <FixtureBadge />
          </div>
        ) : null}
        <header className={styles.brand}>
          <Link href="/" className={styles.brandLink}>
            The Previous Occupants
          </Link>
          <span className={styles.place}>New York · 1950</span>
        </header>
        {/* The persistent search bar of a Map_Record and the Map_Exhibition (Req 61.9); Map_Home draws its own. */}
        <ShellSearch />
        <main id="main" tabIndex={-1} className={styles.main}>
          <PanelRouter foot={<LandmarksInView />}>{children}</PanelRouter>
        </main>
      </div>
      <MapBackdropRoute hero={heroPicture()}>{island}</MapBackdropRoute>
      {/* The polite region of the map's own announcements (Req 17.13), written by the MapIsland. */}
      <p className="visually-hidden" role="status" aria-live="polite" data-map-moved="" />
      <AttributionLine />
    </div>
  );
}
