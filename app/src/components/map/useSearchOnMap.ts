"use client";

import { useEffect, useRef } from "react";
import type { SearchState } from "@/lib/ui/orchestrator";

const REDUCED = "(prefers-reduced-motion: reduce)";

/**
 * A Search on Map_Home drives the map (nyc-map task 8.3; Req 17.1 to 17.6): when its Resolve_Response arrives for a
 * Manhattan address, the overlay (every candidate district, the Pin) goes to the MapController and the map flies to the
 * Landing_Camera, once per Search; the Pin_Tag gains "· APRIL 1950" when the Lookup finds the record. Back on the Home
 * content (`cleared`), the overlay is removed and the camera stays. The map never drives the answer (Req 17.15).
 *
 * The overlay and camera code (lib/map/searchOnMap.ts, camera.ts, overlay.ts) is imported only when a Search has a
 * Resolve_Response, so none of it is in Map_Home's first-load JS (Req 29.6).
 */
export function useSearchOnMap(state: SearchState | null, cleared: boolean): void {
  const flewFor = useRef<number | null>(null);
  const drew = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const r = state?.resolve ?? null;
    const active = !cleared && state !== null && r !== null && r.city === "manhattan";
    if (!active && !drew.current) return; // nothing was ever drawn: load nothing
    let stale = false;
    void Promise.all([import("@/lib/map/searchOnMap"), import("@/lib/map/camera"), import("@/lib/map/controller")]).then(
      ([m, cam, ctl]) => {
        if (stale) return;
        const v = { width: window.innerWidth, height: window.innerHeight };
        const controller = ctl.getMapController({ camera: cam.HOME_CAMERA[cam.viewportClass(v)] });
        if (!active || !state || !r) {
          if (controller.getState().overlay !== ctl.EMPTY_OVERLAY) controller.setOverlay(ctl.EMPTY_OVERLAY);
          drew.current = false;
          return;
        }
        controller.setOverlay(m.searchOverlay(r, state.input.address, state.result?.outcome ?? null));
        drew.current = true;
        if (flewFor.current === state.searchId) return;
        const camera = m.searchCamera(r, v);
        if (!camera) return;
        flewFor.current = state.searchId;
        controller.flyTo(camera, {
          reducedMotion: window.matchMedia?.(REDUCED).matches ?? false,
          announce: m.mapMovedText(state.input.address, r.candidates.map((c) => c.ed)),
        });
      },
    );
    return () => {
      stale = true;
    };
  }, [state, cleared]);
}
