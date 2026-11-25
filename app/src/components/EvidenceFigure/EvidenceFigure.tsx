"use client";

import { useEffect, useRef, useState } from "react";
import { chooseEvidence, evidenceAlt, type AssetVersions } from "@/lib/ui/evidence";
import { EVIDENCE_TEXT, RECORD_TEXT } from "@/lib/ui/messages";
import type { Evidence, PersonOut, SegmentOut } from "@/lib/reader/types";
import styles from "./EvidenceFigure.module.css";

type Health = "ok" | "unavailable" | "withheld";

/**
 * The handwritten evidence beside one person (Req 10; design section 8).
 *
 * - `detected` evidence: the Line_Crop, captioned `SHEET S · LINE N`.
 * - `calibrated` evidence: the Name_Side_Thumbnail with the Calibrated_Caption, and no Line_Crop request.
 * - a Withheld_Page: the Withheld_Note and no `<img>`, so no image of that Page is requested.
 *
 * Every image has fixed `width` and `height` and a fixed box, so loading moves nothing (Req 10.6). When an image
 * fails, one HEAD request tells 410 (withheld on request: the note) from anything else (a 502 or a network
 * failure: "couldn't be loaded right now" with a retry). The ED, sheet and line stay visible in every state.
 */
export function EvidenceFigure({
  person,
  segment,
  lowConfidence,
  versions,
  onOpen,
}: {
  person: PersonOut;
  segment: Pick<SegmentOut, "header" | "suppressed_lines" | "geometry_source">;
  lowConfidence: boolean;
  versions: AssetVersions;
  /** Opens the Page_Viewer (task 5.4). Until it exists the button does nothing. */
  onOpen?: (evidence: Evidence) => void;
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

  const note = lowConfidence ? <span className={styles.low}>{RECORD_TEXT.lowConfidenceNote}</span> : null;

  if (choice.kind === "withheld") {
    return (
      <figure className={styles.figure} data-evidence="withheld">
        <div className={`${styles.box} ${styles.text}`}>
          <p>{choice.note}</p>
        </div>
        <figcaption className={`ref ${styles.caption}`}>
          <span>{choice.reference}</span>
          {note}
        </figcaption>
      </figure>
    );
  }

  const thumb = choice.kind === "thumb";
  return (
    <figure className={styles.figure} data-evidence={choice.kind}>
      {health === "unavailable" ? (
        <div className={`${styles.box} ${thumb ? styles.thumbBox : styles.lineBox} ${styles.text}`} role="group">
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
        <button type="button" className={`${styles.open} ${thumb ? styles.thumbOpen : ""}`} aria-label={choice.buttonName} onClick={() => onOpen?.(evidence)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG; next/image would re-encode it */}
          <img
            key={attempt}
            className={`${styles.img} ${thumb ? styles.thumbBox : styles.lineBox}`}
            src={choice.src}
            alt={thumb ? `Name side of the page, where line ${evidence.line} is written` : evidenceAlt(person.person)}
            width={choice.width}
            height={choice.height}
            loading="lazy"
            decoding="async"
            onError={() => void imageFailed(choice.src)}
          />
        </button>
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
        {note}
      </figcaption>
    </figure>
  );
}
