"use client";

import { useEffect } from "react";
import type { Candidate } from "@/lib/resolver/types";

/**
 * The Map_Exhibition's map (nyc-map task 15.1; Req 24.1 to 24.3): the 20 Showcase_EDs as the overlay, the camera on
 * their Frame_Box, the Divider at 50; a jump, never a Flight. Renders nothing; the map code is imported on the client.
 */
export function MapExhibition({ districts }: { districts: { ed: string; sides: string[]; geometry: Candidate["geometry"] }[] }) {
  useEffect(() => {
    let stale = false;
    void Promise.all([import("@/lib/map/camera"), import("@/lib/map/controller"), import("@/lib/map/cameraUrl")]).then(([cam, ctl, u]) => {
      if (stale) return;
      const v = { width: window.innerWidth, height: window.innerHeight };
      // Below 900 px the page opens with the Bottom_Sheet at peek, so the frame fills the map above it. A shared link's
      // Camera_URL camera wins, as on a Map_Record (Req 23.7).
      const frame =
        u.parseCameraQuery(window.location.search).camera ?? cam.fitCamera(cam.frameBox(cam.DEMO_AREAS.sanJuanHill), v, cam.mapPadding(v, "peek"));
      const controller = ctl.getMapController({ camera: frame, divider: ctl.DIVIDER_START.exhibition });
      controller.setOverlay({ districts, pin: null, vanished: null });
      controller.setDivider(ctl.DIVIDER_START.exhibition);
      controller.flyTo(frame, { reducedMotion: true });
    });
    return () => {
      stale = true;
    };
  }, [districts]);
  return null;
}
