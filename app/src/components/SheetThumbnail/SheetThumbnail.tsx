"use client";

import { useEffect, useRef, useState } from "react";
import { openRequest, type ViewerOpen } from "@/lib/ui/pageViewer";
import type { CalibratedSheet } from "@/lib/ui/evidence";
import { EVIDENCE_TEXT } from "@/lib/ui/messages";
import type { Evidence } from "@/lib/reader/types";
import styles from "./SheetThumbnail.module.css";

type Health = "ok" | "unavailable" | "withheld";

/**
 * The Name_Side_Thumbnail of one calibrated sheet, shown once at the top of that sheet's part of a Match_Section
 * (Req 10.2). Its caption names the sheet and the line range. It opens the Page_Viewer on the page.
 *
 * The image has fixed `width` and `height` in a fixed box. When it fails, one HEAD request tells 410 (the Page was
 * withheld after this page was rendered: the note, no image) from anything else ("couldn't be loaded right now" with
 * a retry). The ED and sheet stay visible in every state.
 */
export function SheetThumbnail({
  sheet,
  onOpen,
  onPreload,
}: {
  sheet: CalibratedSheet;
  onOpen?: (req: ViewerOpen) => void;
  onPreload?: (evidence: Evidence | null) => void;
}) {
  const [health, setHealth] = useState<Health>("ok");
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function imageFailed(): Promise<void> {
    let next: Health = "unavailable";
    try {
      const res = await fetch(sheet.src, { method: "HEAD" });
      if (res.status === 410) next = "withheld";
    } catch {
      // a network failure reads as "couldn't be loaded right now"
    }
    if (alive.current) setHealth(next);
  }

  return (
    <figure className={styles.figure} data-sheet-thumbnail="" data-evidence-state={health}>
      {health === "ok" ? (
        <button type="button" className={styles.open} aria-label={sheet.buttonName}
          onClick={(e) => onOpen?.(openRequest(e.currentTarget, sheet.evidence, sheet.sheet))}
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse") onPreload?.(sheet.evidence);
          }}
          onPointerLeave={() => onPreload?.(null)}
          onFocus={() => onPreload?.(sheet.evidence)}
          onBlur={() => onPreload?.(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG; next/image would re-encode it */}
          <img
            key={attempt}
            className={styles.img}
            src={sheet.src}
            alt={`Name side of sheet ${sheet.sheet}, lines ${sheet.firstLine} to ${sheet.lastLine}`}
            width={sheet.width}
            height={sheet.height}
            loading="lazy"
            decoding="async"
            onError={() => void imageFailed()}
          />
        </button>
      ) : (
        <div className={`${styles.box} ${styles.text}`} role="group">
          <p>{health === "withheld" ? EVIDENCE_TEXT.withheldNote : EVIDENCE_TEXT.imageUnavailable}</p>
          {health === "unavailable" && (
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
          )}
        </div>
      )}
      <figcaption className={`ref ${styles.caption}`}>
        <span>{sheet.caption}</span>
        <span>DISTRICT {sheet.ed}</span>
      </figcaption>
    </figure>
  );
}
