"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Combobox } from "@/components/Combobox/Combobox";
import { TryChips } from "@/components/TryChips/TryChips";
import {
  cityHintOf,
  cityParam,
  COVERAGE_ALIASES,
  exampleText,
  FORM_TEXT,
  INVALID_TEXT,
  suggestionAddress,
  TRY_EXAMPLES,
  type TryExample,
} from "@/lib/ui/messages";
import type { InvalidField } from "@/lib/ui/placement";
import type { Suggestion } from "@/lib/ui/suggest";
import styles from "./AddressForm.module.css";

/** What a valid submit hands over: the fields of a Resolve_Request (Req 2.6). */
export interface AddressInput {
  address: string;
  city?: string;
  zip?: string;
}

const PLACEHOLDER_MS = 4000;
const NONE: readonly InvalidField[] = [];

/**
 * The Address_Form: street address (the Combobox), city or neighborhood, "Read 1950" and the Try_Chips.
 * Inline errors are linked with `aria-describedby`; a submit with no street starts nothing.
 */
export function AddressForm({
  onSubmit,
  invalidFields = NONE,
}: {
  onSubmit: (input: AddressInput) => void;
  /** Req 15.4: the fields that the resolver named in `invalid_fields`. Each gets an inline error; the input stays. */
  invalidFields?: readonly InvalidField[];
}) {
  const uid = useId();
  const streetId = `${uid}-street`;
  const cityId = `${uid}-city`;
  const errorId = `${uid}-street-error`;
  const cityErrorId = `${uid}-city-error`;
  const listId = `${uid}-places`;

  const [street, setStreet] = useState("");
  const [city, setCity] = useState("");
  // The Suggestion that filled the street field, kept until the visitor edits the street text.
  const [picked, setPicked] = useState<Suggestion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exampleIndex, setExampleIndex] = useState(0);
  // The resolver's invalid fields, until the visitor edits that field. A ZIP is typed into the city field.
  const [serverStreet, setServerStreet] = useState(false);
  const [serverCity, setServerCity] = useState<InvalidField | null>(null);

  const streetRef = useRef<HTMLInputElement | null>(null);
  const submitRef = useRef<HTMLButtonElement | null>(null);
  const cityRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const street = invalidFields.includes("address");
    const cityField = invalidFields.includes("zip") ? "zip" : invalidFields.includes("city") ? "city" : null;
    setServerStreet(street);
    setServerCity(cityField);
    if (street) streetRef.current?.focus();
    else if (cityField !== null) cityRef.current?.focus();
  }, [invalidFields]);

  // Placeholder cycling (Req 2.7): every 4 s, never under reduced motion.
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      timer = undefined;
      if (mq?.matches) {
        setExampleIndex(0);
        return;
      }
      timer = setInterval(() => setExampleIndex((i) => (i + 1) % TRY_EXAMPLES.length), PLACEHOLDER_MS);
    };
    sync();
    mq?.addEventListener?.("change", sync);
    return () => {
      clearInterval(timer);
      mq?.removeEventListener?.("change", sync);
    };
  }, []);

  const streetError = error ?? (serverStreet ? INVALID_TEXT.address : null);

  function fillFromSuggestion(s: Suggestion) {
    setStreet(suggestionAddress(s));
    setCity(s.cityLabel);
    setPicked(s);
    setError(null);
    setServerStreet(false);
    setServerCity(null);
  }

  function fillFromExample(e: TryExample) {
    setStreet(e.address);
    setCity(e.city);
    setPicked(null);
    setError(null);
    setServerStreet(false);
    setServerCity(null);
    submitRef.current?.focus();
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const address = street.trim();
    if (address === "") {
      setError(FORM_TEXT.streetEmpty);
      streetRef.current?.focus();
      return;
    }
    let param = cityParam(city);
    if (param.city === undefined && param.zip === undefined && picked !== null) param = { city: picked.cityLabel };
    setError(null);
    setServerStreet(false);
    setServerCity(null);
    onSubmit({ address, ...param });
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate aria-label="Find an address">
      <div className={styles.fields}>
        <div className={styles.field}>
          <label className={`label ${styles.label}`} htmlFor={streetId}>
            {FORM_TEXT.streetLabel}
          </label>
          <Combobox
            id={streetId}
            name="address"
            value={street}
            onChange={(text) => {
              setStreet(text);
              setPicked(null);
              setError(null);
              setServerStreet(false);
            }}
            onPick={fillFromSuggestion}
            cityHint={cityHintOf(city)}
            placeholder={exampleText(TRY_EXAMPLES[exampleIndex])}
            inputRef={streetRef}
            className={styles.input}
            describedBy={streetError ? errorId : undefined}
            invalid={streetError !== null}
          />
          {streetError && (
            <p id={errorId} className={styles.error}>
              {streetError}
            </p>
          )}
        </div>

        <div className={styles.field}>
          <label className={`label ${styles.label}`} htmlFor={cityId}>
            {FORM_TEXT.cityLabel}
          </label>
          <input
            id={cityId}
            name="city"
            type="text"
            className={styles.input}
            value={city}
            list={listId}
            autoComplete="off"
            autoCapitalize="words"
            spellCheck={false}
            enterKeyHint="search"
            ref={cityRef}
            aria-invalid={serverCity !== null ? true : undefined}
            aria-describedby={serverCity !== null ? cityErrorId : undefined}
            onChange={(e) => {
              setCity(e.target.value);
              setServerCity(null);
            }}
          />
          {serverCity !== null && (
            <p id={cityErrorId} className={styles.error}>
              {INVALID_TEXT[serverCity]}
            </p>
          )}
          <datalist id={listId}>
            {COVERAGE_ALIASES.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </div>

        <div className={`${styles.field} ${styles.action}`}>
          <button ref={submitRef} type="submit" className={styles.submit}>
            <span>{FORM_TEXT.submit}</span>
            <span className={styles.arrow} aria-hidden="true">
              &rarr;
            </span>
          </button>
        </div>
      </div>

      <TryChips onPick={fillFromExample} />
    </form>
  );
}
