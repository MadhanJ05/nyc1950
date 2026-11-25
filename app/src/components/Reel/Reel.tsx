"use client";

import { useMemo, useState, type CSSProperties } from "react";
import type { AssetVersions } from "@/lib/ui/evidence";
import { reelFrames, reelSeconds, STRIP_SIZE, type StandIn } from "@/lib/ui/reel";
import styles from "./Reel.module.css";

/**
 * The microfilm reel (Req 6.1, 6.2, 6.9, 6.10; design section 7): the Strip_Images of the Pages of one ED in image
 * order, on a film band that a CSS animation moves under the lamp.
 *
 * - `data-lit` marks the frames of the Pages of the scan request in flight, and only those.
 * - `halted` (the scan ended with a match) pauses the animation where it is.
 * - Under reduced motion the CSS shows one static, wrapped copy with an outline on the lit frames.
 * - A strip that fails to load becomes an empty span of the same size, and the reel goes on.
 * - Frames have a fixed size and lazy images, so loading moves nothing. The decorative reel is hidden from assistive
 *   technology: the Ledger_Line carries the facts.
 * - `standIns` (Fixture_Mode only): pages without an image there are drawn with the fixture strips; their frames carry
 *   `data-stand-in`, and the lit state still follows the page that is really being read.
 */
export function Reel({
  ed,
  pages,
  inFlight,
  halted,
  versions,
  standIns,
}: {
  ed: string;
  pages: readonly string[];
  inFlight: readonly string[];
  halted: boolean;
  versions: AssetVersions;
  standIns: readonly StandIn[] | null;
}) {
  const frames = useMemo(() => reelFrames(ed, pages, versions, standIns), [ed, pages, versions, standIns]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const style = { "--reel-duration": `${reelSeconds(frames.length)}s` } as CSSProperties;

  return (
    <div className={styles.stage} data-reel="" data-halted={halted ? "" : undefined} data-empty={frames.length === 0 ? "" : undefined} aria-hidden="true">
      <div className={styles.track} style={style}>
        {[0, 1].map((copy) =>
          frames.map((f, i) => {
            const key = `${copy}-${i}`;
            const lit = inFlight.includes(f.file);
            return (
              <div
                key={key}
                className={styles.reelFrame}
                data-lit={lit ? "" : undefined}
                data-stand-in={f.standIn ? "" : undefined}
                data-file={f.file}
                data-extra={copy === 1 || i >= pages.length ? "" : undefined}
              >
                {failed.has(key) ? (
                  <span className={styles.blank} data-blank="" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- the Strip route answers the final grayscale JPEG
                  <img
                    className={styles.img}
                    src={f.src}
                    alt=""
                    width={STRIP_SIZE.width}
                    height={STRIP_SIZE.height}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={() => setFailed((prev) => new Set(prev).add(key))}
                  />
                )}
              </div>
            );
          }),
        )}
      </div>
      <div className={styles.lamp} />
    </div>
  );
}
