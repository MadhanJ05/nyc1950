import type { ReactNode } from "react";
import { MapIslandLoader } from "@/components/map/MapIslandLoader";
import { MapShell } from "@/components/map/MapShell";
import { buildTimeFixtureMode } from "@/lib/fixtures/serverMode";
import { toneVersion } from "@/lib/tiles/tone";

/**
 * The `(map)` route group layout (nyc-map design "Route layout"): mounts MapShell once for Map_Home, the Manhattan
 * Map_Record and the Map_Exhibition, so client navigation between them keeps the MapIsland, its camera and its loaded
 * Map_Data. It nests inside the root layout (one root layout, so no full page reload between groups). Map_Home's
 * `page.tsx` is here (task 5.8); `record/manhattan/[slug]/page.tsx` and `erased/san-juan-hill/page.tsx` move in later;
 * the static `manhattan` and `san-juan-hill` segments are matched before the dynamic `[city]` and `[hood]` ones.
 *
 * The island slot holds the MapIslandLoader (task 5.4). The Tone_Version is computed here, on the server, because
 * lib/tiles/tone.ts imports sharp; the client gets only the 8-hex-digit string for the tile URLs (Req 9.8).
 *
 * The Fixture_Mode badge is decided here too, from the environment the layout is rendered in, with no `connection()`:
 * Map_Home stays statically prerendered, so a server in Fixture_Mode must have been built in it (Req 15.5).
 */
export default function MapLayout({ children }: { children: ReactNode }) {
  return (
    <MapShell fixtures={buildTimeFixtureMode() === "on"} island={<MapIslandLoader toneVersion={toneVersion()} />}>
      {children}
    </MapShell>
  );
}
