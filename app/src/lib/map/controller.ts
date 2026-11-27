// The MapController: the one client store between the Panel and the MapIsland (nyc-map design section "The SSR
// panel and the hydrated map" point 4, Data Models `lib/map/controller.ts`; Req 17.12, 17.15, 37.2).
//
// A small observable, not React context, so the Panel (first-load JS) and the MapIsland (the Map_Chunk) share it across
// the `next/dynamic` boundary. No MapLibre import and no DOM: the island drives MapLibre from the state it reads here.
//
// Who writes what:
// - The Panel writes intents: `flyTo`, `setOverlay`, `setThen`, `setYearView`, `setDivider`, `setSheet`, `setNotice`,
//   `setToggle`, `openCard`, `closeCard`.
// - The island writes map events: `noteCamera` (a camera stop: the visitor's pan or zoom, or a Flight's end),
//   `setFirstFrame` and `setHealth`.
//
// The map never drives the answer (Req 17.15, design "During and after a Search"): `noteCamera` writes only the explore
// state (`camera`, `flying`). The search state (`overlay`, `notice`, `card`, `sheet`) keeps its object identity, so a
// `select` subscriber on it is never called for a visitor's pan or zoom. The state has no Choice_Control field: nothing
// here selects, ranks or offers a district (Req 17.12).

import type { HereResponse } from "../here/here";
import type { ExhibitionMarker } from "./exhibitionMarkers";
import type { Candidate } from "../resolver/types";
import type { Camera, SheetState } from "./camera";

export type { Camera, SheetState } from "./camera";

export interface LayerToggles {
  districts: boolean;
  landmarks: boolean;
  streets: boolean;
  neighbourhoods: boolean;
}
export type LayerHealth = Record<keyof LayerToggles, "ok" | "unavailable">;

export interface SearchOverlay {
  districts: { ed: string; sides: string[]; geometry: Candidate["geometry"] }[];
  pin: { lon: number; lat: number; estimated: boolean; tag: string } | null;
  vanished: { geometry: unknown; label: string } | null;
  /** The Exhibition_Markers of the Map_Exhibition (task 15.2), in Street_Index order; absent elsewhere. */
  markers?: ExhibitionMarker[];
}

export type Card =
  | { kind: "none" }
  | {
      kind: "place";
      state: "pending" | "lot" | "no_lot" | "outside" | "error";
      at: { lat: number; lon: number };
      answer: HereResponse | null;
      openedBy: "tap" | "whats_here" | "enter" | "url" | "link";
    }
  | { kind: "landmark"; id: string; openedBy: "tap" | "list" | "nearest" | "url" };

/** The map's base view (nyc-map Req 60): the colour photo or the drawn 1950 map. */
export type MapBase = "photo" | "map";

export interface MapState {
  camera: Camera;
  /** Req 60.1: "photo" (default) or "map". */
  base: MapBase;
  /** Req 57: the Original_View of the Then_Layer is shown (Photo only). Never in the URL. */
  original: boolean;
  flying: boolean;
  then: "1951" | "1924";
  yearView: "1924" | "1951" | "today";
  divider: number;
  sheet: SheetState;
  overlay: SearchOverlay;
  notice: string | null;
  toggles: LayerToggles;
  health: LayerHealth;
  card: Card;
  firstFrame: boolean;
}

export interface FlyOptions {
  reducedMotion: boolean;
  /** Said once in the polite map live region when the camera arrives (Req 17.13): a Search's "Map moved to …". */
  announce?: string;
}

/** A Panel request to move the camera, read by the island. `seq` grows by one per request. */
export interface FlyRequest {
  camera: Camera;
  options: FlyOptions;
  seq: number;
}

export interface MapController {
  getState(): MapState;
  /** Called after every change with the new state. Returns the unsubscribe function. */
  subscribe(fn: (s: MapState) => void): () => void;
  /** Called only when `select(state)` changes (`Object.is`), for example `(s) => s.overlay`. */
  subscribeTo<T>(select: (s: MapState) => T, fn: (v: T, s: MapState) => void): () => void;
  /** The island's channel for `flyTo` requests (a camera target, not a camera event). */
  onFlyRequest(fn: (r: FlyRequest) => void): () => void;
  /** The last Flight requested, or null: the island jumps to it when it mounts after the request (task 8.3). */
  lastFly(): FlyRequest | null;

  // Panel intents (design Data Models).
  flyTo(c: Camera, o: FlyOptions): void;
  setOverlay(o: SearchOverlay): void;
  setThen(l: "1951" | "1924"): void;
  setYearView(y: MapState["yearView"]): void;
  setDivider(p: number): void;
  setSheet(s: SheetState): void;
  setNotice(n: string | null): void;
  setToggle(k: keyof LayerToggles, on: boolean): void;
  openCard(c: Card): void;
  closeCard(): void;

  // Island map events.
  /** A camera stop (`moveend`): the visitor's pan or zoom, or the end of a Flight. Touches only the explore state. */
  noteCamera(c: Camera): void;
  /** The first live frame with Then_Layer tiles is drawn; it never goes back to false. */
  setFirstFrame(): void;
  setHealth(k: keyof LayerToggles, h: "ok" | "unavailable"): void;
  /** Req 60: switching to Map turns the Original_View off (Req 57.5). */
  setBase(b: MapBase): void;
  /** Req 57: ignored while the Base is Map. */
  setOriginal(on: boolean): void;
}

export const EMPTY_OVERLAY: SearchOverlay = Object.freeze({ districts: [], pin: null, vanished: null }) as SearchOverlay;
export const NO_CARD: Card = Object.freeze({ kind: "none" }) as Card;
/** Q39 (decided 25 Nov 2026): all four layers start on. */
export const DEFAULT_TOGGLES: LayerToggles = Object.freeze({
  districts: true,
  landmarks: true,
  streets: true,
  neighbourhoods: true,
}) as LayerToggles;
const ALL_OK: LayerHealth = Object.freeze({
  districts: "ok",
  landmarks: "ok",
  streets: "ok",
  neighbourhoods: "ok",
}) as LayerHealth;

/** Req 21.7: the Divider starts at 78 on Map_Home and Map_Records, at 50 on the Map_Exhibition. */
export const DIVIDER_START = { home: 78, record: 78, exhibition: 50 } as const;

export interface InitialMapState {
  camera: Camera;
  divider?: number;
  sheet?: SheetState;
  then?: MapState["then"];
  yearView?: MapState["yearView"];
  overlay?: SearchOverlay;
  card?: Card;
  base?: MapBase;
}

const clampDivider = (p: number): number => (Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 50);

const sameCamera = (a: Camera, b: Camera): boolean => a.lon === b.lon && a.lat === b.lat && a.zoom === b.zoom;

function validCamera(c: Camera): boolean {
  return Number.isFinite(c.lon) && Number.isFinite(c.lat) && Number.isFinite(c.zoom);
}

export function createMapController(init: InitialMapState): MapController {
  if (!validCamera(init.camera)) throw new RangeError("MapController: the initial camera is not finite");
  let state: MapState = {
    camera: { ...init.camera },
    base: init.base ?? "photo",
    original: false,
    flying: false,
    then: init.then ?? "1951",
    yearView: init.yearView ?? "1951",
    divider: clampDivider(init.divider ?? DIVIDER_START.home),
    sheet: init.sheet ?? "peek",
    overlay: init.overlay ?? EMPTY_OVERLAY,
    notice: null,
    toggles: DEFAULT_TOGGLES,
    health: ALL_OK,
    card: init.card ?? NO_CARD,
    firstFrame: false,
  };
  const listeners = new Set<(s: MapState) => void>();
  const flyListeners = new Set<(r: FlyRequest) => void>();
  let seq = 0;
  let last: FlyRequest | null = null;

  /** Applies a partial change; does nothing (and notifies nobody) when no field changes identity. */
  function set(patch: Partial<MapState>): void {
    let changed = false;
    for (const k of Object.keys(patch) as (keyof MapState)[]) {
      if (!Object.is(state[k], patch[k])) changed = true;
    }
    if (!changed) return;
    state = { ...state, ...patch };
    const s = state;
    for (const l of [...listeners]) l(s);
  }

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    subscribeTo(select, fn) {
      let last = select(state);
      const l = (s: MapState): void => {
        const v = select(s);
        if (Object.is(v, last)) return;
        last = v;
        fn(v, s);
      };
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    lastFly: () => last,
    onFlyRequest(fn) {
      flyListeners.add(fn);
      return () => void flyListeners.delete(fn);
    },

    flyTo(c, o) {
      if (!validCamera(c)) return;
      set({ flying: true });
      const options: FlyOptions = o.announce ? { reducedMotion: o.reducedMotion, announce: o.announce } : { reducedMotion: o.reducedMotion };
      const r: FlyRequest = { camera: { ...c }, options, seq: ++seq };
      last = r;
      for (const l of [...flyListeners]) l(r);
    },
    setOverlay: (o) => set({ overlay: o }),
    setThen: (l) => set({ then: l }),
    setYearView: (y) => set({ yearView: y }),
    setDivider: (p) => set({ divider: clampDivider(p) }),
    setSheet: (s) => set({ sheet: s }),
    setNotice: (n) => set({ notice: n }),
    setToggle(k, on) {
      if (state.toggles[k] === on) return;
      set({ toggles: { ...state.toggles, [k]: on } });
    },
    openCard: (c) => set({ card: c }),
    closeCard: () => set({ card: NO_CARD }),

    noteCamera(c) {
      if (!validCamera(c)) return;
      if (sameCamera(c, state.camera)) set({ flying: false });
      else set({ camera: { lon: c.lon, lat: c.lat, zoom: c.zoom }, flying: false });
    },
    setFirstFrame: () => set({ firstFrame: true }),
    setHealth(k, h) {
      if (state.health[k] === h) return;
      set({ health: { ...state.health, [k]: h } });
    },
    setBase(b) {
      if (b !== "photo" && b !== "map") return;
      set(b === "map" ? { base: b, original: false } : { base: b });
    },
    setOriginal(on) {
      if (state.base === "map") return;
      set({ original: Boolean(on) });
    },
  };
}

let shared: MapController | null = null;

/**
 * The page's one MapController, created on first use with `init` (the Panel's server-rendered camera). Later calls
 * return the same store, so the Panel and the MapIsland share it and a client navigation keeps it.
 */
export function getMapController(init: InitialMapState): MapController {
  shared ??= createMapController(init);
  return shared;
}
