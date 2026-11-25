"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PersonOut } from "../reader/types";
import type { SearchState } from "./orchestrator";
import { announceDelay, ANNOUNCE_INTERVAL_MS, FOUND_HOLD_MS, firstDetectedPerson } from "./reel";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  const m = window.matchMedia(QUERY);
  m.addEventListener("change", onChange);
  return () => m.removeEventListener("change", onChange);
}

/** `prefers-reduced-motion: reduce` (false on the server). */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}

/**
 * The found moment (Req 6.6): from the first state of a Search that has a person with `detected` Evidence, `person`
 * is that person for `FOUND_HOLD_MS`, and `holding` is true. The Record waits for `holding` to end. Skipped under
 * reduced motion. Nothing is stored: the state is the hook's own and dies with the Search.
 */
export function useFoundMoment(state: SearchState | null): { person: PersonOut | null; holding: boolean } {
  const reduced = usePrefersReducedMotion();
  const searchId = state?.searchId ?? null;
  const found = reduced || state === null ? null : firstDetectedPerson(state.result);
  // [searchId of the Search whose moment is shown, searchId whose moment is over]
  const [shown, setShown] = useState<{ id: number; person: PersonOut } | null>(null);
  const [over, setOver] = useState<number | null>(null);

  if (found !== null && searchId !== null && shown?.id !== searchId) setShown({ id: searchId, person: found });

  useEffect(() => {
    if (shown === null) return;
    const id = shown.id;
    const t = setTimeout(() => setOver(id), FOUND_HOLD_MS);
    return () => clearTimeout(t);
  }, [shown]);

  const live = shown !== null && shown.id === searchId && over !== searchId;
  return { person: live ? shown.person : null, holding: live };
}

/**
 * Req 6.8: `text` as it should be read out, at most once every `ANNOUNCE_INTERVAL_MS`. A change that comes too soon
 * is held back and only the latest one is announced when the interval ends.
 */
export function useThrottledText(text: string, interval = ANNOUNCE_INTERVAL_MS): string {
  const [out, setOut] = useState("");
  const lastAt = useRef<number | null>(null);
  useEffect(() => {
    if (text === "") return;
    const t = setTimeout(
      () => {
        lastAt.current = Date.now();
        setOut(text);
      },
      announceDelay(lastAt.current, Date.now(), interval),
    );
    return () => clearTimeout(t);
  }, [text, interval]);
  return out;
}
