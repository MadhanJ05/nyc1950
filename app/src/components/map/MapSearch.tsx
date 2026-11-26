"use client";

import { MapSearchField, splitSearchText } from "@/components/map/MapSearchField";
import dynamic from "next/dynamic";
import { useEffect } from "react";
import { StatusBanner } from "@/components/StatusBanner/StatusBanner";
import { useSearch } from "@/components/SearchApp/SearchApp";
import { effectiveService } from "@/lib/ui/notices";
import { placementOf } from "@/lib/ui/placement";
import styles from "@/components/HomeSearch/HomeSearch.module.css";

// The Reading_Screen is loaded on demand (Req 27.6) and warmed the first time the form gets focus.
const loadReading = () => import("@/components/ReadingScreen/ReadingScreen").then((m) => m.ReadingScreen);
const ReadingScreen = dynamic(loadReading, { ssr: false, loading: () => <div className={styles.reserve} aria-hidden="true" /> });

/**
 * Map_Home's search (nyc-map task 8.1): the Map_Search_Field, which starts a Search (while one runs, the Try_Chips fold away, so that the
 * Reel fits in the first viewport on a phone, Req 6.11), and under it the Reading_Screen or what a
 * Search that ended without a record has to say. A Search that ends with a record is shown by SearchApp in place
 * of the whole hero.
 */
export function MapSearch() {
  const { state, running, start, cancel, retry, versions, standIns, moment } = useSearch();
  // The Place_Action of a Place_Card (nyc-map task 9.6) runs the same Search as the typed address (Req 17.14).
  useEffect(() => {
    const on = (e: Event): void => {
      const text = (e as CustomEvent<{ address?: string }>).detail?.address;
      if (typeof text !== "string" || !text.trim()) return;
      // The same split as the field's own submit (Req 16.3): "74 E 7th St, Manhattan" -> address and city.
      const { address, place } = splitSearchText(text);
      if (address) start(/^\d{5}$/.test(place) ? { address, zip: place } : { address, city: place });
    };
    window.addEventListener("po:search", on);
    return () => window.removeEventListener("po:search", on);
  }, [start]);
  // Req 15: a placement screen or the form's inline errors say what the API message says; the message is not repeated.
  const placement = placementOf(state);
  const invalid = placement?.kind === "invalid" && placement.fields.length > 0 ? placement.fields : undefined;
  void invalid; // the one field shows the resolver's message through the status line below
  const ended = !running && state !== null && (state.phase === "done" || state.phase === "failed");
  return (
    <div className={styles.search} data-running={running ? "" : undefined} onFocusCapture={() => void loadReading()}>
      <MapSearchField onSubmit={start} />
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
