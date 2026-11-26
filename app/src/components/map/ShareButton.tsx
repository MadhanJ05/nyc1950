"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./ShareButton.module.css";

/** The Share button's fixed strings (Req 52.9, 52.10). */
export const SHARE_TEXT = { share: "Share", copied: "Link copied", field: "Link to this view" } as const;
/** Asks the live map's Camera_URL writer (lib/map/urlSync.ts) to write now; written out so this file imports no map code. */
export const URL_FLUSH_EVENT = "po:url-flush";

/**
 * "Share" (nyc-map task 9.15; Req 52.9, 52.10): flushes the pending Camera_URL write, then copies the page's absolute
 * URL with its canonical Camera_URL with `navigator.clipboard.writeText` and says "Link copied" in a polite status.
 * Without the clipboard API, or when the write is rejected, a read-only field "Link to this view" shows the same URL,
 * focused with its whole text selected. No storage write and no request. A plain action, not a choice of answer.
 */
export function ShareButton() {
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (fallback === null) return;
    field.current?.focus();
    field.current?.select();
  }, [fallback]);
  const share = async (): Promise<void> => {
    window.dispatchEvent(new Event(URL_FLUSH_EVENT));
    const url = window.location.href;
    try {
      if (typeof navigator.clipboard?.writeText !== "function") throw new Error("no clipboard");
      await navigator.clipboard.writeText(url);
      setFallback(null);
      setStatus(SHARE_TEXT.copied);
    } catch {
      setStatus("");
      setFallback(url);
    }
  };
  return (
    <div className={styles.share} data-share="">
      <button type="button" className={styles.button} onClick={() => void share()}>
        {SHARE_TEXT.share}
      </button>
      {fallback !== null ? (
        <input ref={field} className={styles.field} readOnly value={fallback} aria-label={SHARE_TEXT.field} onFocus={(e) => e.currentTarget.select()} />
      ) : null}
      <p role="status" aria-live="polite" className={styles.status}>
        {status}
      </p>
    </div>
  );
}
