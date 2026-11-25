"use client";

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { chooseEvidence, evidenceAlt, sheetLabel, type AssetVersions } from "@/lib/ui/evidence";
import { openRequest, type ViewerOpen } from "@/lib/ui/pageViewer";
import { EVIDENCE_TEXT } from "@/lib/ui/messages";
import type { Evidence, PersonOut, SegmentOut } from "@/lib/reader/types";
import styles from "./EvidenceFigure.module.css";

type Health = "ok" | "unavailable" | "withheld";

/**
 * The handwritten evidence beside one person (Req 10; design section 8).
 *
 * - `detected` evidence: the Line_Crop, captioned `SHEET S · LINE N`.
 * - `calibrated` evidence: its text reference (`Sheet 7 \u00b7 line 3`) and a "See it on the page" button. The page
 *   thumbnail is shown once per sheet by `SheetThumbnail`, so no image is requested here (Req 10.2).
 * - a Withheld_Page: its text reference only and no `<img>`, so no image of that Page is requested. The Withheld_Note
 *   is shown once per sheet by `MatchSection`; a 410 learned late puts it on the row.
 *
 * Every image has fixed `width` and `height` and a fixed box, so loading moves nothing (Req 10.6). When an image
 * fails, one HEAD request tells 410 (withheld on request: the note) from anything else (a 502 or a network
 * failure: "couldn't be loaded right now" with a retry). The ED, sheet and line stay visible in every state.
 */
export function EvidenceFigure({
  person,
  segment,
  versions,
  onOpen,
  onPreload,
}: {
  person: PersonOut;
  segment: Pick<SegmentOut, "header" | "suppressed_lines" | "geometry_source">;
  versions: AssetVersions;
  /** Opens the Page_Viewer on this evidence (Req 10.4). */
  onOpen?: (req: ViewerOpen) => void;
  /** Hover or focus of the opener: after a 150 ms dwell, fetches the viewer code and the page's preview image. `null`: it left. */
  onPreload?: (evidence: Evidence | null) => void;
}) {
  const { evidence } = person;
  const [health, setHealth] = useState<Health>("ok");
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const sheet = sheetLabel(segment.header?.sheet_number, evidence.image_index);
  const openerProps = {
    onClick: (e: MouseEvent<HTMLButtonElement>) => onOpen?.(openRequest(e.currentTarget, evidence, sheet)),
    onPointerEnter: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === "mouse") onPreload?.(evidence);
    },
    onPointerLeave: () => onPreload?.(null),
    onFocus: () => onPreload?.(evidence),
    onBlur: () => onPreload?.(null),
  };
  const choice = chooseEvidence(evidence, segment, health === "withheld", versions);

  async function imageFailed(src: string): Promise<void> {
    let next: Health = "unavailable";
    try {
      const res = await fetch(src, { method: "HEAD" });
      if (res.status === 410) next = "withheld";
    } catch {
      // a network failure reads as "couldn't be loaded right now"
    }
    if (alive.current) setHealth(next);
  }

  if (choice.kind === "withheld") {
    // A Withheld_Page: the note is said once per sheet by MatchSection, so the row shows its reference only. A 410 seen
    // late (`choice.note` set) says it on the row, because no sheet note was rendered for that page.
    return (
      <figure className={`${styles.figure} ${choice.note === null ? styles.textOnly : ""}`} data-evidence="withheld">
        {choice.note !== null && (
          <div className={`${styles.box} ${styles.text}`}>
            <p>{choice.note}</p>
          </div>
        )}
        <figcaption className={`ref ${styles.caption}`}>
          <span>{choice.reference}</span>
        </figcaption>
      </figure>
    );
  }

  if (choice.kind === "calibrated") {
    return (
      <figure className={`${styles.figure} ${styles.textOnly}`} data-evidence="calibrated">
        <figcaption className={`ref ${styles.caption}`}>
          <span>{choice.caption}</span>
          <span>DISTRICT {evidence.ed}</span>
        </figcaption>
        <button type="button" className={styles.seeIt} aria-label={choice.buttonName} {...openerProps}>
          {EVIDENCE_TEXT.seeItOnPage}
        </button>
      </figure>
    );
  }

  return (
    <figure className={styles.figure} data-evidence={choice.kind}>
      {health === "unavailable" ? (
        <div className={`${styles.box} ${styles.lineBox} ${styles.text}`} role="group">
          <p>{EVIDENCE_TEXT.imageUnavailable}</p>
          <button
            type="button"
            className={styles.retry}
            onClick={() => {
              setHealth("ok");
              setAttempt((n) => n + 1);
            }}
          >
            {EVIDENCE_TEXT.retry}
          </button>
        </div>
      ) : (
        <div className={styles.scroller}>
          <button type="button" className={styles.open} aria-label={choice.buttonName} {...openerProps}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG; next/image would re-encode it */}
            <img
              key={attempt}
              className={`${styles.img} ${styles.lineBox}`}
              src={choice.src}
              alt={evidenceAlt(person.person)}
              width={choice.width}
              height={choice.height}
              loading="lazy"
              decoding="async"
              onError={() => void imageFailed(choice.src)}
            />
          </button>
        </div>
      )}
      <figcaption className={`ref ${styles.caption}`}>
        {health === "unavailable" ? (
          <span>{choice.reference}</span>
        ) : (
          <>
            <span>{choice.caption}</span>
            <span>DISTRICT {evidence.ed}</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}
