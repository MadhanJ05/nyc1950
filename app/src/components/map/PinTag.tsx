"use client";

/**
 * The DOM text that follows the map (nyc-map Req 13.6, 13.9, 13.12; design sections 5 and 5.5): the Pin_Tag (Data_Font
 * small caps, `--sepia` on a `--paper` chip right of the Pin), the Vanished_Label of a record's Vanished_Segment
 * (`--oxblood` on `--paper`, at the segment's midpoint) and the Lamp_Glow of the MapBackdrop.
 *
 * Positioned from the `then` map's `project()` in its `render` handler, which runs inside MapLibre's animation frame:
 * one write per frame, transforms and CSS variables only, no layout read, so nothing shifts (CLS 0). The texts come
 * from `MapController.overlay` (the address text and Map_Data names only, never a Person_Record value). Both chips are
 * `aria-hidden`: the Panel states the address and the Vanished_Label in text (Req 27.1).
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MapController } from "@/lib/map/controller";
import { lineMidpoint, vanishedLine } from "@/lib/map/overlay";
import styles from "./PinTag.module.css";

export function PinTag({ map, controller }: { map: MapLibreMap; controller: MapController }) {
  const [overlay, setOverlay] = useState(() => controller.getState().overlay);
  const tagRef = useRef<HTMLSpanElement>(null);
  const vanishedRef = useRef<HTMLSpanElement>(null);

  useEffect(() => controller.subscribeTo((s) => s.overlay, setOverlay), [controller]);

  const pin = overlay.pin;
  const line = overlay.vanished ? vanishedLine(overlay.vanished.geometry) : null;
  const mid = line ? lineMidpoint(line) : null;

  useLayoutEffect(() => {
    const glow = map.getContainer().closest("[data-map-backdrop]")?.querySelector<HTMLElement>("[data-lamp-glow]") ?? null;
    const write = (): void => {
      if (pin) {
        const p = map.project([pin.lon, pin.lat]);
        if (tagRef.current) tagRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
        glow?.style.setProperty("--pin-x", `${p.x}px`);
        glow?.style.setProperty("--pin-y", `${p.y}px`);
      }
      if (mid && vanishedRef.current) {
        const p = map.project(mid);
        vanishedRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
      }
    };
    write();
    if (glow) glow.dataset.on = pin ? "true" : "false";
    map.on("render", write);
    return () => {
      map.off("render", write);
      if (glow) glow.dataset.on = "false";
    };
  }, [map, pin, mid?.[0], mid?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {pin && pin.tag ? (
        // Keyed by the Pin, so a new Search's tag makes its entrance (task 8.3), only on a map already live: a direct
        // load shows it at once.
        <span key={`${pin.lon},${pin.lat}`} ref={tagRef} className={styles.anchor} aria-hidden="true" data-pin-tag="">
          <span className={`${styles.tag} ${controller.getState().firstFrame ? styles.enter : ""}`}>{pin.tag}</span>
        </span>
      ) : null}
      {mid && overlay.vanished?.label ? (
        <span ref={vanishedRef} className={styles.anchor} aria-hidden="true" data-vanished-label="">
          <span className={styles.vanished}>{overlay.vanished.label}</span>
        </span>
      ) : null}
    </>
  );
}
