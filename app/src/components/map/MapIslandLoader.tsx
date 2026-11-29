"use client";

/**
 * Loads the MapIsland (the Map_Chunk) after the first Map_Intent (nyc-map Req 7.4, 14.1, 14.5, 14.6, 29.5, 37.2,
 * 37.7; design "When the Map_Chunk and the Map_Data load"). First-load JS: it imports no MapLibre code and nothing from
 * the island, only `next/dynamic`, the intent listener, the notice text and the MapNotice.
 *
 * Until the intent it renders only the empty Map_Notice slot, so an untouched Home never requests the chunk. The
 * intent is heard over the whole MapBackdrop (the Hero_Image and, later, the map), on the Map_Search_Field
 * (`[data-map-search-field]`, once the Panel has one) and on any key. A chunk that fails to load, no WebGL and a lost
 * context all end the same way: the island is removed, the backdrop stays, the Map_Notice says so, and the Panel is
 * not touched (Req 14.5, 14.6). `data-map-failed="true"` on the mount marks that state for the E2E_Suite.
 *
 * Mounted once by the `(map)` layout through MapShell's `island` slot, so it (and the map) survive client navigation.
 * Task 5.8 mounts Map_Home; the Map_Record and Map_Exhibition load rule (after the Panel's LCP) comes with their tasks.
 */

import dynamic from "next/dynamic";
import { useSelectedLayoutSegments } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { onFirstMapIntent } from "@/lib/map/intent";
import { MARK_INTENT } from "@/lib/map/marks";
import { mapNoticeText, selectMapNotice, type MapFailure } from "@/lib/map/notice";
import { mapWorld } from "@/lib/map/world";
import { MapNotice } from "./MapNotice";
import styles from "./MapIslandLoader.module.css";

interface IslandProps {
  toneVersion: string;
  world: ReturnType<typeof mapWorld>;
  onFailure: (f: MapFailure) => void;
  onFallbackNotice: (shown: boolean) => void;
}

/** Stands in for the island when its chunk fails to load: reports the failure once and draws nothing. */
function ChunkFailed({ onFailure }: IslandProps) {
  useEffect(() => onFailure("chunk"), [onFailure]);
  return null;
}

const MapIsland = dynamic<IslandProps>(
  () => import("./MapIsland").catch(() => ({ default: ChunkFailed })),
  { ssr: false },
);

type Phase = "idle" | "loading" | "failed";

/**
 * Whether this browser can create a WebGL context (nyc-map task 21.8). Checked once before the Map_Chunk is requested:
 * without WebGL the map cannot start, so the 300 KB chunk is not downloaded and the Map_Notice shows at once instead of
 * seconds later, after the chunk has loaded and failed. The probe context is released straight away.
 */
export function canStartMap(doc: Document = document): boolean {
  try {
    const c = doc.createElement("canvas");
    const gl = (c.getContext("webgl2") ?? c.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function MapIslandLoader({ toneVersion }: { toneVersion: string }) {
  const world = mapWorld(useSelectedLayoutSegments());
  const rootRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<MapFailure | null>(null);
  const [fallbackShown, setFallbackShown] = useState(false);

  // Every screen, Map_Home included (Req 61.1, 29 Nov 2026; before, a bare Map_Home waited for a Map_Intent, so the
  // visitor's first scroll or drag only woke the map): the map starts by itself once the Panel has painted (after the
  // load event, in an idle period, at most 1.5 s later). A Map_Intent before then starts it at once (below).
  useEffect(() => {
    if (phase !== "idle") return;
    let cancelled = false;
    const go = (): void => {
      if (cancelled) return;
      try {
        // The start of the map for the first-frame measure, as a Map_Intent marks it (Req 29.13).
        if (performance.getEntriesByName(MARK_INTENT, "mark").length === 0) performance.mark(MARK_INTENT);
      } catch {
        // Diagnostics only.
      }
      setPhase("loading");
    };
    const idle = (): void => {
      const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (ric) ric(go, { timeout: 1500 });
      else requestAnimationFrame(() => setTimeout(go, 0));
    };
    if (document.readyState === "complete") idle();
    else window.addEventListener("load", idle, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", idle);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "idle") return;
    const root = rootRef.current;
    if (!root) return;
    const view = root.closest<HTMLElement>("[data-map-backdrop]") ?? root.ownerDocument.body;
    const search = root.ownerDocument.querySelector<HTMLElement>("[data-map-search-field]");
    return onFirstMapIntent(
      view,
      () => {
        try {
          performance.mark(MARK_INTENT);
        } catch {
          // Diagnostics only.
        }
        setPhase("loading");
      },
      { search },
    );
  }, [phase]);

  const onFailure = useCallback((f: MapFailure) => {
    setFailure((prev) => prev ?? f);
    setPhase("failed");
  }, []);

  // No WebGL: the same end as a failed start (Req 14.5, 14.6), decided before any of the Map_Chunk is requested.
  useEffect(() => {
    if (!canStartMap()) onFailure("webgl");
  }, [onFailure]);

  useEffect(() => {
    const mount = rootRef.current?.closest<HTMLElement>("[data-map-island-mount]");
    if (!mount) return;
    if (phase === "failed") mount.dataset.mapFailed = "true";
    else delete mount.dataset.mapFailed;
  }, [phase]);

  const kind = selectMapNotice({ failure, fallbackShown: phase === "loading" && fallbackShown });
  return (
    <div ref={rootRef} className={styles.root} data-map-island-loader={phase}>
      {phase === "loading" ? (
        <MapIsland toneVersion={toneVersion} world={world} onFailure={onFailure} onFallbackNotice={setFallbackShown} />
      ) : null}
      {/* The 1951 Then_Layer until the Year_Switch (task 13.x) puts the controller's Then_Layer here. */}
      <MapNotice text={kind ? mapNoticeText(kind, "1951") : null} />
    </div>
  );
}
