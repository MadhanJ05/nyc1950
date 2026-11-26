"use client";

import { useSelectedLayoutSegments } from "next/navigation";
import type { ReactNode } from "react";
import type { HeroPicture } from "@/lib/map/heroPicture";
import { mapWorld } from "@/lib/map/world";
import { MapBackdrop } from "./MapBackdrop";

/**
 * Chooses the MapBackdrop world from the route below the `(map)` layout. The layout stays mounted across client
 * navigations, so this is the one place that knows whether the current screen is Map_Home, a Map_Record or the
 * Map_Exhibition; the server render of each route already carries the right ground.
 */
export function MapBackdropRoute({ hero, children }: { hero: HeroPicture; children?: ReactNode }) {
  const world = mapWorld(useSelectedLayoutSegments());
  return (
    <MapBackdrop world={world} hero={hero}>
      {children}
    </MapBackdrop>
  );
}
