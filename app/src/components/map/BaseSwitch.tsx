"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { MapController, MapState } from "@/lib/map/controller";
import { pressAndHold } from "@/lib/map/press";
import { openPlaceAt } from "@/lib/map/place";
import { visibleCentre } from "@/lib/map/visible";
import { markerName } from "@/lib/map/exhibitionMarkers";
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
  const base = useSlice(controller, (s) => s.base);
  const original = useSlice(controller, (s) => s.original);
  const then = useSlice(controller, (s) => s.then);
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
      {base === "photo" ? (
        <fieldset className={styles.years} data-year-switch="">
          <legend className="visually-hidden">Aerial year</legend>
          {/* Two years (Req 22.1, amended 30 Nov 2026): the Today view and the Compare_Slider were removed. */}
          {(["1924", "1951"] as const).map((y) => (
            <label key={y} className={`${styles.year} ${styles.current}`} data-checked={then === y ? "true" : undefined}>
              <input
                type="radio"
                name="aerial-year"
                value={y}
                checked={then === y}
                onChange={() => controller.setThen(y)}
                className={styles.radio}
              />
              <span>{y}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}

/** One slice of the MapController's state, re-rendered only when it changes. */
function useSlice<T>(controller: MapController, select: (s: MapState) => T): T {
  const [v, setV] = useState(() => select(controller.getState()));
  useEffect(() => {
    setV(select(controller.getState()));
    return controller.subscribeTo(select, setV);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `select` is a stable inline accessor
  }, [controller]);
  return v;
}

const LAYER_NAMES = { districts: "1950 districts", landmarks: "Landmarks", streets: "Street names", neighbourhoods: "Neighbourhoods" } as const;

export { visibleCentre } from "@/lib/map/visible";

/**
 * "What's here?" (nyc-map task 9.9; Req 45): the Place_Card of the visible map centre, as a tap there would open it; a
 * crosshair (hidden from assistive technology) marks that centre while this button or the map canvas has focus, and
 * Enter on the focused canvas does the same. MapLibre's own keyboard handler pans 100 px with the arrows and zooms one
 * level with `+` and `-` (Req 45.4).
 */
export function WhatsHere({ controller, map }: { controller: MapController; map: MapLibreMap }) {
  const [focus, setFocus] = useState(false);
  const [centre, setCentre] = useState<{ x: number; y: number } | null>(null);
  const here = (): { x: number; y: number } => visibleCentre({ width: window.innerWidth, height: window.innerHeight }, window.scrollY);
  const run = (): void => {
    const p = here();
    const r = map.getCanvas().getBoundingClientRect();
    const at = map.unproject([p.x - r.left, p.y - r.top]);
    void openPlaceAt(controller, { lat: at.lat, lon: at.lng }, { openedBy: "whats_here" });
  };
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const canvas = map.getCanvas();
    const on = (): void => {
      setCentre(here());
      setFocus(true);
    };
    const off = (): void => setFocus(false);
    const key = (e: globalThis.KeyboardEvent): void => {
      if (e.key === "Enter") runRef.current();
    };
    canvas.addEventListener("focus", on);
    canvas.addEventListener("blur", off);
    canvas.addEventListener("keydown", key);
    return () => {
      canvas.removeEventListener("focus", on);
      canvas.removeEventListener("blur", off);
      canvas.removeEventListener("keydown", key);
    };
  }, [map]);
  return (
    <>
      <button
        type="button"
        className={`${styles.chip} ${styles.whatsHere}`}
        onClick={run}
        onFocus={() => {
          setCentre(here());
          setFocus(true);
        }}
        onBlur={() => setFocus(false)}
        data-whats-here=""
      >
        What&rsquo;s here?
      </button>
      {focus && centre ? <span className={styles.focusCrosshair} style={{ left: centre.x, top: centre.y }} aria-hidden="true" data-crosshair="" /> : null}
    </>
  );
}

/**
 * The Exhibition_Markers (nyc-map task 15.2; Req 24.5, 27.6, 27.8): one link per marker, its house number only, named
 * "{house number} {street}, record", opening the Record_URL, in Street_Index order (the DOM order is the keyboard
 * order). Placed over the map with `map.project` on every render, as the Pin_Tag is. None while the overlay has none.
 */
export function ExhibitionMarkers({ controller, map }: { controller: MapController; map: MapLibreMap }) {
  const markers = useSlice(controller, (s) => s.overlay.markers ?? null);
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  useEffect(() => {
    if (!markers || markers.length === 0) return;
    const write = (): void => {
      markers.forEach((m, i) => {
        const a = refs.current[i];
        if (!a) return;
        const p = map.project([m.lon, m.lat]);
        a.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
      });
    };
    write();
    map.on("render", write);
    return () => {
      map.off("render", write);
    };
  }, [map, markers]);
  if (!markers || markers.length === 0) return null;
  return (
    <div className={styles.markers} data-exhibition-markers="">
      {markers.map((m, i) => (
        <a
          key={`${m.house} ${m.street}`}
          ref={(el) => {
            refs.current[i] = el;
          }}
          href={m.href}
          className={styles.marker}
          aria-label={markerName(m)}
          data-exhibition-marker=""
        >
          {m.house}
        </a>
      ))}
    </div>
  );
}

/**
 * The Layers_Control (nyc-map task 7.16; Req 53): a "Layers" button opening four native checkboxes, all on at every
 * load, kept in the MapController for the tab and stored nowhere; "not loading right now" beside a layer whose data
 * failed. Escape closes it and returns focus to the button. The search overlays have no toggle.
 */
export function LayersControl({ controller, map }: { controller: MapController; map?: MapLibreMap }) {
  const toggles = useSlice(controller, (s) => s.toggles);
  const health = useSlice(controller, (s) => s.health);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const panelId = "map-layers-panel";
  // Req 53.4: activating anything outside the open control closes it and returns focus to its button.
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event): void => {
      // Below 900 px the Base_Switch and Year_Switch are shown inside the open menu (Req 61.10): not "outside".
      const inMenu = e.target instanceof Element && e.target.closest('[data-map-control="base"]') !== null;
      if (root.current && e.target instanceof Node && !root.current.contains(e.target) && !inMenu) {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);
  return (
    <div ref={root} className={styles.layers} data-map-control="layers" onKeyDown={(e) => {
      if (e.key === "Escape" && open) {
        setOpen(false);
        button.current?.focus();
      }
    }}>
      <button ref={button} type="button" className={`${styles.chip} ${styles.current} ${styles.layersButton}`} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        Layers
      </button>
      {open ? (
        <fieldset id={panelId} className={styles.layersPanel}>
          <legend className={`label ${styles.layersLegend}`}>Map layers</legend>
          {(Object.keys(LAYER_NAMES) as (keyof typeof LAYER_NAMES)[]).map((k) => (
            <label key={k} className={styles.layerRow}>
              <input type="checkbox" checked={toggles[k]} onChange={(e) => controller.setToggle(k, e.target.checked)} />
              <span>{LAYER_NAMES[k]}</span>
              {health[k] === "unavailable" ? <span className={styles.layerNote}>not loading right now</span> : null}
            </label>
          ))}
        </fieldset>
      ) : null}
      {/* What's here? after the Layers_Control (Req 27.3), shown beside its button by the grid areas. */}
      {map ? <WhatsHere controller={controller} map={map} /> : null}
    </div>
  );
}
