"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ProgressLine } from "@/components/ProgressLine/ProgressLine";
import type { PersonOut } from "@/lib/reader/types";
import type { StandIn } from "@/lib/ui/reel";
import { useFoundMoment } from "@/lib/ui/useReading";
import { DistrictPicker } from "@/components/DistrictPicker/DistrictPicker";
import { Disambiguate } from "@/components/Disambiguate/Disambiguate";
import { FixtureMiss } from "@/components/FixtureMiss/FixtureMiss";
import { NotCovered } from "@/components/NotCovered/NotCovered";
import { NotPlaced } from "@/components/NotPlaced/NotPlaced";
import { hasRecord, RecordView } from "@/components/RecordView/RecordView";
import type { CoveredCity } from "@/lib/reader/types";
import { browserDeps } from "@/lib/ui/browser";
import type { AssetVersions } from "@/lib/ui/evidence";
import { CITY_QUERY } from "@/lib/ui/messages";
import { effectiveService } from "@/lib/ui/notices";
import { createSearch, type SearchInput, type SearchState } from "@/lib/ui/orchestrator";
import { isFullScreen, placementOf, type PlacementScreen } from "@/lib/ui/placement";
import { pickerOf } from "@/lib/ui/picker";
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
 * - A Search that ends `not_found` or `incomplete` with 2 to 4 Candidates and no record shows the District_Picker in the
 *   same place (Req 14.1). "Try reading again" starts a Search over that ED only (Req 14.4).
 *
 * - A Search that ends with `not_placed`, `not_covered`, `needs_disambiguation`, or `not_found` over exactly 1 Candidate
 *   shows the matching screen in the same place (Req 15). `invalid_request` shows no screen: the form keeps its input and
 *   HomeSearch hands it the invalid fields. "Try another address" shows the hero again (record mode: Home).
 *
 * All state lives in this component: nothing is stored (Req 5.11). Home's Reading_Screen is shown by HomeSearch; the
 * Record waits for the found moment (Req 6.6).
 */
export function SearchApp({
  mode,
  versions,
  initial,
  children,
  standIns = null,
}: {
  mode: "home" | "record";
  versions: AssetVersions;
  /** Record mode: the city and address of the Record_URL. */
  initial?: { city: CoveredCity; address: string };
  /** Home mode: the server-rendered hero. */
  children?: ReactNode;
  /** Fixture_Mode only (Home): see `SearchApi.standIns`. */
  standIns?: readonly StandIn[] | null;
}) {
  const [state, setState] = useState<SearchState | null>(null);
  // Set when the visitor goes back to a page that is not a record: the hero shows again.
  const [backHome, setBackHome] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const inputRef = useRef<SearchInput | null>(null);
  const pushedFor = useRef<number | null>(null);

  const start = useCallback((input: SearchInput) => {
    stopRef.current?.(); // a new Search replaces the old one: its late states are dropped
    setBackHome(false);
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

  // Home mode: stop a running Search when the page goes away.
  useEffect(() => (mode === "home" ? () => stopRef.current?.() : undefined), [mode]);

  const { person: moment, holding } = useFoundMoment(mode === "home" ? state : null);
  const done = state?.phase === "done";
  const showRecord = state !== null && done && hasRecord(state.result) && !holding;

  // Home mode: set the Record_URL once per Search that ends with a record (Req 5.9).
  useEffect(() => {
    if (mode !== "home" || state === null || !showRecord) return;
    const outcome = state.result?.outcome;
    const city = state.resolve?.city;
    if ((outcome === "found" || outcome === "found_unconfirmed") && city && pushedFor.current !== state.searchId) {
      pushedFor.current = state.searchId;
      window.history.pushState({}, "", recordPathOf(city, state.input.address));
    }
  }, [mode, state, showRecord]);

  // Back to a page that is not a record shows the hero again; forward to the record shows it again.
  useEffect(() => {
    if (mode !== "home") return;
    const onPop = (): void => setBackHome(!window.location.pathname.startsWith("/record/"));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [mode]);

  const picker = !holding ? pickerOf(state) : null;
  const reread = useCallback(
    (ed: string) => {
      if (inputRef.current !== null) start({ ...inputRef.current, ed });
    },
    [start],
  );

  const placement = !holding ? placementOf(state) : null;
  const screen = isFullScreen(placement) ? placement : null;
  const another = useCallback(() => {
    if (mode === "record") window.location.assign("/");
    else setBackHome(true);
  }, [mode]);
  const placementView = (p: Exclude<PlacementScreen, { kind: "invalid" }>, address: string): ReactNode =>
    p.kind === "not_placed" ? (
      <NotPlaced address={address} message={p.message} district={p.district} onAnother={another} />
    ) : p.kind === "fixture_miss" ? (
      <FixtureMiss address={address} onTry={(e) => start({ address: e.address, city: e.city })} onAnother={another} />
    ) : p.kind === "not_covered" ? (
      <NotCovered address={address} onTry={(e) => start({ address: e.address, city: e.city })} onAnother={another} />
    ) : (
      <Disambiguate address={address} matches={p.matches} onPick={(m) => start({ address, zip: m.zip })} onAnother={another} />
    );

  const running = state !== null && RUNNING.has(state.phase);
  const api = useMemo<SearchApi>(
    () => ({ state, running: running || holding, start, cancel, retry, versions, standIns, moment }),
    [state, running, holding, start, cancel, retry, versions, standIns, moment],
  );

  if (mode === "record" && picker !== null && state?.resolve?.city) {
    return (
      <SearchContext.Provider value={api}>
        <DistrictPicker address={initial!.address} city={state.resolve.city} picker={picker} resolve={state.resolve} onReread={reread} />
      </SearchContext.Provider>
    );
  }

  if (mode === "record" && screen !== null) {
    return <SearchContext.Provider value={api}>{placementView(screen, initial!.address)}</SearchContext.Provider>;
  }

  if (mode === "record") {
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

  if (state !== null && showRecord && !backHome && state.resolve?.city) {
    return (
      <SearchContext.Provider value={api}>
        <div className={styles.paper} data-surface="paper" data-arrival="">
          <RecordView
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

  if (state !== null && picker !== null && !backHome && state.resolve?.city) {
    return (
      <SearchContext.Provider value={api}>
        <div className={styles.paper} data-surface="paper" data-arrival="">
          <DistrictPicker address={state.input.address} city={state.resolve.city} picker={picker} resolve={state.resolve} onReread={reread} />
        </div>
      </SearchContext.Provider>
    );
  }

  if (state !== null && screen !== null && !backHome) {
    return (
      <SearchContext.Provider value={api}>
        <div className={styles.paper} data-surface="paper" data-arrival="">
          {placementView(screen, state.input.address)}
        </div>
      </SearchContext.Provider>
    );
  }

  return <SearchContext.Provider value={api}>{children}</SearchContext.Provider>;
}
