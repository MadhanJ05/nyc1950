"use client";

import { useEffect } from "react";
import type { LookupOutcome } from "@/lib/reader/types";
import type { ResolveResponse } from "@/lib/resolver/types";

/**
 * A server-rendered Map_Record on the map (nyc-map task 11.1; Req 23.1, 23.2): the record's districts and Pin go to the
 * MapController and the camera is the record's Landing_Camera, with no Flight, before the island starts; arriving from
 * another Map_App page (the map already live), the map flies there instead. It renders nothing. The map code is
 * imported here only on the client, after hydration, so none of it is in the record page's first-load JS.
 */
export function MapRecord({
  address,
  resolve,
  outcome,
  lot = null,
}: {
  address: string;
  resolve: ResolveResponse;
  outcome: LookupOutcome;
  /** The Lot_Match read on the server, for the Pin at its centroid (Req 20.8). */
  lot?: { year: number; lat: number; lon: number } | null;
}) {
  useEffect(() => {
    let stale = false;
    void Promise.all([import("@/lib/map/searchOnMap"), import("@/lib/map/camera"), import("@/lib/map/controller"), import("@/lib/map/cameraUrl")]).then(
      ([m, cam, ctl, u]) => {
        if (stale) return;
        const v = { width: window.innerWidth, height: window.innerHeight };
        // Req 23.7: a Camera_URL on the Record_URL is where the map starts, in place of the Landing_Camera.
        const landing = u.parseCameraQuery(window.location.search).camera ?? m.searchCamera(resolve, v);
        const controller = ctl.getMapController({ camera: landing ?? cam.HOME_CAMERA[cam.viewportClass(v)] });
        controller.setOverlay(m.pinAtLotCentroid(m.searchOverlay(resolve, address, outcome), lot));
        if (!landing) return;
        // Before the first live frame the island jumps (a request it hears, or the last one it catches up with when it
        // mounts later); once the map is live, coming from another Map_App page, it flies.
        const live = controller.getState().firstFrame;
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        controller.flyTo(landing, { reducedMotion: reduced || !live });
      },
    );
    return () => {
      stale = true;
    };
  }, [address, resolve, outcome, lot]);
  return null;
}
