"use client";

import { AddressForm } from "@/components/AddressForm/AddressForm";
import { ProgressLine } from "@/components/ProgressLine/ProgressLine";
import { StatusBanner } from "@/components/StatusBanner/StatusBanner";
import { useSearch } from "@/components/SearchApp/SearchApp";
import { effectiveService } from "@/lib/ui/notices";
import styles from "./HomeSearch.module.css";

/**
 * Home's client island: the Address_Form, which starts a Search, and under it the compact progress line or what a
 * Search that ended without a record has to say. A Search that ends with a record is shown by SearchApp in place
 * of the whole hero.
 */
export function HomeSearch() {
  const { state, running, start, cancel, retry } = useSearch();
  const ended = state !== null && (state.phase === "done" || state.phase === "failed");
  return (
    <div className={styles.search}>
      <AddressForm onSubmit={start} />
      {running && state && (
        <div className={styles.status}>
          <ProgressLine state={state} onCancel={cancel} />
        </div>
      )}
      {ended && (
        <div className={styles.status}>
          <StatusBanner
            result={state.result}
            notices={state.notices}
            service={effectiveService(state)}
            fallbackMessage={state.result?.message ?? state.resolve?.message}
            onRetry={retry}
          />
        </div>
      )}
    </div>
  );
}
