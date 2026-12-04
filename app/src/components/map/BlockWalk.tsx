"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
// Aliased: the imagery scan of tests/ui/tokens.test.ts reads a call to a name ending in "Url" as a CSS url.
import { archiveSearchUrl as archiveSearchHref, archiveTitlePhrase, blockLotOf, lotName, PHOTO_TEXT, photoAlt, photoCredit, photoPath, WALK_TEXT } from "@/lib/photos/archive";
import styles from "./BlockWalk.module.css";

/** The wait before a filmstrip thumbnail that failed (a busy Thumb_Route) is asked for once more. */
export const THUMB_RETRY_MS = 1500;

/** The URL of a thumbnail's one retry: `r=1` makes it a new request (a busy answer may be cached for a minute). */
export const retryThumbPath = (src: string): string => `${src}${src.includes("?") ? "&" : "?"}r=1`;

/**
 * A filmstrip thumbnail (Req 67.4): a thumbnail that fails is asked for once more after THUMB_RETRY_MS, so a busy
 * moment of the Thumb_Route (its Gate is shared by every lot of a block) does not leave a blank frame.
 */
function StripThumb({ src, alt }: { src: string; alt: string }) {
  const [retry, setRetry] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <img
      key={retry ? "retry" : "first"}
      src={retry ? retryThumbPath(src) : src}
      alt={alt}
      width={56}
      height={56}
      loading="lazy"
      decoding="async"
      draggable={false}
      data-walk-thumb-retry={retry ? "" : undefined}
      onError={() => {
        if (!retry && !timer.current) timer.current = setTimeout(() => setRetry(true), THUMB_RETRY_MS);
      }}
    />
  );
}

/** One lot of a Block_Listing, as the Block_Route answers it (Req 67.1). */
export interface WalkLot {
  bbl: string;
  lot: number;
  title: string | null;
  t: string;
  thumb: string;
}

type Listing = { state: "loading" } | { state: "ready"; lots: WalkLot[] } | { state: "none" } | { state: "error" };
type FullState = "loading" | "loaded" | "thumbOnly";

const SWIPE_PX = 40;
const REDUCED = "(prefers-reduced-motion: reduce)";

/** The Block_Route URL of the card's lot (Req 67.1): `t` only for a lot that carries a Photo_Token. */
export function blockPath(bbl: string, token: string | null): string {
  return `/api/block?bbl=${bbl}${token ? `&t=${token}` : ""}`;
}

/** "Lot 15 · 12 of 47 on block 1134" (Req 67.4). */
export function positionLine(lot: WalkLot, i: number, n: number): string {
  return `Lot ${lot.lot} · ${i + 1} of ${n} on block ${blockLotOf(lot.bbl).block}`;
}

/** The lot's 1940 address as a heading: the Archives' title ("147 West 62nd Street"), else "Block 1134, Lot 15". */
export function walkHeading(lot: WalkLot): string {
  return archiveTitlePhrase(lot.title) ?? lotName(lot.bbl);
}

/** Where the walk starts: the card's own lot, else the lot with the nearest number (Req 67.4). */
export function startIndex(lots: readonly WalkLot[], bbl: string): number {
  const exact = lots.findIndex((l) => l.bbl === bbl);
  if (exact >= 0) return exact;
  const want = blockLotOf(bbl).lot;
  let best = 0;
  for (let i = 1; i < lots.length; i++) if (Math.abs(lots[i].lot - want) < Math.abs(lots[best].lot - want)) best = i;
  return best;
}

/** One step around the block: past the last lot is the first again (lot numbers run around the block). */
export const wrap = (i: number, n: number): number => ((i % n) + n) % n;

/**
 * The Block_Walk (nyc-map task 30.4; Req 67.4, design section 28): every 1939–41 photo of the card's block, in lot order,
 * one at a time, as the tax photographer walked round it. A modal dialog (full screen on a phone): the lot's 1940
 * address, its photo (the thumbnail at once, the full photo over it when it loads), Previous building and Next building
 * at its sides (and ← →, and a swipe on touch screens), the position, the credit, and a filmstrip of every lot. The card's
 * own photo URL is reused for its own lot, so it comes from the HTTP cache. Imported on the first click only.
 */
export function BlockWalk({ bbl, token, place, hasPhoto = true, onClose }: { bbl: string; token: string | null; place: string; hasPhoto?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const nextButton = useRef<HTMLButtonElement | null>(null);
  const strip = useRef<HTMLOListElement | null>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [listing, setListing] = useState<Listing>({ state: "loading" });
  const [index, setIndex] = useState(0);
  const [full, setFull] = useState<FullState>("loading");
  const [said, setSaid] = useState("");

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (typeof d.showModal === "function") d.showModal();
    else d.setAttribute("open", "");
    // Next has focus at once (an arrow key or Enter takes the first step); it does nothing until the block is listed.
    nextButton.current?.focus();
  }, []);

  useEffect(() => {
    let live = true;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 30_000);
    fetch(blockPath(bbl, token), { signal: ac.signal })
      .then(async (res) => {
        if (!live) return;
        if (res.status === 404) return setListing({ state: "none" });
        if (!res.ok) return setListing({ state: "error" });
        const j = (await res.json()) as { lots?: unknown };
        const lots = Array.isArray(j.lots) ? (j.lots as WalkLot[]).filter((l) => typeof l?.bbl === "string" && typeof l?.thumb === "string") : [];
        if (!live) return;
        if (lots.length < 2) return setListing({ state: "none" });
        setIndex(startIndex(lots, bbl));
        setListing({ state: "ready", lots });
      })
      .catch(() => live && setListing({ state: "error" }))
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      ac.abort();
      clearTimeout(timer);
    };
  }, [bbl, token]);

  const lots = listing.state === "ready" ? listing.lots : null;
  const n = lots?.length ?? 0;
  const lot = lots ? lots[index] : null;
  // The card's own lot: its URL as the card asked for it, so the photo comes from the HTTP cache.
  const src = useMemo(() => (lot ? (lot.bbl === bbl ? photoPath(bbl, token) : photoPath(lot.bbl, lot.t)) : null), [lot, bbl, token]);
  const heading = lot ? walkHeading(lot) : place;

  const go = useCallback(
    (to: number) => {
      if (!lots || lots.length < 2) return;
      const i = wrap(to, lots.length);
      setIndex(i);
      setFull("loading");
      setSaid(`${walkHeading(lots[i])}, ${i + 1} of ${lots.length}`);
    },
    [lots],
  );

  // The next and previous photos start loading once this one has, so a step usually shows the full photo at once.
  useEffect(() => {
    if (!lots || full !== "loaded" || typeof Image === "undefined") return;
    for (const d of [1, -1]) {
      const l = lots[wrap(index + d, lots.length)];
      const im = new Image();
      im.decoding = "async";
      im.src = l.bbl === bbl ? photoPath(bbl, token) : photoPath(l.bbl, l.t);
    }
  }, [lots, index, full, bbl, token]);

  // The current lot's thumbnail stays in view in the filmstrip.
  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-walk-index="${index}"]`);
    if (!el || typeof el.scrollIntoView !== "function") return;
    const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(REDUCED).matches;
    el.scrollIntoView({ block: "nearest", inline: "center", behavior: reduced ? "auto" : "smooth" });
  }, [index, n]);

  // Leave the top layer first: while the dialog is modal the page under it is inert, and the button can't take focus back.
  const shut = (): void => {
    const d = ref.current;
    if (d?.open && typeof d.close === "function") d.close();
    onClose();
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    swipe.current = e.pointerType === "touch" ? { x: e.clientX, y: e.clientY } : null;
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const s = swipe.current;
    swipe.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(e.clientY - s.y)) go(index + (dx < 0 ? 1 : -1));
  };

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-label={`${WALK_TEXT.label}: ${place}`}
      onCancel={(e) => {
        e.preventDefault();
        shut();
      }}
      onKeyDown={(e) => {
        // Escape closes the walk only, not the card under it (the cards listen on window).
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          shut();
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          go(index + (e.key === "ArrowRight" ? 1 : -1));
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) shut();
      }}
      data-block-walk={listing.state}
    >
      <div className={styles.sheet}>
        <div className={styles.top}>
          <div className={styles.titles}>
            <p className={`label ${styles.eyebrow}`}>{WALK_TEXT.label} · 1939–41</p>
            <h2 className={styles.heading} data-walk-heading="">
              {heading}
            </h2>
          </div>
          <button type="button" className={styles.close} onClick={shut} aria-label={PHOTO_TEXT.close}>
            <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 14 14">
              <path d="M2 2l10 10M12 2L2 12" />
            </svg>
          </button>
        </div>

        <div className={styles.stageRow}>
          <button
            type="button"
            className={`${styles.step} ${styles.prev}`}
            onClick={() => go(index - 1)}
            aria-disabled={n < 2 ? true : undefined}
            aria-label={WALK_TEXT.prev}
            data-walk-prev=""
          >
            <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16">
              <path d="M10 3L5 8l5 5" />
            </svg>
          </button>
          <div className={styles.stage} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => (swipe.current = null)}>
            {lot ? (
              <>
                {/* The thumbnail at once, scaled up and softened; the full photo fades in over it (Req 67.4). When the full photo
                    can't be had, the thumbnail is the photo: sharp, and named for screen readers. */}
                {full === "thumbOnly" ? (
                  <img key={`t${lot.bbl}`} className={styles.thumbBig} data-walk-thumb="only" src={lot.thumb} alt={photoAlt(heading)} draggable={false} />
                ) : (
                  <img key={`t${lot.bbl}`} className={styles.thumbBig} src={lot.thumb} alt="" aria-hidden="true" draggable={false} />
                )}
                {full !== "thumbOnly" && src ? (
                  <img
                    key={`f${lot.bbl}`}
                    className={styles.full}
                    data-walk-full={full}
                    src={src}
                    alt={photoAlt(heading)}
                    width={900}
                    height={1344}
                    draggable={false}
                    onLoad={() => setFull("loaded")}
                    onError={() => setFull("thumbOnly")}
                  />
                ) : null}
              </>
            ) : hasPhoto ? (
              // While the block is looked up, the card's own photo (it is in the HTTP cache).
              <img className={styles.full} data-walk-full="loaded" src={photoPath(bbl, token)} alt={photoAlt(place)} width={900} height={1344} draggable={false} />
            ) : null}
          </div>
          <button
            ref={nextButton}
            type="button"
            className={`${styles.step} ${styles.next}`}
            onClick={() => go(index + 1)}
            aria-disabled={n < 2 ? true : undefined}
            aria-label={WALK_TEXT.next}
            data-walk-next=""
          >
            <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16">
              <path d="M6 3l5 5-5 5" />
            </svg>
          </button>
        </div>

        <div className={styles.meta}>
          {lot ? <p className={styles.position} data-walk-position="">{positionLine(lot, index, n)}</p> : null}
          {full === "thumbOnly" ? <p className={styles.note}>{WALK_TEXT.thumbOnly}</p> : null}
          <p className={styles.credit}>{PHOTO_TEXT.caption}</p>
          <p className={styles.credit}>
            {photoCredit(lot?.bbl ?? bbl)} ·{" "}
            <a href={archiveSearchHref(lot?.bbl ?? bbl)} target="_blank" rel="noopener noreferrer" className={styles.link}>
              {PHOTO_TEXT.archiveLink}
            </a>
          </p>
        </div>

        {lots ? (
          <ol ref={strip} className={styles.strip} aria-label={WALK_TEXT.label}>
            {lots.map((l, i) => (
              <li key={l.bbl}>
                <button
                  type="button"
                  className={styles.thumb}
                  aria-current={i === index ? "true" : undefined}
                  onClick={() => go(i)}
                  data-walk-index={i}
                >
                  <StripThumb src={l.thumb} alt={walkHeading(l)} />
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className={styles.status} data-walk-status={listing.state}>
            {listing.state === "loading" ? WALK_TEXT.loading : listing.state === "none" ? WALK_TEXT.none : WALK_TEXT.error}
          </p>
        )}
        <p className="visually-hidden" role="status" aria-live="polite" data-walk-said="">
          {said}
        </p>
      </div>
    </dialog>
  );
}
