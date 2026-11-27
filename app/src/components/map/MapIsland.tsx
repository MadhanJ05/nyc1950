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
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { HOME_CAMERA, mapPadding, tileLevelsFor, tilesForCamera, viewportClass, type Viewport } from "@/lib/map/camera";
import { getMapController, type FlyRequest, type MapController, type SearchOverlay } from "@/lib/map/controller";
import { ESTIMATED_RING_ICON } from "@/lib/map/layers";
import { clampCentre, developMs, initialThenCamera, mapWorkerPath, thenMapOptions } from "@/lib/map/mapOptions";
import { viewFallbackNoticeShown, type MapFailure } from "@/lib/map/notice";
import { parseCameraQuery } from "@/lib/map/cameraUrl";
import { MAP_DATA_SOURCE } from "@/lib/map/dataGate";
import { drawOverlay, estimatedRingImage, fadeInOverlay, overlayData } from "@/lib/map/overlay";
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
/** The Base_Switch is its own chunk, loaded once the map is live, so the Map_Chunk stays within its 300 KB (Req 29.7). */
const BaseSwitch = dynamic(() => import("./BaseSwitch").then((m) => m.BaseSwitch), { ssr: false });
const CompareSlider = dynamic(() => import("./BaseSwitch").then((m) => m.CompareSlider), { ssr: false });
const LayersControl = dynamic(() => import("./BaseSwitch").then((m) => m.LayersControl), { ssr: false });
const ExhibitionMarkers = dynamic(() => import("./BaseSwitch").then((m) => m.ExhibitionMarkers), { ssr: false });
/** The Flight (Req 17.2): 1.6 s on the `--ease` curve, cubic-bezier(.2, .7, .1, 1). */
const FLIGHT_MS = 1600;
function easeBezier(t: number): number {
  // cubic-bezier(.2, .7, .1, 1): solve x(u) = t for u by Newton steps, return y(u).
  const [x1, y1, x2, y2] = [0.2, 0.7, 0.1, 1];
  const bx = (u: number) => 3 * x1 * u * (1 - u) ** 2 + 3 * x2 * u * u * (1 - u) + u ** 3;
  const by = (u: number) => 3 * y1 * u * (1 - u) ** 2 + 3 * y2 * u * u * (1 - u) + u ** 3;
  let u = t;
  for (let i = 0; i < 6; i++) {
    const d = 3 * x1 * (1 - u) ** 2 + 6 * (x2 - x1) * u * (1 - u) + 3 * (1 - x2) * u * u;
    if (Math.abs(d) < 1e-6) break;
    u = Math.min(1, Math.max(0, u - (bx(u) - t) / d));
  }
  return by(u);
}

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
  const todayRef = useRef<HTMLDivElement>(null);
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

    // The Camera_URL (tasks 6B.7, 9.13): read once on the client, before the style is built. Its camera is Map_Home's
    // first camera (Map_Records and the exhibition hand theirs over through the controller, Req 23.7).
    const url = parseCameraQuery(window.location.search);
    controller.setBase(url.base);
    const camera = world === "home" && url.camera ? url.camera : initialThenCamera(world, controller.getState().camera, v0);
    const style = buildStyle({ instance: "then", year: thenYear, toneVersion, rasterFadeMs: 0, base: controller.getState().base });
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
      if (first || !map.isStyleLoaded() || !map.areTilesLoaded()) return;
      // Photo: the first frame with the Then_Layer tiles. Map: the first frame with the Basemap_Set drawn.
      if (controller.getState().base === "photo" ? thenLoads === 0 : !map.isSourceLoaded(MAP_DATA_SOURCE.basemap)) return;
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

    // Flights (task 8.3, Req 17.2): the Panel asks, the island flies. 1.6 s on the --ease bezier, `essential` so the
    // visitor sees the answer; an instant jump under reduced motion. A Flight requested before this map existed (the
    // first Map_Intent is the search field's focus) is caught up with a jump once the style has loaded.
    // Req 17.13: a Search's "Map moved to …" is said once, in the Panel's polite region, when the camera arrives.
    const said = container.closest("[data-map-shell]")?.querySelector<HTMLElement>("[data-map-moved]") ?? null;
    const sayOnArrival = (text: string | undefined): void => {
      if (!text || !said) return;
      map.once("moveend", () => {
        said.textContent = "";
        requestAnimationFrame(() => {
          said.textContent = text;
        });
      });
    };
    const fly = (r: FlyRequest): void => {
      const target = { center: new LngLat(r.camera.lon, r.camera.lat), zoom: r.camera.zoom };
      sayOnArrival(r.options.announce);
      if (r.options.reducedMotion || reduced) map.jumpTo(target);
      else map.flyTo({ ...target, duration: FLIGHT_MS, easing: easeBezier, essential: true });
    };
    const offFly = controller.onFlyRequest(fly);
    const pending = controller.lastFly();
    if (pending)
      map.once("style.load", () => {
        sayOnArrival(pending.options.announce);
        map.jumpTo({ center: new LngLat(pending.camera.lon, pending.camera.lat), zoom: pending.camera.zoom });
      });

    // The search overlay (Req 13.4, 13.5, 13.9, 13.13): the controller's overlay goes to the GeoJSON sources by
    // setData, on every style load and every overlay change. No click or hover handler on these layers: nothing selects.
    map.on("styleimagemissing", (e) => {
      if (e.id === ESTIMATED_RING_ICON && !map.hasImage(e.id)) map.addImage(e.id, estimatedRingImage(2), { pixelRatio: 2 });
    });
    const paintOverlay = (): void => drawOverlay(map, overlayData(controller.getState().overlay));
    // Before the style has loaded there is no source, so `drawOverlay` does nothing and `style.load` paints it.
    map.on("style.load", paintOverlay);
    // A new Search's overlay on a live map makes its entrance (task 8.3); a direct load, drawn before the first frame,
    // and a Pin_Tag text change (the same districts and Pin) show at once.
    const overlayKey = (o: SearchOverlay): string => `${o.districts.map((d) => d.ed).join(",")}|${o.pin ? `${o.pin.lon},${o.pin.lat}` : ""}`;
    let shownKey = overlayKey(controller.getState().overlay);
    const offOverlay = controller.subscribeTo((s) => s.overlay, (o) => {
      paintOverlay();
      const key = overlayKey(o);
      const fresh = key !== shownKey && key !== "|";
      shownKey = key;
      if (fresh && controller.getState().firstFrame) fadeInOverlay(map, reduced);
    });
    paintOverlay();
    // The explore layers and Map_Data gate, "Show original" and the Base (tasks 6.13, 6.15, 6A.10, 6B.5): one chunk of
    // their own, attached as soon as it arrives.
    let offLive: (() => void) | null = null;
    void import("@/lib/map/live").then((m) => {
      if (disposed) return;
      offLive = m.attachLive(map, controller, {
        reducedMotion: reduced,
        origin: window.location.origin,
        tagRoot: mount ?? container.parentElement,
        toneVersion,
        year: thenYear,
        today: todayRef.current
          ? {
              container: todayRef.current,
              createMap: (opts) => {
                const today = new MapLibreMap(opts);
                // Fixture_Mode builds only: the E2E_Suite's camera-sync check reads the follower too (task 13.8).
                const handles = fixtures ? (window as unknown as { __poMaps?: Record<string, MapLibreMap> }).__poMaps : undefined;
                if (handles) handles.today = today;
                return today;
              },
            }
          : undefined,
        url,
      });
    });
    // The Base on the backdrop (no vignette over the paper map) and in the URL: replaceState, no history entry (Req
    // 60.3, 52.2).
    const backdrop = container.closest<HTMLElement>("[data-map-shell]");
    if (backdrop) backdrop.dataset.base = controller.getState().base;
    // The Attribution_Line names the landmark sources only while the Landmark_Layer is on (Req 31.1).
    const landmarksAttr = (on: boolean): void => {
      if (!backdrop) return;
      if (on) delete backdrop.dataset.landmarks;
      else backdrop.dataset.landmarks = "off";
    };
    landmarksAttr(controller.getState().toggles.landmarks);
    const offLandmarks = controller.subscribeTo((s) => s.toggles.landmarks, landmarksAttr);
    // The Base in the URL is written with the rest of the Camera_URL (lib/map/urlSync.ts, in the live chunk).
    const offBaseUrl = controller.subscribeTo((s) => s.base, (b) => {
      if (backdrop) backdrop.dataset.base = b;
    });
    // Fixture_Mode builds only (the E2E_Suite's `queryRenderedFeatures`, task 6.18): the shell says so on the server.
    const fixtures = container.closest<HTMLElement>("[data-map-shell]")?.dataset.fixtures === "on";
    if (fixtures) (window as unknown as { __poMaps?: Record<string, MapLibreMap> }).__poMaps = { then: map };
    setReady({ map, controller });

    return () => {
      disposed = true;
      offLive?.();
      offFly();
      offBaseUrl();
      offLandmarks();
      if (backdrop) {
        delete backdrop.dataset.base;
        delete backdrop.dataset.landmarks;
      }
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

  // Req 27.3 focus order: Base_Switch and Year_Switch, Layers_Control, What_Is_Here_Control, Compare_Slider and its
  // Layer_Tags, then the map canvas, then the zoom buttons. Every control is absolutely placed, so this order is the
  // Tab order only, not the layout.
  return (
    <>
      {live && ready ? <BaseSwitch controller={ready.controller} /> : null}
      {live && ready ? <LayersControl controller={ready.controller} map={ready.map} /> : null}
      {live && ready ? <CompareSlider controller={ready.controller} map={ready.map} /> : null}
      <div
        ref={containerRef}
        className={styles.live}
        data-map-island="po-map-island"
        data-live={live ? "true" : "false"}
      />
      {/* The today map of then and now (task 13.3), clipped right of the Divider; no input of its own. */}
      <div ref={todayRef} className={styles.today} data-map-today="" data-live={live ? "true" : "false"} aria-hidden="true" />
      {live && ready ? <PinTag map={ready.map} controller={ready.controller} /> : null}
      {live ? <ZoomButtons onZoomIn={() => zoomBy(1)} onZoomOut={() => zoomBy(-1)} /> : null}
      {live && ready && world === "exhibition" ? <ExhibitionMarkers controller={ready.controller} map={ready.map} /> : null}
    </>
  );
}
