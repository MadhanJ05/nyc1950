"use client";

import { useSearchOnMap } from "@/components/map/useSearchOnMap";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ProgressLine } from "@/components/ProgressLine/ProgressLine";
import type { PersonOut } from "@/lib/reader/types";
import type { StandIn } from "@/lib/ui/reel";
import { useFoundMoment } from "@/lib/ui/useReading";
// The end screens are loaded only when reached (nyc-map Req 5.1); see lazyScreens.tsx.
import { AnswerFrame, FixtureMiss, NotCovered, NotPlaced, warmEndScreens } from "./lazyScreens";
import type { RecordView as RecordViewComponent } from "@/components/RecordView/RecordView";
import type { CoveredCity } from "@/lib/reader/types";
import { browserDeps } from "@/lib/ui/browser";
import type { AssetVersions } from "@/lib/ui/evidence";
import { CITY_QUERY } from "@/lib/ui/messages";
import { effectiveService } from "@/lib/ui/notices";
import { createSearch, type SearchInput, type SearchState } from "@/lib/ui/orchestrator";
import { isFullScreen, placementOf, type PlacementScreen } from "@/lib/ui/placement";
import { recordUrl as recordPathOf } from "@/lib/ui/recordUrl";
import styles from "./SearchApp.module.css";

const RUNNING = new Set(["resolving", "starting", "scanning", "reading"]);

export interface SearchApi {
  /** The latest state of the current Search, or null before the first one. */
  state: SearchState | null;
  running: boolean;
  start: (input: SearchInput) => void;
  /** Req 5.8: stops the Search and keeps the form as it is. */
  cancel: () => void;
  /** A new Search for the same input ("Try again"). */
  retry: () => void;
  /** The asset versions that the Strip_Image URLs carry. */
  versions: AssetVersions;
  /** Fixture_Mode only: the fixture strips that stand in for pages without an image. */
  standIns: readonly StandIn[] | null;
  /** Req 6.6: the person whose Line_Crop is held in the lamp frame; the Record waits while it is not null. */
  moment: PersonOut | null;
}

const SearchContext = createContext<SearchApi | null>(null);

export function useSearch(): SearchApi {
  const api = useContext(SearchContext);
  if (api === null) throw new Error("useSearch must be used inside <SearchApp>");
  return api;
}

/**
 * Runs the Lookup_Orchestrator and decides what the page shows (design sections 5 and 8).
 *
 * - `home`: shows its `children` (Home's hero with the form, which calls `start` through `useSearch`) and a compact
 *   progress line under the form. When the Search ends with a result to lay out, it shows the Record in place of the
 *   hero, and on `found` or `found_unconfirmed` it calls `history.pushState` to the Record_URL, with no page load
 *   (Req 5.9). Back to a non-record URL shows the hero again.
 * - `record`: a Record_URL was opened. The server has already rendered the address heading; the Search starts on mount
 *   and the progress line sits in the reserved household area (Req 5.10, 8.20).
 *
 * - Zero-choice lookup (Req 36): every Search ends on ONE screen. `not_found` shows the Not_Found_Answer, `partial` the
 *   Partial_Answer (its retry button starts a new Search), `not_placed` and `not_covered` their screens (Req 15). No
 *   state shows a district picker or any other choice. `invalid_request` shows no screen: the form keeps its input and
 *   HomeSearch hands it the invalid fields. "Try another address" shows the hero again (record mode: Home).
 *
 * All state lives in this component: nothing is stored (Req 5.11). Home's Reading_Screen is shown by HomeSearch; the
 * Record waits for the found moment (Req 6.6).
 */
// The Record_Panel (nyc-map task 10.1) is only shown on Map_Home after a Search: its own chunk, warmed with the end
// screens, so neither Map_Home's first load nor the Record_Page carries it.
const hasRecord = (result: SearchState["result"] | null | undefined): boolean => (result?.matches.length ?? 0) > 0;

// It is rendered only once its chunk is in (state, not next/dynamic), so the arrival never suspends: a suspended
// arrival would hide the Panel for a frame, a layout shift (measurements.spec.ts).
type RecordPanelComponent = typeof import("@/components/map/RecordPanel").RecordPanel;
const loadRecordPanel = () => import("@/components/map/RecordPanel").then((m) => m.RecordPanel);

export function SearchApp({
  mode,
  versions,
  initial,
  children,
  standIns = null,
  autoStart,
  recordView: RecordView,
  bar = null,
  facts = null,
}: {
  mode: "home" | "record";
  versions: AssetVersions;
  /** Record mode: the city and address of the Record_URL. */
  initial?: { city: CoveredCity; address: string };
  /** Home mode: the server-rendered hero. */
  children?: ReactNode;
  /** Fixture_Mode only (Home): see `SearchApi.standIns`. */
  standIns?: readonly StandIn[] | null;
  /** Home mode on a Map_Record that the caches cannot answer (nyc-map task 11.1): the Search to start on mount. */
  autoStart?: { address: string; city: string };
  /**
   * Record mode: the RecordView, passed in by RecordSearchApp, so that Map_Home (home mode) does not carry the
   * Record_Page's view in its first-load JS (nyc-map Req 29.6).
   */
  recordView?: typeof RecordViewComponent;
  /**
   * Home mode: the persistent Map_Search_Field (nyc-map Req 61.8, 29 Nov 2026), drawn above whatever the Panel shows
   * (the Home_Card, the Reading_Screen, the Record or an answer), so the visitor can always search again, as in a map
   * app. It keeps its own text, so the address searched stays in it.
   */
  bar?: ReactNode;
  /**
   * Home mode: the Place_Facts of the Search (nyc-map Req 61.6), drawn above an answer screen. Passed in by Map_Home
   * (MapPlaceFacts), so SearchApp itself does not import them and the Map_Record route does not carry them.
   */
  facts?: ReactNode;
}) {
  const [state, setState] = useState<SearchState | null>(null);
  const [RecordPanel, setRecordPanel] = useState<RecordPanelComponent | null>(null);
  // Set when the visitor goes back to a page that is not a record: the hero shows again.
  const [backHome, setBackHome] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const inputRef = useRef<SearchInput | null>(null);
  const pushedFor = useRef<number | null>(null);

  const start = useCallback((input: SearchInput) => {
    stopRef.current?.(); // a new Search replaces the old one: its late states are dropped
    setBackHome(false);
    warmEndScreens(); // the screen the Search ends on is fetched while it runs
    window.dispatchEvent(new Event("po:search-start")); // the Bottom_Sheet goes to half (nyc-map Req 26.6)
    void loadRecordPanel().then((P) => setRecordPanel(() => P));
    inputRef.current = input;
    let live = true;
    const handle = createSearch(input, browserDeps(), (s) => {
      if (live) setState(s);
    });
    stopRef.current = () => {
      live = false;
      handle.cancel();
    };
    cancelRef.current = () => handle.cancel();
  }, []);

  const cancel = useCallback(() => {
    cancelRef.current?.();
    // A Record_URL has no form to return to: Home does.
    if (mode === "record") window.location.assign("/");
  }, [mode]);

  const retry = useCallback(() => {
    if (inputRef.current !== null) start(inputRef.current);
  }, [start]);

  // Record mode: the Search of the URL starts on mount.
  useEffect(() => {
    if (mode !== "record" || initial === undefined) return;
    start({ address: initial.address, city: CITY_QUERY[initial.city] });
    return () => stopRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one Search per mount
  }, [mode, initial?.address, initial?.city, start]);

  // A Map_Record the caches cannot answer: its Search starts on mount, as typed on Map_Home.
  useEffect(() => {
    if (mode !== "home" || autoStart === undefined) return;
    start({ address: autoStart.address, city: autoStart.city });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one Search per mount
  }, [mode, autoStart?.address, autoStart?.city, start]);

  // Home mode: stop a running Search when the page goes away.
  useEffect(() => (mode === "home" ? () => stopRef.current?.() : undefined), [mode]);

  const { person: moment, holding } = useFoundMoment(mode === "home" ? state : null);
  // Map_Home: the Search's districts and Pin on the map, and the Flight to them (nyc-map task 8.3).
  useSearchOnMap(mode === "home" ? state : null, backHome);
  const done = state?.phase === "done";
  const showRecord = state !== null && done && hasRecord(state.result) && !holding;

  // Home mode: set the Record_URL once per Search that ends with a record (Req 5.9).
  useEffect(() => {
    if (mode !== "home" || state === null || !showRecord) return;
    const outcome = state.result?.outcome;
    const city = state.resolve?.city;
    if ((outcome === "found" || outcome === "found_unconfirmed") && city && pushedFor.current !== state.searchId) {
      pushedFor.current = state.searchId;
      const path = recordPathOf(city, state.input.address);
      // Already on that Record_URL (a Map_Record's own Search): no second history entry.
      if (window.location.pathname !== path) window.history.pushState({}, "", path);
    }
  }, [mode, state, showRecord]);

  // Back to a page that is not a record shows the hero again; forward to the record shows it again.
  useEffect(() => {
    if (mode !== "home") return;
    const onPop = (): void => setBackHome(!window.location.pathname.startsWith("/record/"));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [mode]);

  const placement = !holding ? placementOf(state) : null;
  const screen = isFullScreen(placement) ? placement : null;
  const another = useCallback(() => {
    if (mode === "record") window.location.assign("/");
    else setBackHome(true);
  }, [mode]);
  const placementView = (p: Exclude<PlacementScreen, { kind: "invalid" }>, address: string): ReactNode =>
    p.kind === "not_placed" ? (
      <NotPlaced address={address} message={p.message} onAnother={another} />
    ) : p.kind === "fixture_miss" ? (
      <FixtureMiss address={address} onTry={(e) => start({ address: e.address, city: e.city })} onAnother={another} />
    ) : p.kind === "not_covered" ? (
      <NotCovered address={address} onTry={(e) => start({ address: e.address, city: e.city })} onAnother={another} />
    ) : (
      <AnswerFrame
        kind={p.kind}
        address={address}
        report={p.report}
        started={state?.started ?? null}
        resolve={state?.resolve ?? null}
        versions={versions}
        recordPath={state?.resolve?.city ? recordPathOf(state.resolve.city, address) : "/"}
        onRetry={retry}
      />
    );

  const running = state !== null && RUNNING.has(state.phase);
  const api = useMemo<SearchApi>(
    () => ({ state, running: running || holding, start, cancel, retry, versions, standIns, moment }),
    [state, running, holding, start, cancel, retry, versions, standIns, moment],
  );

  if (mode === "record" && screen !== null) {
    return <SearchContext.Provider value={api}>{placementView(screen, initial!.address)}</SearchContext.Provider>;
  }

  if (mode === "record" && RecordView !== undefined) {
    const city = initial!.city;
    return (
      <SearchContext.Provider value={api}>
        <RecordView
          address={initial!.address}
          city={city}
          result={done || state?.phase === "failed" ? (state?.result ?? null) : null}
          resolve={state?.resolve ?? null}
          notices={state?.notices ?? []}
          service={state ? effectiveService(state) : null}
          versions={versions}
          pending={running || state === null ? <ProgressLine state={state ?? { phase: "resolving", ledger: null }} onCancel={cancel} /> : undefined}
          fallbackMessage={done && !showRecord ? (state?.result?.message ?? state?.resolve?.message) : undefined}
          onRetry={retry}
        />
      </SearchContext.Provider>
    );
  }

  if (state !== null && showRecord && !backHome && state.resolve?.city && RecordPanel !== null) {
    // Map_Home (nyc-map task 10.1): the Record_Panel on the Panel's dark ground, beside the map that shows the district.
    return (
      <SearchContext.Provider value={api}>
        {bar}
        <div data-arrival="">
          <RecordPanel
            address={state.input.address}
            city={state.resolve.city}
            result={state.result}
            resolve={state.resolve}
            notices={state.notices}
            service={effectiveService(state)}
            versions={versions}
            onRetry={retry}
          />
        </div>
      </SearchContext.Provider>
    );
  }

  if (state !== null && screen !== null && !backHome) {
    return (
      <SearchContext.Provider value={api}>
        {bar}
        {facts}
        <div className={styles.paper} data-surface="paper" data-arrival="">
          {placementView(screen, state.input.address)}
        </div>
      </SearchContext.Provider>
    );
  }

  return (
    <SearchContext.Provider value={api}>
      {bar}
      {children}
    </SearchContext.Provider>
  );
}
