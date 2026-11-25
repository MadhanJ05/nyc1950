"use client";

import { useState } from "react";
import { LedgerLine } from "@/components/LedgerLine/LedgerLine";
import { Reel } from "@/components/Reel/Reel";
import type { PersonOut } from "@/lib/reader/types";
import type { AssetVersions } from "@/lib/ui/evidence";
import { LINE_CROP_SIZE } from "@/lib/ui/evidence";
import { PROGRESS_TEXT } from "@/lib/ui/messages";
import type { SearchState } from "@/lib/ui/orchestrator";
import { foundText, type StandIn } from "@/lib/ui/reel";
import { useThrottledText } from "@/lib/ui/useReading";
import styles from "./ReadingScreen.module.css";

/**
 * The Reading_Screen (Req 6; design section 7): the Ledger_Line, the Reel of the current ED, a cancel control and a
 * polite live region. It is loaded on demand and warmed when the address field gets focus.
 *
 * - The Reel and Ledger_Line follow `state.ledger.ed`: a new ED mounts a new Reel (Req 6.4).
 * - When the scan ends with a match the Reel stops and the Ledger_Line says "Found · ..." (Req 6.5).
 * - `moment` is the person whose Line_Crop is held in a lamp frame for a moment before the Record (Req 6.6).
 * - The live region announces a change of ED and the end of the scan, at most every 5 s (Req 6.8).
 */
export function ReadingScreen({
  state,
  moment,
  onCancel,
  versions,
  standIns,
}: {
  state: SearchState;
  moment: PersonOut | null;
  onCancel: () => void;
  versions: AssetVersions;
  standIns: readonly StandIn[] | null;
}) {
  const ed = state.ledger?.ed ?? null;
  const pages = ed === null ? null : (state.started?.eds.find((e) => e.ed === ed)?.pages ?? null);
  const found = foundText(state.result);
  const ended = state.result !== null;

  const announce = ended ? PROGRESS_TEXT.announceEnd(found) : ed !== null ? PROGRESS_TEXT.announceEd(ed) : "";
  const spoken = useThrottledText(announce);

  return (
    // data-screen: the stable code marker of the Reading_Screen (nyc-map Req 5.2, Budget_Check).
    <section className={styles.screen} data-reading="" data-screen="reading-screen" aria-labelledby="reading-title">
      {/* The Home heading is collapsed and inert while a Search runs (HeroIntro), so this screen carries the page's h1. */}
      <h1 id="reading-title" className="visually-hidden">
        Reading the district
      </h1>
      <LedgerLine state={state} found={found} />
      <div className={styles.gate}>
        <Reel
          key={ed ?? "none"}
          ed={ed ?? ""}
          pages={pages ?? NO_PAGES}
          inFlight={state.inFlight}
          halted={found !== null}
          versions={versions}
          standIns={standIns}
        />
        {moment !== null && <FoundLine key={moment.evidence.line_crop_url} person={moment} />}
      </div>
      <div className={styles.actions}>
        {moment === null && (
          <button type="button" className={styles.cancel} onClick={onCancel}>
            {PROGRESS_TEXT.cancel}
          </button>
        )}
      </div>
      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {spoken}
      </div>
    </section>
  );
}

const NO_PAGES: readonly string[] = [];

/** The found line in a lamp frame (Req 6.6). A crop that cannot load leaves nothing behind. */
function FoundLine({ person }: { person: PersonOut }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const { evidence } = person;
  return (
    <figure className={styles.reelFound} data-found-line="">
      {/* eslint-disable-next-line @next/next/no-img-element -- the Line_Crop route answers the final JPEG */}
      <img
        className={styles.reelFoundImg}
        src={evidence.line_crop_url}
        alt={PROGRESS_TEXT.foundAlt}
        width={LINE_CROP_SIZE.width}
        height={LINE_CROP_SIZE.height}
        decoding="async"
        onError={() => setFailed(true)}
      />
      <figcaption className={`ref ${styles.reelFoundRef}`}>
        DISTRICT {evidence.ed} · LINE {evidence.line}
      </figcaption>
    </figure>
  );
}
