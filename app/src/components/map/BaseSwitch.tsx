"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { MapController } from "@/lib/map/controller";
import { pressAndHold } from "@/lib/map/press";
import styles from "./BaseSwitch.module.css";

/**
 * The Base_Switch group on the map (nyc-map Req 57, 60; design 24.5): a labelled group of `aria-pressed` buttons at the
 * map's top right: "Photo" and "Map" (the Base, Req 60), and in Photo "Show original" (Req 57). Map_Controls, not
 * Choice_Controls (Req 60.4); the URL carries the Base (`base=map`). Absolutely positioned at a fixed size, so showing it moves nothing (Req 29.12).
 *
 * "Show original": a click (or Enter or Space) toggles the Original_View; a pointer held 250 ms or more shows it while
 * held and restores the previous state on release (Req 57.3).
 */
export function BaseSwitch({ controller }: { controller: MapController }) {
  const [base, setBase] = useState(() => controller.getState().base);
  const [original, setOriginal] = useState(() => controller.getState().original);
  useEffect(() => {
    const offs = [controller.subscribeTo((s) => s.base, setBase), controller.subscribeTo((s) => s.original, setOriginal)];
    setBase(controller.getState().base);
    setOriginal(controller.getState().original);
    return () => offs.forEach((off) => off());
  }, [controller]);
  const before = useRef(false);
  const suppressClick = useRef(false);
  const press = useMemo(
    () =>
      pressAndHold((on) => {
        if (on) {
          before.current = controller.getState().original;
          controller.setOriginal(true);
        } else {
          controller.setOriginal(before.current);
        }
      }),
    [controller],
  );
  return (
    <div className={styles.group} role="group" aria-label="Base map" data-map-control="base">
      <div className={styles.segment}>
        {(["photo", "map"] as const).map((b) => (
          <button
            key={b}
            type="button"
            className={`${styles.chip} ${styles.current}`}
            aria-pressed={base === b}
            aria-label={`Base map: ${b === "photo" ? "Photo" : "Map"}`}
            data-base={b}
            onClick={() => controller.setBase(b)}
          >
            {b === "photo" ? "Photo" : "Map"}
          </button>
        ))}
      </div>
      {base === "photo" ? (
        <button
          type="button"
          className={`${styles.chip} ${styles.current}`}
          aria-pressed={original}
          data-original=""
          onPointerDown={(e) => {
            if (e.button === 0) press.down();
          }}
          onPointerUp={() => {
            suppressClick.current = press.up();
          }}
          onPointerLeave={() => press.cancel()}
          onPointerCancel={() => press.cancel()}
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            controller.setOriginal(!controller.getState().original);
          }}
        >
          Show original
        </button>
      ) : null}
    </div>
  );
}
