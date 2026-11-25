"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { AssetVersions } from "@/lib/ui/evidence";
import { reelFrames, reelSeconds, STRIP_SIZE, type StandIn } from "@/lib/ui/reel";
import styles from "./Reel.module.css";

/**
 * The microfilm reel (Req 6.1, 6.2, 6.9, 6.10; design section 7): the Strip_Images of the Pages of one ED in image
 * order, on a film band that a CSS animation moves under the lamp.
 *
 * - The lamp is fixed at the reel's horizontal centre. The one strip that passes under it carries `data-current`: it is
 *   lit with the lamp glow, and every other strip is dimmed to about 45% (Req 6.2). The current strip is found from the
 *   film's real position, once per frame, and set on the element directly, so React does not render on every step.
 * - `data-lit` marks the frames of the Pages of the scan request in flight, and only those: a small amber tick above
 *   the frame, not a lit border.
 * - `halted` (the scan ended with a match) pauses the animation where it is.
 * - Under reduced motion the CSS shows one static, wrapped copy with only the ticks, and no current strip.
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
  const stage = useRef<HTMLDivElement>(null);
  useCurrentStrip(stage);
  const style = { "--reel-duration": `${reelSeconds(frames.length)}s` } as CSSProperties;

  return (
    <div ref={stage} className={styles.stage} data-reel="" data-halted={halted ? "" : undefined} data-empty={frames.length === 0 ? "" : undefined} aria-hidden="true">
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

/**
 * Marks with `data-current` the frame whose centre is nearest the horizontal centre of the stage (the fixed lamp). It
 * reads the positions of the first two frames each animation frame (their distance is the pitch), so it follows the
 * film exactly, whatever the CSS duration. Does nothing under reduced motion, where the reel does not move.
 */
function useCurrentStrip(stage: React.RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const el = stage.current;
    if (el === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const track = el.firstElementChild;
    if (track === null) return;
    let raf = 0;
    let current: Element | null = null;
    const step = (): void => {
      raf = requestAnimationFrame(step);
      const frames = track.children;
      if (frames.length < 2) return;
      const first = frames[0].getBoundingClientRect();
      const pitch = frames[1].getBoundingClientRect().left - first.left;
      if (pitch <= 0) return;
      const box = el.getBoundingClientRect();
      const k = Math.round((box.left + box.width / 2 - first.left - first.width / 2) / pitch);
      const next = frames[Math.min(Math.max(k, 0), frames.length - 1)];
      if (next === current) return;
      current?.removeAttribute("data-current");
      next.setAttribute("data-current", "");
      current = next;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [stage]);
}
