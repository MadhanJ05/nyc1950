"use client";

import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { mapWorld } from "@/lib/map/world";
import formStyles from "@/components/AddressForm/AddressForm.module.css";
import fieldStyles from "./MapSearchField.module.css";
import styles from "./ShellSearch.module.css";

/** Written out (not imported from MapSearchField), so this first-load file carries no Combobox code. */
const TEXT = { label: "Manhattan address", button: "Search 1950", placeholder: "Search another address" } as const;

/** The app router, or null outside it (a static render in a test): the hook is always called, so the order holds. */
function useOptionalRouter(): ReturnType<typeof useRouter> | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

/** The Map_Home URL that runs a Search for the typed text (read by MapSearchBar, Req 61.9). */
export const homeSearchHref = (text: string): string => `/?q=${encodeURIComponent(text.trim())}`;

/**
 * The persistent search bar of a Map_Record and the Map_Exhibition (nyc-map Req 61.9, 29 Nov 2026): a plain field and
 * the arrow button, in the same place as Map_Home's (the Panel's top from 900 px, floating at the top of the screen
 * below it). A submit goes to Map_Home with `?q=` by client navigation, so the map stays mounted, and Map_Home's bar
 * runs the Search there. On Map_Home it draws nothing: Map_Home has its own bar with Suggestions.
 */
export function ShellSearch() {
  const world = mapWorld(useSelectedLayoutSegments());
  const router = useOptionalRouter();
  const uid = useId();
  const [text, setText] = useState("");
  if (world === "home") return null;
  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (text.trim() === "") return;
    if (router) router.push(homeSearchHref(text));
    else window.location.assign(homeSearchHref(text));
  };
  return (
    <form className={`${formStyles.form} ${fieldStyles.form} ${styles.form}`} onSubmit={submit} role="search" aria-label="Find a Manhattan address" data-shell-search="">
      <label className={`label ${formStyles.label}`} htmlFor={`${uid}-q`}>
        {TEXT.label}
      </label>
      <div className={fieldStyles.row}>
        <input
          id={`${uid}-q`}
          name="q"
          type="text"
          className={formStyles.input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={TEXT.placeholder}
          autoComplete="off"
          autoCapitalize="words"
        />
        <button type="submit" className={`${formStyles.submit} ${fieldStyles.submit}`}>
          <span className="visually-hidden">{TEXT.button}</span>
          <span className={fieldStyles.go} aria-hidden="true">
            &rarr;
          </span>
        </button>
      </div>
    </form>
  );
}
