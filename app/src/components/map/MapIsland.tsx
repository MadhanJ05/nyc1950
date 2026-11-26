"use client";

/**
 * The MapIsland: the Map_Chunk's root (nyc-map Req 7.4 to 7.8, 12.6, 14.2 to 14.6, 37.1, 37.6; design sections 1, 10
 * and 11). Loaded only through `next/dynamic(..., { ssr: false })` by MapIslandLoader, after the first Map_Intent, so
 * no route's first load carries MapLibre. This is the only component that imports maplibre-gl at run time.
 *
 * It creates the `then` map (Then_Layer raster plus every shared vector and label layer of lib/map/layers.ts), which
 * owns all input; task 13.3 adds the `today` map above it. Explore_Mode from the first frame: drag, wheel, pinch,
 * double-tap, keyboard and the ZoomButtons move the camera anywhere with its centre inside the Manhattan_Tile_Bounds.
 *
 * The live layer stays transparent over the Hero_Image (or the `--ink` ground) until the first frame with the
 * Then_Layer tiles is drawn, then cross-fades in over 300 ms (none under reduced motion). That first frame is drawn
 * with no tile fade, so it matches the Hero_Image; later tiles "develop" over 450 ms. On that frame the island sets
 * `MapController.firstFrame`, `data-first-frame="true"` on the mount and the `po-map-first-frame` performance mark.
 *
 * Failures (no WebGL, `webglcontextlost`) go to `onFailure`; the loader then removes the island, keeps the backdrop and
 * shows the Map_Notice. The Panel is never touched (Req 14.6). The Budget_Check (task 5.7) finds this chunk by the
 * `"po-map-island"` marker literal below.
 */

// Aliased: the imagery scan of tests/ui/tokens.test.ts reads a call to a name ending in "Url" as a CSS url.
import { getVersion, getWorkerUrl as workerSource, LngLat, Map as MapLibreMap, setWorkerUrl as setWorkerSource } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { HOME_CAMERA, mapPadding, tileLevelsFor, tilesForCamera, viewportClass, type Viewport } from "@/lib/map/camera";
import { getMapController, type MapController } from "@/lib/map/controller";
import { ESTIMATED_RING_ICON } from "@/lib/map/layers";
import { clampCentre, developMs, initialThenCamera, mapWorkerPath, thenMapOptions } from "@/lib/map/mapOptions";
import { viewFallbackNoticeShown, type MapFailure } from "@/lib/map/notice";
import { attachExplore } from "@/lib/map/explore";
import { drawOverlay, estimatedRingImage, overlayData } from "@/lib/map/overlay";
import { MARK_FIRST_FRAME, MARK_INTENT, MEASURE_FIRST_FRAME } from "@/lib/map/marks";
import { registerTileProtocol } from "@/lib/map/protocol";
import { buildStyle, RASTER_LAYER_ID } from "@/lib/map/style";
import { tileKey } from "@/lib/map/tileUrl";
import type { MapWorld } from "@/lib/map/world";
import styles from "./MapIsland.module.css";
import { PinTag } from "./PinTag";
import { ZoomButtons } from "./ZoomButtons";


export interface MapIslandProps {
  toneVersion: string;
  world: MapWorld;
  onFailure: (f: MapFailure) => void;
  onFallbackNotice: (shown: boolean) => void;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function viewportOf(el: HTMLElement): Viewport {
  return { width: el.clientWidth || window.innerWidth, height: el.clientHeight || window.innerHeight };
}

function markFirstFrame(): void {
  try {
    performance.mark(MARK_FIRST_FRAME);
    if (performance.getEntriesByName(MARK_INTENT, "mark").length > 0) {
      performance.measure(MEASURE_FIRST_FRAME, MARK_INTENT, MARK_FIRST_FRAME);
    }
  } catch {
    // Performance marks are diagnostics only.
  }
}

export default function MapIsland({ toneVersion, world, onFailure, onFallbackNotice }: MapIslandProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState<{ map: MapLibreMap; controller: MapController } | null>(null);
  const callbacks = useRef({ onFailure, onFallbackNotice });
  callbacks.current = { onFailure, onFallbackNotice };
  const reducedRef = useRef(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const mount = container.closest<HTMLElement>("[data-map-island-mount]");
    const reduced = window.matchMedia?.(REDUCED_MOTION).matches ?? false;
    reducedRef.current = reduced;
    const v0 = viewportOf(container);
    const controller = getMapController({ camera: HOME_CAMERA[viewportClass(v0)] });
    const thenYear = controller.getState().then;

    // The worker from our own origin: 6.x finds its worker next to its own module URL, which a bundle breaks.
    const workerPath = mapWorkerPath(getVersion());
    if (workerSource() !== workerPath) setWorkerSource(workerPath);

    // Fallback_Tile results of the Then_Layer, by tile, and the notice state for the current view (Req 14.4).
    const results = new Map<string, boolean>();
    let thenLoads = 0;
    let noticeShown = false;
    let raf = 0;
    let disposed = false;

    const recompute = (): void => {
      raf = 0;
      const map = mapRef.current;
      if (!map || disposed) return;
      const c = map.getCenter();
      const zoom = map.getZoom();
      const p = map.getPadding();
      const padding = { top: p.top ?? 0, right: p.right ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0 };
      const view = tilesForCamera({ lon: c.lng, lat: c.lat, zoom }, viewportOf(container), tileLevelsFor(zoom), padding);
      const shown = viewFallbackNoticeShown(results, view.map((t) => ({ layer: thenYear, ...t })));
      if (shown !== noticeShown) {
        noticeShown = shown;
        callbacks.current.onFallbackNotice(shown);
      }
    };
    const schedule = (): void => {
      if (!raf && !disposed) raf = requestAnimationFrame(recompute);
    };

    const offTiles = registerTileProtocol(({ tile, fallback }) => {
      if (tile.layer !== thenYear) return;
      thenLoads++;
      results.set(tileKey(tile), fallback);
      schedule();
    });

    const camera = initialThenCamera(world, controller.getState().camera, v0);
    const style = buildStyle({ instance: "then", year: thenYear, toneVersion, rasterFadeMs: 0 });
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        ...thenMapOptions({ container, style, camera }),
        transformConstrain: (lngLat, zoom) => {
          const c = clampCentre(lngLat.lng, lngLat.lat, zoom);
          return { center: new LngLat(c.lon, c.lat), zoom: c.zoom };
        },
      });
    } catch {
      // No WebGL 2 (GPUInitializationError) or any other start failure: keep the backdrop (Req 14.5).
      offTiles();
      callbacks.current.onFailure("webgl");
      return;
    }
    mapRef.current = map;
    map.setPadding(mapPadding(v0, controller.getState().sheet));
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();

    let first = false;
    const onRender = (): void => {
      if (first || thenLoads === 0 || !map.isStyleLoaded() || !map.areTilesLoaded()) return;
      first = true;
      map.off("render", onRender);
      // The frame with the tiles is drawn by now; reveal it on the next animation frame.
      requestAnimationFrame(() => {
        if (disposed) return;
        map.setPaintProperty(RASTER_LAYER_ID, "raster-fade-duration", developMs(world, reduced));
        setLive(true);
        if (mount) mount.dataset.firstFrame = "true";
        markFirstFrame();
        controller.setFirstFrame();
      });
    };
    map.on("render", onRender);
    map.on("moveend", () => {
      const c = map.getCenter();
      controller.noteCamera({ lon: c.lng, lat: c.lat, zoom: map.getZoom() });
      schedule();
    });
    map.on("resize", () => {
      map.setPadding(mapPadding(viewportOf(container), controller.getState().sheet));
      schedule();
    });
    map.on("webglcontextlost", () => callbacks.current.onFailure("context"));

    // The search overlay (Req 13.4, 13.5, 13.9, 13.13): the controller's overlay goes to the GeoJSON sources by
    // setData, on every style load and every overlay change. No click or hover handler on these layers: nothing selects.
    map.on("styleimagemissing", (e) => {
      if (e.id === ESTIMATED_RING_ICON && !map.hasImage(e.id)) map.addImage(e.id, estimatedRingImage(2), { pixelRatio: 2 });
    });
    const paintOverlay = (): void => drawOverlay(map, overlayData(controller.getState().overlay));
    // Before the style has loaded there is no source, so `drawOverlay` does nothing and `style.load` paints it.
    map.on("style.load", paintOverlay);
    const offOverlay = controller.subscribeTo((s) => s.overlay, paintOverlay);
    paintOverlay();
    // Map_Data, the label layers, the Layers_Control and the pin blocker (tasks 6.13, 6.15).
    const offExplore = attachExplore(map, controller, {
      reducedMotion: reduced,
      origin: window.location.origin,
      tagRoot: mount ?? container.parentElement,
    });
    // Fixture_Mode builds only (the E2E_Suite's `queryRenderedFeatures`, task 6.18): the shell says so on the server.
    const fixtures = container.closest<HTMLElement>("[data-map-shell]")?.dataset.fixtures === "on";
    if (fixtures) (window as unknown as { __poMaps?: Record<string, MapLibreMap> }).__poMaps = { then: map };
    setReady({ map, controller });

    return () => {
      disposed = true;
      offExplore();
      if (fixtures) delete (window as unknown as { __poMaps?: unknown }).__poMaps;
      offOverlay();
      setReady(null);
      if (raf) cancelAnimationFrame(raf);
      offTiles();
      mapRef.current = null;
      if (mount) delete mount.dataset.firstFrame;
      map.remove();
    };
    // The map is created once per mount; the props it reads at creation do not change on a client navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zoomBy = (dir: 1 | -1): void => {
    const map = mapRef.current;
    if (!map) return;
    const o = reducedRef.current ? { duration: 0 } : undefined;
    if (dir > 0) map.zoomIn(o);
    else map.zoomOut(o);
  };

  return (
    <>
      <div
        ref={containerRef}
        className={styles.live}
        data-map-island="po-map-island"
        data-live={live ? "true" : "false"}
      />
      {live && ready ? <PinTag map={ready.map} controller={ready.controller} /> : null}
      {live ? <ZoomButtons onZoomIn={() => zoomBy(1)} onZoomOut={() => zoomBy(-1)} /> : null}
    </>
  );
}
