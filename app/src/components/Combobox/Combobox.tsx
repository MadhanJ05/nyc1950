"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FORM_TEXT, suggestionCount, suggestionName, VANISHED_LABEL } from "@/lib/ui/messages";
import { queryPlaces, type PlaceHit, type PlaceIndex } from "@/lib/ui/placeSuggest";
import { MAX_SUGGESTIONS, query, type Suggestion } from "@/lib/ui/suggest";
import type { SuggestIndex } from "@/lib/ui/suggestIndex";
import { loadSuggestIndex } from "@/lib/ui/suggestLoad";
import styles from "./Combobox.module.css";

export interface ComboboxProps {
  /** Id of the input. The parent renders the visible `<label htmlFor={id}>`. */
  id: string;
  value: string;
  /** The visitor typed. */
  onChange: (text: string) => void;
  /** The visitor chose a Suggestion (Enter or click). The parent fills both fields. */
  onPick: (s: Suggestion) => void;
  /** Index city that wins ties, from the city field. */
  cityHint?: string;
  /** Show only Suggestions of this Covered_City (the Map_Search_Field: Manhattan, nyc-map Req 16.1). */
  onlyCity?: "manhattan" | "boston";
  placeholder?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  className?: string;
  describedBy?: string;
  invalid?: boolean;
  name?: string;
  /** Also suggest places by name (the Map_Search_Field, nyc-map Req 68): Landmarks, Neighbourhoods, places. */
  places?: boolean;
  /** The visitor chose a place. */
  onPickPlace?: (p: PlaceHit) => void;
  /** The Place_Index, once loaded (the parent uses it for an Enter without a chosen Suggestion). */
  onPlaceIndex?: (index: PlaceIndex) => void;
}

/** One row of the list: a street Suggestion, or a place (Req 68.1). */
type Item = { type: "street"; s: Suggestion } | { type: "place"; p: PlaceHit };

/** The accessible name of a place option: its visible parts in order (axe: label-content-name-mismatch). */
export function placeOptionName(p: PlaceHit): string {
  return [p.name, p.detail, p.also].filter(Boolean).join(", ");
}

/**
 * The list (Req 68.3): places that are a whole area or a Landmark first (at most 4), then the streets, then stations
 * and other places; at most MAX_SUGGESTIONS rows.
 */
export function mergeItems(streets: Suggestion[], places: PlaceHit[]): Item[] {
  const top = places.filter((p) => p.kind !== "station" && p.kind !== "place");
  const rest = places.filter((p) => p.kind === "station" || p.kind === "place");
  return [
    ...top.map((p): Item => ({ type: "place", p })),
    ...streets.map((s): Item => ({ type: "street", s })),
    ...rest.map((p): Item => ({ type: "place", p })),
  ].slice(0, MAX_SUGGESTIONS);
}

type Load = "idle" | "loading" | "ready" | "failed";

/**
 * The street-address field with its suggestions: the WAI-ARIA 1.2 combobox, list autocomplete.
 * The index loads from the app's own origin on first focus; if that fails the field stays a plain text input.
 * Nothing the visitor types is sent anywhere (Req 4.1).
 */
export function Combobox({
  id,
  value,
  onChange,
  onPick,
  cityHint,
  onlyCity,
  placeholder,
  inputRef,
  className,
  describedBy,
  invalid,
  name,
  places = false,
  onPickPlace,
  onPlaceIndex,
}: ComboboxProps) {
  const ownRef = useRef<HTMLInputElement | null>(null);
  const ref = inputRef ?? ownRef;
  const listId = `${id}-listbox`;

  const [load, setLoad] = useState<Load>("idle");
  const [index, setIndex] = useState<SuggestIndex | null>(null);
  const [placeIndex, setPlaceIndex] = useState<PlaceIndex | null>(null);
  const [focused, setFocused] = useState(false);
  // Closed by Escape or by choosing; reopened by typing or an arrow key.
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const started = useRef(false);
  const placesStarted = useRef(false);
  const listRef = useRef<HTMLUListElement | null>(null);

  function ensurePlaces() {
    if (!places || placesStarted.current) return;
    placesStarted.current = true;
    void import("@/lib/ui/placeLoad")
      .then((m) => m.loadPlaceIndex())
      .then(
        (loaded) => {
          setPlaceIndex(loaded);
          onPlaceIndex?.(loaded);
        },
        () => {
          placesStarted.current = false; // the next focus tries again; streets are unaffected
        },
      );
  }

  function ensureIndex() {
    ensurePlaces();
    if (started.current) return;
    started.current = true;
    setLoad("loading");
    loadSuggestIndex().then(
      (loaded) => {
        setIndex(loaded);
        setLoad("ready");
      },
      () => setLoad("failed"),
    );
  }

  const results = useMemo(() => {
    if (value.trim() === "") return [];
    const streets = index !== null ? query(index, value, cityHint).filter((s) => onlyCity === undefined || s.city === onlyCity) : [];
    return mergeItems(streets, places ? queryPlaces(placeIndex, value) : []);
  }, [index, placeIndex, places, value, cityHint, onlyCity]);
  const expanded = focused && !dismissed && results.length > 0;
  const current = expanded && active >= 0 && active < results.length ? active : -1;
  const optionId = (i: number) => `${id}-option-${i}`;

  const status = !focused
    ? ""
    : expanded
      ? suggestionCount(results.length)
      : load === "ready" && !dismissed && value.trim() !== "" && results.length === 0
        ? suggestionCount(0)
        : "";

  // When the list opens below the fold, scroll just far enough to show all of it (never past the field itself).
  useEffect(() => {
    const list = listRef.current;
    const input = ref.current;
    if (!expanded || !list || !input) return;
    const viewport = window.visualViewport?.height ?? window.innerHeight;
    const overflow = list.getBoundingClientRect().bottom + 6 - (viewport - 16);
    const room = input.getBoundingClientRect().top - 16;
    const by = Math.min(overflow, room);
    if (by > 1) {
      const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      window.scrollBy({ top: by, behavior: calm ? "auto" : "smooth" });
    }
  }, [expanded, ref]);

  function move(to: number) {
    setActive(to);
    document.getElementById(optionId(to))?.scrollIntoView?.({ block: "nearest" });
  }

  function pick(item: Item) {
    setDismissed(true);
    setActive(-1);
    if (item.type === "street") onPick(item.s);
    else onPickPlace?.(item.p);
    ref.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    const n = results.length;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (n === 0) return;
        e.preventDefault();
        const down = e.key === "ArrowDown";
        if (!expanded) {
          setDismissed(false);
          move(down ? 0 : n - 1);
        } else {
          move(current < 0 ? (down ? 0 : n - 1) : (current + (down ? 1 : -1) + n) % n);
        }
        return;
      }
      case "Enter":
        // With an active option Enter fills both fields; otherwise it submits the form as usual, and the list closes
        // at once (found on the live site 29 Nov 2026: focus stays in the field when the answer is a Service_State, so
        // the list stayed open over the panel until the visitor clicked elsewhere).
        if (current >= 0) {
          e.preventDefault();
          pick(results[current]);
        } else {
          setDismissed(true);
          setActive(-1);
        }
        return;
      case "Escape":
        if (expanded) {
          e.preventDefault();
          setDismissed(true);
          setActive(-1);
        }
        return;
    }
  }

  return (
    <div className={styles.root}>
      <input
        ref={ref}
        id={id}
        name={name}
        type="text"
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={current >= 0 ? optionId(current) : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        className={className}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="words"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        onFocus={() => {
          setFocused(true);
          ensureIndex();
        }}
        onBlur={() => {
          setFocused(false);
          setActive(-1);
        }}
        onChange={(e) => {
          setDismissed(false);
          setActive(-1);
          onChange(e.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      {/* Keeps focus in the input while an option is pressed. */}
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={FORM_TEXT.suggestionsLabel}
        className={styles.popup}
        hidden={!expanded}
        onMouseDown={(e) => e.preventDefault()}
      >
        {expanded &&
          results.map((item, i) =>
            item.type === "place" ? (
              <li
                key={`place:${item.p.kind}:${item.p.name}`}
                id={optionId(i)}
                role="option"
                aria-selected={i === current}
                aria-label={placeOptionName(item.p)}
                data-place-kind={item.p.kind}
                className={i === current ? `${styles.option} ${styles.current}` : styles.option}
                onClick={() => pick(item)}
              >
                <span className={styles.address} aria-hidden="true">
                  {item.p.name}
                </span>{" "}
                <span className={styles.city} aria-hidden="true">
                  {item.p.detail}
                </span>
                {item.p.also !== "" && (
                  <>
                    {" "}
                    <span className={styles.also} aria-hidden="true">
                      {item.p.also}
                    </span>
                  </>
                )}
              </li>
            ) : (
            <li
              key={`${item.s.city}:${item.s.street}`}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              aria-label={suggestionName(item.s)}
              className={i === current ? `${styles.option} ${styles.current}` : styles.option}
              onClick={() => pick(item)}
            >
              <span className={styles.address} aria-hidden="true">
                {item.s.house !== "" && <span className={styles.house}>{item.s.house} </span>}
                {item.s.street}
              </span>
              {/* Whitespace between the parts keeps the visible text the same as the accessible name (axe: label-content-name-mismatch). The grid ignores it. */}
              {" "}
              <span className={styles.city} aria-hidden="true">
                {item.s.cityLabel}
              </span>
              {item.s.also !== "" && (
                <>
                  {" "}
                  <span className={styles.also} aria-hidden="true">
                    {item.s.also}
                  </span>
                </>
              )}
              {item.s.vanished && (
                <>
                  {" "}
                  <span className={styles.vanishedLabel} aria-hidden="true">
                    {VANISHED_LABEL}
                  </span>
                </>
              )}
            </li>
            ),
          )}
      </ul>
      <div role="status" className="visually-hidden">
        {status}
      </div>
    </div>
  );
}
