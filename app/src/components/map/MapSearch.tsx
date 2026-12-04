"use client";

import { MapSearchField, splitSearchText } from "@/components/map/MapSearchField";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import type { PlaceHit } from "@/lib/ui/placeSuggest";
import { StatusBanner } from "@/components/StatusBanner/StatusBanner";
import { useSearch } from "@/components/SearchApp/SearchApp";
import { LazyPlaceFacts } from "@/components/map/LazyPlaceFacts";
import { effectiveService } from "@/lib/ui/notices";
import { placementOf } from "@/lib/ui/placement";
import styles from "@/components/HomeSearch/HomeSearch.module.css";

// The Reading_Screen is loaded on demand (Req 27.6) and warmed the first time the form gets focus.
const loadReading = () => import("@/components/ReadingScreen/ReadingScreen").then((m) => m.ReadingScreen);
/** The Place_Facts of the current Search (nyc-map Req 61.6), once the resolver has placed it; nothing before. */
export function MapPlaceFacts() {
  const { state } = useSearch();
  return state?.resolve?.map_position ? <LazyPlaceFacts resolve={state.resolve} address={state.input.address} /> : null;
}
const ReadingScreen = dynamic(loadReading, { ssr: false, loading: () => <div className={styles.reserve} aria-hidden="true" /> });

/**
 * The persistent Map_Search_Field of Map_Home (nyc-map Req 61.8): the field and the `po:search` listener (a Place_Card's
 * "See who lived here" sends one). SearchApp draws it above every Panel state, so it is never unmounted by a result.
 * The Try_Chip shows only before the first Search.
 */
/** Same value as lib/map/place.ts CARD_EVENT; written out so this first-load file imports no map code. */
const CARD_EVENT = "po:card";
const REDUCED = "(prefers-reduced-motion: reduce)";

/**
 * Goes to a place found by name (nyc-map Req 68.5): an Erased_Neighbourhood opens its page; anything else flies the map
 * there (the Panel's padding keeps it in the visible area), a Landmark or Neighbourhood with a card opens its
 * Landmark_Card, and "Map moved to …" is said on arrival. The map code is imported here, on the first choice.
 */
export function goToPlace(p: PlaceHit): void {
  if (p.href) {
    window.location.assign(p.href);
    return;
  }
  void Promise.all([import("@/lib/map/camera"), import("@/lib/map/controller")]).then(([cam, ctl]) => {
    const v = { width: window.innerWidth, height: window.innerHeight };
    const controller = ctl.getMapController({ camera: cam.HOME_CAMERA[cam.viewportClass(v)] });
    controller.flyTo(
      { lon: p.lon, lat: p.lat, zoom: p.zoom },
      { reducedMotion: window.matchMedia?.(REDUCED).matches ?? false, announce: `Map moved to ${p.name}` },
    );
    if (p.landmarkId) {
      const card = { kind: "landmark" as const, id: p.landmarkId, openedBy: "list" as const };
      controller.openCard(card);
      // The live map forwards card changes to the Panel; it may still be loading (the field's focus started it).
      window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: controller.getState().card }));
    } else if (controller.getState().card.kind !== "none") {
      controller.closeCard();
      window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: controller.getState().card }));
    }
  });
}

export function MapSearchBar() {
  const { state, start } = useSearch();
  const [seed, setSeed] = useState<{ text: string } | null>(null);
  const toPlace = useCallback((p: PlaceHit) => goToPlace(p), []);
  // `?q=<address>` (Req 61.9): the search bar of a Map_Record or the Map_Exhibition sends the visitor here to search.
  // The text goes into the field and the Search starts; `q` then leaves the URL, so a reload does not repeat it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q")?.trim();
    if (!q) return;
    params.delete("q");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
    setSeed({ text: q });
    const { address, place } = splitSearchText(q);
    if (!address) return;
    const search = (): void => start(/^\d{5}$/.test(place) ? { address, zip: place } : { address, city: place });
    if (/^\s*\d/.test(q)) {
      search(); // an address: no place to look for
      return;
    }
    // A place's name typed in another page's search bar goes to the place (Req 68.6); an address, or no Place_Index,
    // starts the Search as before.
    void Promise.all([import("@/lib/ui/placeLoad"), import("@/lib/ui/placeSuggest")])
      .then(([l, s]) => l.loadPlaceIndex().then((i) => s.placeForEnter(i, q)))
      .then(
        (hit) => (hit ? goToPlace(hit) : search()),
        () => search(),
      );
  }, [start]);
  useEffect(() => {
    const on = (e: Event): void => {
      const text = (e as CustomEvent<{ address?: string }>).detail?.address;
      if (typeof text !== "string" || !text.trim()) return;
      const { address, place } = splitSearchText(text);
      if (address) start(/^\d{5}$/.test(place) ? { address, zip: place } : { address, city: place });
    };
    window.addEventListener("po:search", on);
    return () => window.removeEventListener("po:search", on);
  }, [start]);
  return <MapSearchField onSubmit={start} onPlace={toPlace} showTry={state === null} seed={seed} />;
}

/**
 * Under the Home_Card's intro: the Reading_Screen while a Search runs, or what a Search that ended without a record
 * has to say (the Record itself is shown by SearchApp in place of the Home_Card). `data-search-progress` lets the
 * Home_Card fold its intro away while there is something to show (Req 61.3).
 */
export function MapSearch() {
  const { state, running, cancel, retry, versions, standIns, moment } = useSearch();
  const placement = placementOf(state);
  const invalid = placement?.kind === "invalid" && placement.fields.length > 0 ? placement.fields : undefined;
  void invalid; // the one field shows the resolver's message through the status line below
  const ended = !running && state !== null && (state.phase === "done" || state.phase === "failed");
  return (
    <div
      className={styles.search}
      data-running={running ? "" : undefined}
      data-search-progress={running || ended ? "active" : "idle"}
      onFocusCapture={() => void loadReading()}
    >
      <MapPlaceFacts />
      {running && state && (
        <ReadingScreen state={state} moment={moment} onCancel={cancel} versions={versions} standIns={standIns} />
      )}
      {ended && (
        <div className={styles.status}>
          <StatusBanner
            result={state.result}
            notices={state.notices}
            service={effectiveService(state)}
            fallbackMessage={placement !== null && (placement.kind !== "invalid" || invalid) ? undefined : (state.result?.message ?? state.resolve?.message)}
            onRetry={retry}
          />
        </div>
      )}
    </div>
  );
}
