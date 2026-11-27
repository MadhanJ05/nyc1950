// The search overlay as map data (nyc-map Req 13.4 to 13.6, 13.9, 13.12, 13.13; design sections 5.1 and 5.5).
//
// Pure: no I/O, no DOM, no MapLibre code (types only). `overlayData()` turns `MapController.overlay` into the three
// GeoJSON sources of lib/map/layers.ts; `drawOverlay()` hands them to a map's sources with `setData`. The features
// carry only the ED id and the Pin's `estimated` flag: no Person_Record value, no race, no Side text (Req 13.12).
// Nothing here selects a district: every outline is drawn and none has an id a click could pick (Req 13.13).

import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import type { LookupOutcome } from "../reader/types";
import type { SearchOverlay } from "./controller";
import { PIN_SOURCE, SEARCH_DISTRICTS_SOURCE, SEARCH_VANISHED_SOURCE } from "./layers";
import { MAP_TOKENS } from "./tokens";

type Position = [number, number];
type LineGeometry = { type: "LineString"; coordinates: Position[] } | { type: "MultiLineString"; coordinates: Position[][] };
type Feature = { type: "Feature"; properties: Record<string, string | boolean>; geometry: object };
export interface FeatureCollection {
  type: "FeatureCollection";
  features: Feature[];
}

export interface OverlayData {
  [SEARCH_DISTRICTS_SOURCE]: FeatureCollection;
  [SEARCH_VANISHED_SOURCE]: FeatureCollection;
  [PIN_SOURCE]: FeatureCollection;
}

const fc = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });
const isPos = (p: unknown): p is Position =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const isLine = (l: unknown): l is Position[] => Array.isArray(l) && l.length >= 2 && l.every(isPos);

/** The Vanished_Segment geometry when it is a usable LineString or MultiLineString; otherwise null. */
export function vanishedLine(g: unknown): LineGeometry | null {
  if (!g || typeof g !== "object") return null;
  const { type, coordinates } = g as { type?: unknown; coordinates?: unknown };
  if (type === "LineString" && isLine(coordinates)) return { type, coordinates };
  if (type === "MultiLineString" && Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(isLine)) {
    return { type, coordinates };
  }
  return null;
}

/** The three overlay sources. A district with null geometry gives no feature (Req 13.4). */
export function overlayData(o: SearchOverlay): OverlayData {
  const districts: Feature[] = [];
  for (const d of o.districts) {
    const ring = d.geometry?.coordinates?.[0];
    if (d.geometry?.type !== "Polygon" || !isLine(ring)) continue;
    districts.push({ type: "Feature", properties: { ed: d.ed }, geometry: d.geometry });
  }
  const line = o.vanished ? vanishedLine(o.vanished.geometry) : null;
  const pin = o.pin && Number.isFinite(o.pin.lon) && Number.isFinite(o.pin.lat) ? o.pin : null;
  return {
    [SEARCH_DISTRICTS_SOURCE]: fc(districts),
    [SEARCH_VANISHED_SOURCE]: fc(line ? [{ type: "Feature", properties: {}, geometry: line }] : []),
    [PIN_SOURCE]: fc(
      pin ? [{ type: "Feature", properties: { estimated: pin.estimated }, geometry: { type: "Point", coordinates: [pin.lon, pin.lat] } }] : [],
    ),
  };
}

/** Sets the overlay sources of one map (the `then` map now, the `today` map from task 13.3). */
export function drawOverlay(map: Pick<MapLibreMap, "getSource">, data: OverlayData): void {
  for (const [id, value] of Object.entries(data)) {
    const src = map.getSource(id) as GeoJSONSource | undefined;
    void src?.setData(value as Parameters<GeoJSONSource["setData"]>[0]);
  }
}

/** The point halfway along a line, by length (lon scaled by cos lat); the longest part of a MultiLineString. */
export function lineMidpoint(g: LineGeometry): Position {
  const parts = g.type === "LineString" ? [g.coordinates] : g.coordinates;
  const k = Math.cos((parts[0][0][1] * Math.PI) / 180);
  const seg = (a: Position, b: Position): number => Math.hypot((b[0] - a[0]) * k, b[1] - a[1]);
  const len = (l: Position[]): number => l.slice(1).reduce((s, p, i) => s + seg(l[i], p), 0);
  const line = parts.reduce((best, l) => (len(l) > len(best) ? l : best));
  let left = len(line) / 2;
  for (let i = 1; i < line.length; i++) {
    const s = seg(line[i - 1], line[i]);
    if (s >= left && s > 0) {
      const t = left / s;
      return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
    }
    left -= s;
  }
  return line[0];
}

/** A found Search (the Record_Panel is shown, Req 17.7). */
export const isFoundOutcome = (o: LookupOutcome | null): boolean => o === "found" || o === "found_unconfirmed";

/**
 * The Pin_Tag text of the Glossary: `<ADDRESS> · APRIL 1950` for a found Search, `<ADDRESS>` for any other outcome,
 * with `· ABOUT HERE` added for an Estimated_Pin.
 */
export function pinTagText(address: string, outcome: LookupOutcome | null, estimated: boolean): string {
  const parts = [address.replace(/\s+/g, " ").trim()];
  if (isFoundOutcome(outcome)) parts.push("APRIL 1950");
  if (estimated) parts.push("ABOUT HERE");
  return parts.join(" · ");
}

/** The Estimated_Pin ring (Req 13.5): 14 px outer diameter, 2 px wide, 12 `--lamp` dashes, no dot. */
export const ESTIMATED_RING = { boxPx: 16, radiusPx: 6, widthPx: 2, dashes: 12 } as const;

/**
 * The Estimated_Pin icon as straight-alpha RGBA at `pixelRatio`, for `map.addImage(id, image, { pixelRatio })`.
 * Anti-aliased by distance to the ring's edges and to each dash's ends. Deterministic, so both maps draw the same ring.
 */
export function estimatedRingImage(pixelRatio = 2): { width: number; height: number; data: Uint8Array } {
  const R = ESTIMATED_RING;
  const size = R.boxPx * pixelRatio;
  const r = R.radiusPx * pixelRatio;
  const half = (R.widthPx * pixelRatio) / 2;
  const segment = (2 * Math.PI * r) / R.dashes;
  const hex = MAP_TOKENS.lamp;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const data = new Uint8Array(size * size * 4);
  const clamp = (v: number): number => Math.max(0, Math.min(1, v));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - size / 2;
      const dy = y + 0.5 - size / 2;
      const radial = clamp(half + 0.5 - Math.abs(Math.hypot(dx, dy) - r));
      const phase = (((Math.atan2(dy, dx) / (2 * Math.PI)) * R.dashes) % 1 + 1) % 1;
      const q = phase < 0.75 ? phase : phase - 1;
      const along = clamp((0.25 - Math.abs(q - 0.25)) * segment + 0.5);
      const o = (y * size + x) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = Math.round(255 * radial * along);
    }
  }
  return { width: size, height: size, data };
}

/** "DISTRICT 31-533 · 1950" (Req 13.2): the text of a search District_Label. */
export const searchDistrictLabel = (ed: string): string => `DISTRICT ${ed} · 1950`;

/**
 * The District_Label of one of several searched districts (owner decision, 27 Nov 2026): below 900 px only the ED,
 * "31-321", the style of the explore District_Labels, so that several fit apart on a phone; the Panel names them in
 * full. One district, or 900 px and wider, keeps "DISTRICT 31-321 · 1950".
 */
export const districtLabelText = (ed: string, several: boolean, width: number): string =>
  several && width < 900 ? ed : searchDistrictLabel(ed);

/**
 * The polite announcement of a Search's arrival (Req 17.13): "Map moved to 74 E 7th St, district 31-533", the EDs
 * joined by "and" for several ("districts 31-321, 31-337 and 31-338"), and only the address when no district is known.
 */
export function mapMovedText(address: string, eds: readonly string[]): string {
  const a = address.trim();
  if (eds.length === 0) return `Map moved to ${a}`;
  if (eds.length === 1) return `Map moved to ${a}, district ${eds[0]}`;
  return `Map moved to ${a}, districts ${eds.slice(0, -1).join(", ")} and ${eds[eds.length - 1]}`;
}

/**
 * The entrance of a Search's overlay (nyc-map Req 17.5, task 8.3; owner decision 27 Nov 2026): the District_Overlays,
 * Vanished_Segment and District_Labels fade in over 500 ms, then the Pin fades from 0.6 to full over 300 ms (the
 * Pin_Tag does the same in CSS, PinTag.module.css). Each layer goes back to its own style opacity. Nothing runs under
 * reduced motion; the caller runs it only for a Search on a live map, never on a direct load.
 */
export const OVERLAY_ENTRANCE = {
  layers: ["search-district-fill", "search-district-line", "search-district-dash", "search-vanished-casing", "search-vanished-line", "search-district-label", "search-district-label-edge"],
  pins: ["pin-halo", "pin", "pin-estimated"],
  ms: 500,
  pinMs: 300,
  pinFrom: 0.6,
} as const;

type FadeMap = Pick<MapLibreMap, "getLayer" | "getPaintProperty" | "setPaintProperty">;
const OPACITY: Readonly<Record<string, string[]>> = { fill: ["fill-opacity"], line: ["line-opacity"], circle: ["circle-opacity", "circle-stroke-opacity"], symbol: ["text-opacity", "icon-opacity"] };
const styleOpacity = new Map<string, unknown>();

export function fadeInOverlay(map: FadeMap, reducedMotion: boolean, nextFrame: (f: () => void) => void = (f) => void requestAnimationFrame(f)): void {
  if (reducedMotion) return;
  const steps: { id: string; prop: string; target: unknown; from: number; ms: number; delay: number }[] = [];
  const E = OVERLAY_ENTRANCE;
  for (const [ids, from, ms, delay] of [[E.layers, 0, E.ms, 0], [E.pins, E.pinFrom, E.pinMs, E.ms]] as const) {
    for (const id of ids) {
      const layer = map.getLayer(id) as { type?: string } | undefined;
      for (const prop of OPACITY[layer?.type ?? ""] ?? []) {
        const key = `${id}|${prop}`;
        if (!styleOpacity.has(key)) styleOpacity.set(key, map.getPaintProperty(id, prop as never) ?? 1);
        steps.push({ id, prop, target: styleOpacity.get(key), from, ms, delay });
      }
    }
  }
  for (const s of steps) {
    map.setPaintProperty(s.id, `${s.prop}-transition` as never, { duration: 0, delay: 0 } as never);
    // A number fades from `from` times itself; a style expression (none today) is simply set back below.
    const start = s.from === 0 ? 0 : typeof s.target === "number" ? s.from * s.target : s.target;
    map.setPaintProperty(s.id, s.prop as never, start as never);
  }
  nextFrame(() => {
    for (const s of steps) {
      map.setPaintProperty(s.id, `${s.prop}-transition` as never, { duration: s.ms, delay: s.delay } as never);
      map.setPaintProperty(s.id, s.prop as never, s.target as never);
    }
  });
}
