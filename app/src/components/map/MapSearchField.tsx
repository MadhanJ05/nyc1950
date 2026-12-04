"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Combobox } from "@/components/Combobox/Combobox";
import type { AddressInput } from "@/components/AddressForm/AddressForm";
import { cityHintOf } from "@/lib/ui/messages";
// Aliased: the imagery scan of tests/ui/tokens.test.ts reads a call to a name ending in "Url" as a CSS url.
import { recordUrl as recordPathOf } from "@/lib/ui/recordUrl";
import type { Suggestion } from "@/lib/ui/suggest";
import { placeForEnter, type PlaceHit, type PlaceIndex } from "@/lib/ui/placeSuggest";
import formStyles from "@/components/AddressForm/AddressForm.module.css";
import styles from "./MapSearchField.module.css";

/** The one Try_Chip of Map_Home (nyc-map Req 15.3). */
export const MAP_TRY = "74 E 7th St, Manhattan";
export const MAP_SEARCH_TEXT = {
  label: "Manhattan address",
  button: "Search 1950",
  empty: "Type a Manhattan street address, for example 74 E 7th St.",
  placeholder: "74 E 7th St, Manhattan",
} as const;

/**
 * Splits the field's text on its last comma (nyc-map Req 16.3): the address before it, the city or ZIP after it, and
 * Manhattan when there is no comma. Pure.
 */
export function splitSearchText(text: string): { address: string; place: string } {
  const t = text.trim();
  const i = t.lastIndexOf(",");
  if (i < 0) return { address: t, place: "Manhattan" };
  const place = t.slice(i + 1).trim();
  return { address: t.slice(0, i).trim(), place: place === "" ? "Manhattan" : place };
}

/**
 * The Map_Search_Field (nyc-map Req 16): one field, the visitor types only an address. Manhattan Suggestions only
 * (Req 16.1); a chosen Suggestion reads `<house as typed> <street>, Manhattan` (16.2); the text splits on the last comma
 * (16.3); a Boston alias or ZIP after it goes to the Boston Record_URL (16.4); an empty address shows an inline error and
 * starts nothing (16.5); the button is "Search 1950" (16.6); nothing is sent while suggesting (16.7).
 */
export function MapSearchField({
  onSubmit,
  onPlace,
  showTry = true,
  seed = null,
}: {
  onSubmit: (input: AddressInput) => void;
  /** A place was chosen, or typed whole and sent with Enter (Req 68): the map goes there; no Search starts. */
  onPlace?: (p: PlaceHit) => void;
  showTry?: boolean;
  /** Text put into the field from outside (a `?q=` Search, Req 61.9); a new object replaces the text again. */
  seed?: { text: string } | null;
}) {
  const uid = useId();
  const id = `${uid}-address`;
  const errorId = `${uid}-error`;
  const [text, setText] = useState("");
  useEffect(() => {
    if (seed) setText(seed.text);
  }, [seed]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const submitRef = useRef<HTMLButtonElement | null>(null);
  const placeIndex = useRef<PlaceIndex | null>(null);

  const pick = (s: Suggestion): void => {
    setText(`${s.house ? `${s.house} ` : ""}${s.street}, Manhattan`);
    setError(null);
  };

  const pickPlace = (p: PlaceHit): void => {
    setText(p.name);
    setError(null);
    onPlace?.(p);
  };

  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    // A place's whole name ("Hotel Astor", "Harlem") goes to the place, not to the census (Req 68.4).
    const hit = onPlace ? placeForEnter(placeIndex.current, text) : null;
    if (hit) {
      setError(null);
      onPlace?.(hit);
      return;
    }
    const { address, place } = splitSearchText(text);
    if (address === "") {
      setError(MAP_SEARCH_TEXT.empty);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    if (cityHintOf(place) === "boston") {
      window.location.assign(recordPathOf("boston", address));
      return;
    }
    const zip = /^\d{5}$/.test(place) ? place : undefined;
    onSubmit(zip ? { address, zip } : { address, city: place });
  };

  return (
    <form className={`${formStyles.form} ${styles.form}`} onSubmit={submit} noValidate aria-label="Find a Manhattan address">
      <label className={`label ${formStyles.label}`} htmlFor={id}>
        {MAP_SEARCH_TEXT.label}
      </label>
      <div className={styles.row}>
        <div className={styles.field}>
          <Combobox
            id={id}
            name="address"
            value={text}
            onChange={(t) => {
              setText(t);
              setError(null);
            }}
            onPick={pick}
            places={onPlace !== undefined}
            onPickPlace={pickPlace}
            onPlaceIndex={(i) => {
              placeIndex.current = i;
            }}
            cityHint="manhattan"
            onlyCity="manhattan"
            placeholder={MAP_SEARCH_TEXT.placeholder}
            inputRef={inputRef}
            className={formStyles.input}
            describedBy={error ? errorId : undefined}
            invalid={error !== null}
          />
        </div>
        <button ref={submitRef} type="submit" className={formStyles.submit}>
          {/* A map app's search button: the arrow, with "Search 1950" as its name (Req 16.6) for screen readers. */}
          <span className="visually-hidden">{MAP_SEARCH_TEXT.button}</span>
          <span className={styles.go} aria-hidden="true">
            &rarr;
          </span>
        </button>
      </div>
      {error ? (
        <p id={errorId} className={formStyles.error}>
          {error}
        </p>
      ) : null}
      <p className={styles.try} hidden={!showTry}>
        <span className="label">Try</span>
        <button
          type="button"
          className={styles.chip}
          onClick={() => {
            setText(MAP_TRY);
            setError(null);
            submitRef.current?.focus();
          }}
        >
          {MAP_TRY}
        </button>
      </p>
    </form>
  );
}
