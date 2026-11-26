import type { CSSProperties, ReactNode } from "react";
import { Grain } from "@/components/Grain/Grain";
import type { HeroPicture } from "@/lib/map/heroPicture";
import type { MapWorld } from "@/lib/map/world";
import styles from "./MapBackdrop.module.css";

/**
 * The ground under every Map_App screen (nyc-map Req 12.1, 12.3, 14.1, 29.3; design section 4). It is fixed to the
 * viewport and sized by `inset: 0`, so it reserves the whole viewport from the first paint and nothing shifts (Req 29.12).
 *
 * Bottom to top: the `--ink` ground, with the Hero_Image on Map_Home only; the MapIsland mount (task 5.4); the
 * vignette (not on the Map_Exhibition, Req 24.3); the film grain. The vignette and the grain take no pointer events.
 * `hero` is built on the server (`heroPicture()`), so this component carries no hero geometry code.
 *
 * It is the Map_View's named region (design section 12, Req 27.2), so the map canvas, the zoom buttons and the
 * Map_Notice sit in a landmark. The name gives the 1951 Then_Layer for now; the Year_Switch and the districts in view
 * extend it in later tasks.
 */
export function MapBackdrop({ world, hero, children }: { world: MapWorld; hero: HeroPicture; children?: ReactNode }) {
  const style = { "--hero-pos-desktop": hero.position.desktop, "--hero-pos-mobile": hero.position.mobile } as CSSProperties;
  return (
    <div
      className={styles.backdrop}
      role="region"
      aria-label="Aerial map of Manhattan, 1951"
      aria-describedby="map-view-desc"
      data-map-backdrop={world}
      style={style}
    >
      {/* Task 16.1: the layers on and the Landmarks in view, written by the live map (lib/map/live.ts attachRegion). */}
      <p id="map-view-desc" className="visually-hidden" data-map-desc="" />
      <div className={styles.ground} aria-hidden="true">
        {world === "home" ? (
          <picture className={styles.picture} data-hero-image="">
            {hero.sources.map((s) => (
              <source key={s.srcSet} media={s.media} type={s.type} srcSet={s.srcSet} width={s.width} height={s.height} />
            ))}
            <img
              className={styles.hero}
              src={hero.img.src}
              width={hero.img.width}
              height={hero.img.height}
              alt=""
              fetchPriority="high"
              draggable={false}
            />
          </picture>
        ) : null}
      </div>
      {/* MapIsland mount point: the `(map)` layout passes the MapIslandLoader here (task 5.4). */}
      <div className={styles.island} data-map-island-mount="">
        {children}
      </div>
      {/* Lamp_Glow: PinTag moves it to the Pin with --pin-x / --pin-y and shows it while a Pin is drawn. */}
      {world === "exhibition" ? null : <div className={styles.glow} aria-hidden="true" data-lamp-glow="" data-on="false" />}
      {world === "exhibition" ? null : <div className={styles.vignette} aria-hidden="true" data-map-vignette="" />}
      <Grain />
    </div>
  );
}
