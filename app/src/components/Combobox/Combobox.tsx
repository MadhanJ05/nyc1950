"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FORM_TEXT, suggestionCount, suggestionName, VANISHED_LABEL } from "@/lib/ui/messages";
import { query, type Suggestion } from "@/lib/ui/suggest";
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
}: ComboboxProps) {
  const ownRef = useRef<HTMLInputElement | null>(null);
  const ref = inputRef ?? ownRef;
  const listId = `${id}-listbox`;

  const [load, setLoad] = useState<Load>("idle");
  const [index, setIndex] = useState<SuggestIndex | null>(null);
  const [focused, setFocused] = useState(false);
  // Closed by Escape or by choosing; reopened by typing or an arrow key.
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const started = useRef(false);
  const listRef = useRef<HTMLUListElement | null>(null);

  function ensureIndex() {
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

  const results = useMemo(
    () =>
      index !== null && value.trim() !== ""
        ? query(index, value, cityHint).filter((s) => onlyCity === undefined || s.city === onlyCity)
        : [],
    [index, value, cityHint, onlyCity],
  );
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

  function pick(s: Suggestion) {
    setDismissed(true);
    setActive(-1);
    onPick(s);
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
          results.map((s, i) => (
            <li
              key={`${s.city}:${s.street}`}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              aria-label={suggestionName(s)}
              className={i === current ? `${styles.option} ${styles.current}` : styles.option}
              onClick={() => pick(s)}
            >
              <span className={styles.address} aria-hidden="true">
                {s.house !== "" && <span className={styles.house}>{s.house} </span>}
                {s.street}
              </span>
              {/* Whitespace between the parts keeps the visible text the same as the accessible name (axe: label-content-name-mismatch). The grid ignores it. */}
              {" "}
              <span className={styles.city} aria-hidden="true">
                {s.cityLabel}
              </span>
              {s.also !== "" && (
                <>
                  {" "}
                  <span className={styles.also} aria-hidden="true">
                    {s.also}
                  </span>
                </>
              )}
              {s.vanished && (
                <>
                  {" "}
                  <span className={styles.vanishedLabel} aria-hidden="true">
                    {VANISHED_LABEL}
                  </span>
                </>
              )}
            </li>
          ))}
      </ul>
      <div role="status" className="visually-hidden">
        {status}
      </div>
    </div>
  );
}
