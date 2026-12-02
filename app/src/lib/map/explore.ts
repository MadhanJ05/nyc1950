// The explore layers on one live map (nyc-map tasks 6.13 and 6.15; Req 12.10, 13.2, 13.3, 13.14, 13.15, 37.7, 39.4,
// 40, 41.5, 54.2; design sections 5.1, 5.2 and 15).
//
// `attachExplore(map, controller)` wires, for the `then` map now and the `today` map from task 13.3:
// - the Map_Data gate: on the first frame, every `moveend` and every Layers_Control change it asks `filesToRequest`
//   which sets are due and points each one's GeoJSON source at its committed file (`setData(url)`, parsed in the worker);
// - the Layers_Control: each toggle shows or hides its layers (`TOGGLE_LAYERS`); the search overlays never switch;
// - health: a failed Map_Data file marks its toggle `unavailable` in `MapState.health`, with no retry this page load,
//   and a failed glyph file marks the label toggles;
// - the fade-in: a label set appears with a 300 ms `text-opacity` transition when its data first arrives (none under
//   reduced motion) and no placeholder;
// - the Sides of the shown districts: `streets-sides` keeps their Street_Labels and `streets` drops them (Req 40.6);
// - the Search District_Labels: interior points from 14 to 16, the longest edge in view from 16, recomputed on
//   `moveend`; with several districts, points at every zoom (Req 13.13, 13.16);
// - the pin blocker: an invisible image the size of the Pin and its measured Pin_Tag, so no label is drawn over them.
//
// Only types come from maplibre-gl. The island owns the map; this returns the function that detaches every listener.

import { addImageResolver } from "./imageResolver";
import type { GeoJSONSource, Map as MapLibreMap, MapSourceDataEvent } from "maplibre-gl";
import { labelPoint, longestEdgeInView, type LonLat } from "./camera";
import type { LayerToggles, MapController, MapState } from "./controller";
import manifest from "./dataManifest.json";
import { availableSets, filesToRequest, HEALTH_KEY, MAP_DATA_SETS, MAP_DATA_SOURCE, mapDataUrl, type MapDataSet } from "./dataGate";
import { drawIcon, ICON_RATIO, parseIconName } from "./icons";
import { sideLabelNames } from "./labels";
import {
  LABEL_FADE_MS,
  LABEL_ZOOM,
  notSideFilter,
  PIN_BLOCKER_ICON,
  PIN_STYLE,
  SEARCH_LABELS_SOURCE,
  sideFilter,
  TOGGLE_LAYERS,
  type LayerId,
} from "./layers";

const AVAILABLE = availableSets(manifest as unknown);
const SOURCE_SET = new Map<string, MapDataSet>(MAP_DATA_SETS.map((s) => [MAP_DATA_SOURCE[s], s]));
/** The layers each Map_Data set feeds, for the fade-in. */
const FADE_BY_SET: Partial<Record<MapDataSet, LayerId[]>> = {
  // The Drawn_Map's own layers fade with the Base switch (lib/map/base.ts), not here.
  districts: ["districts-explore-label"],
  landmarks: ["landmarks", "neighbourhoods"],
  names: ["names-borough", "names-water", "names-places", "names-nb"],
  places: ["place-labels"],
  numbers: ["house-numbers"],
  avenues: ["avenues"],
  streets: ["streets", "streets-sides"],
  vanished: ["vanished-label"],
};

export { searchDistrictLabel } from "./overlay";
import { districtLabelText } from "./overlay";

type Feature = { type: "Feature"; properties: Record<string, string>; geometry: object };

/** The Search District_Label features for the overlay districts at a zoom and view (design 5.1). */
export function searchLabelFeatures(
  districts: MapState["overlay"]["districts"],
  zoom: number,
  view: [number, number, number, number],
  /** The map's width in px: below 900 px several districts are labelled by their ED alone (`districtLabelText`). */
  width = 1440,
): { type: "FeatureCollection"; features: Feature[] } {
  const features: Feature[] = [];
  const several = districts.length > 1;
  for (const d of districts) {
    const ring = d.geometry?.type === "Polygon" ? (d.geometry.coordinates?.[0] as LonLat[] | undefined) : undefined;
    if (!ring || ring.length < 4) continue;
    const label = districtLabelText(d.ed, several, width);
    const edge = !several && zoom >= LABEL_ZOOM.searchLabelEdge ? longestEdgeInView(ring, view) : null;
    features.push(
      edge
        ? { type: "Feature", properties: { label }, geometry: { type: "LineString", coordinates: edge } }
        : { type: "Feature", properties: { label }, geometry: { type: "Point", coordinates: labelPoint(ring) } },
    );
  }
  return { type: "FeatureCollection", features };
}

/** A transparent RGBA image of a size, for the pin blocker. */
export function blockerImage(width: number, height: number): { width: number; height: number; data: Uint8Array } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return { width: w, height: h, data: new Uint8Array(w * h * 4) };
}

export interface ExploreOptions {
  reducedMotion: boolean;
  /** Our own origin, for the absolute Map_Data URLs the worker fetches. */
  origin: string;
  /** The element holding the DOM Pin_Tag (`[data-pin-tag]`), measured for the pin blocker. */
  tagRoot?: HTMLElement | null;
}

export function attachExplore(map: MapLibreMap, controller: MapController, opts: ExploreOptions): () => void {
  const requested = new Set<MapDataSet>();
  const failed = new Set<MapDataSet>();
  const faded = new Set<MapDataSet>();
  let disposed = false;

  const hasLayer = (id: string): boolean => Boolean(map.getLayer(id));

  const runGate = (): void => {
    const s = controller.getState();
    const due = filesToRequest({
      // The Drawn_Map has no raster first frame to wait for: its land, water and streets are the first frame.
      firstFrame: s.firstFrame || s.base === "map",
      zoom: map.getZoom(),
      toggles: s.toggles,
      requested,
      available: AVAILABLE,
      base: s.base,
    });
    for (const set of due) {
      const src = map.getSource(MAP_DATA_SOURCE[set]) as GeoJSONSource | undefined;
      if (!src) continue;
      requested.add(set);
      void src.setData(mapDataUrl(set, manifest as Record<string, unknown>, opts.origin));
    }
  };

  const applyToggles = (t: LayerToggles): void => {
    for (const [key, ids] of Object.entries(TOGGLE_LAYERS) as [keyof LayerToggles, readonly LayerId[]][]) {
      for (const id of ids) if (hasLayer(id)) map.setLayoutProperty(id, "visibility", t[key] ? "visible" : "none");
    }
  };

  const applySides = (s: MapState): void => {
    const names = sideLabelNames(s.overlay.districts.flatMap((d) => d.sides));
    if (hasLayer("streets-sides")) map.setFilter("streets-sides", sideFilter(names));
    if (hasLayer("streets")) map.setFilter("streets", notSideFilter(names));
  };

  const paintSearchLabels = (): void => {
    const src = map.getSource(SEARCH_LABELS_SOURCE) as GeoJSONSource | undefined;
    if (!src) return;
    const b = map.getBounds();
    const width = map.getContainer?.()?.clientWidth || (typeof window === "undefined" ? 1440 : window.innerWidth);
    const data = searchLabelFeatures(controller.getState().overlay.districts, map.getZoom(), [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], width);
    void src.setData(data as Parameters<GeoJSONSource["setData"]>[0]);
  };

  const sizeBlocker = (): void => {
    const tag = opts.tagRoot?.querySelector<HTMLElement>("[data-pin-tag]");
    const box = tag?.getBoundingClientRect();
    const diameter = 2 * PIN_STYLE.haloRadius;
    const width = diameter + (box?.width ?? 0);
    const height = Math.max(diameter, box?.height ?? 0);
    const img = blockerImage(width, height);
    if (map.hasImage(PIN_BLOCKER_ICON)) {
      const cur = map.getImage(PIN_BLOCKER_ICON);
      if (cur && cur.data.width === img.width && cur.data.height === img.height) return;
      map.removeImage(PIN_BLOCKER_ICON);
    }
    map.addImage(PIN_BLOCKER_ICON, img);
  };

  const onSourceData = (e: MapSourceDataEvent): void => {
    const set = SOURCE_SET.get(e.sourceId);
    if (!set || faded.has(set) || !requested.has(set) || !e.isSourceLoaded) return;
    faded.add(set);
    for (const id of FADE_BY_SET[set] ?? []) {
      if (!hasLayer(id)) continue;
      map.setPaintProperty(id, "text-opacity-transition", { duration: opts.reducedMotion ? 0 : LABEL_FADE_MS, delay: 0 });
      map.setPaintProperty(id, "text-opacity", 1);
    }
  };

  const onError = (e: { error?: { message?: string; url?: string }; sourceId?: string }): void => {
    const set = e.sourceId ? SOURCE_SET.get(e.sourceId) : undefined;
    if (set) {
      if (failed.has(set)) return;
      failed.add(set);
      controller.setHealth(HEALTH_KEY[set], "unavailable");
      return;
    }
    const where = `${e.error?.url ?? ""} ${e.error?.message ?? ""}`;
    if (where.includes("/map-glyphs/")) {
      controller.setHealth("streets", "unavailable");
      controller.setHealth("districts", "unavailable");
    }
  };

  const onStyleImageMissing = (e: { id: string }): void => {
    if (e.id === PIN_BLOCKER_ICON) sizeBlocker();
    // A Map_Icon (task 7.8): drawn once, the first time a Landmark_Marker asks for it.
    const icon = parseIconName(e.id);
    if (icon && !map.hasImage(e.id)) {
      const img = drawIcon(icon.kind, icon.fate);
      if (img) map.addImage(e.id, img, { pixelRatio: ICON_RATIO });
    }
  };

  const onMoveEnd = (): void => {
    runGate();
    paintSearchLabels();
  };

  const onStyleLoad = (): void => {
    const s = controller.getState();
    runGate();
    applyToggles(s.toggles);
    applySides(s);
    paintSearchLabels();
    // A style reload clears the sources: request again what was requested.
    for (const set of requested) {
      const src = map.getSource(MAP_DATA_SOURCE[set]) as GeoJSONSource | undefined;
      void src?.setData(mapDataUrl(set, manifest as Record<string, unknown>, opts.origin));
    }
    for (const set of faded) for (const id of FADE_BY_SET[set] ?? []) if (hasLayer(id)) map.setPaintProperty(id, "text-opacity", 1);
  };

  map.on("moveend", onMoveEnd);
  map.on("sourcedata", onSourceData);
  map.on("error", onError);
  map.on("styleimagemissing", onStyleImageMissing);
  // Before the layout that asks for an icon is answered (see lib/map/imageResolver.ts).
  const offResolver = addImageResolver(map, (id) => onStyleImageMissing({ id }));
  map.on("style.load", onStyleLoad);
  const offs = [
    controller.subscribeTo((s) => s.toggles, (t) => {
      applyToggles(t);
      runGate();
    }),
    controller.subscribeTo((s) => s.firstFrame, runGate),
    controller.subscribeTo((s) => s.base, runGate),
    controller.subscribeTo((s) => s.overlay, (_, s) => {
      applySides(s);
      paintSearchLabels();
      // The Pin_Tag text changes with the overlay; measure it once it is laid out.
      requestAnimationFrame(() => {
        if (!disposed && map.hasImage(PIN_BLOCKER_ICON)) sizeBlocker();
      });
    }),
  ];
  if (map.isStyleLoaded()) onStyleLoad();

  return () => {
    disposed = true;
    for (const off of offs) off();
    map.off("moveend", onMoveEnd);
    map.off("sourcedata", onSourceData);
    map.off("error", onError);
    map.off("styleimagemissing", onStyleImageMissing);
    offResolver();
    map.off("style.load", onStyleLoad);
  };
}
