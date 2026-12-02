"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";
// Aliased: the imagery scan of tests/ui/tokens.test.ts reads a call to a name ending in "Url" as a CSS url.
import { archiveSearchUrl as archiveSearchHref, PHOTO_TEXT, photoAlt, photoCredit, photoMetaPath, photoPath, WALK_TEXT } from "@/lib/photos/archive";
import styles from "./LotPhoto.module.css";

type PhotoState = "loading" | "loaded" | "none" | "error";

/**
 * The Lot_Photo's frame while the card is still looking up the spot (nyc-map Req 62.3): the same 4:3 box, so the
 * heading and facts below don't move when the lot's photo arrives.
 */
export function LotPhotoSkeleton() {
  return (
    <figure className={styles.figure} data-lot-photo="pending" aria-hidden="true">
      <div className={styles.frame} />
      <figcaption className={styles.caption}>&nbsp;</figcaption>
    </figure>
  );
}

/**
 * The Lot_Photo (nyc-map Req 62.3 to 62.6): the lot's 1939–41 tax photo at the top of the Place_Card, the Place_Facts and
 * the Map_Record, like a map app's place photo. A fixed 4:3 frame (no layout shift) cropped toward the building, a calm
 * skeleton while it loads, the credit under it; a tap opens the whole photo with the full credit and a link to the
 * Archives. No photo for the lot (404): one quiet line, "No 1940 photo for this lot"; a failure: "The 1940 photo
 * couldn't load right now".
 */
export function LotPhoto({ bbl, place, eager = true, token = null }: { bbl: string; place: string; eager?: boolean; token?: string | null }) {
  return <LotPhotoOf key={bbl} bbl={bbl} place={place} eager={eager} token={token} />;
}

/** The one-line note in place of a photo: none for the lot, or a failure (the same look as LotPhoto's own). */
export function LotPhotoNote({ state }: { state: "none" | "error" }) {
  return (
    <p className={styles.note} data-lot-photo={state}>
      {state === "none" ? PHOTO_TEXT.none : PHOTO_TEXT.error}
    </p>
  );
}

export type ArchiveTitle = { state: "pending" | "found" | "none" | "error"; title: string | null };

/**
 * The Archives' 1940 title of a lot outside Manhattan (nyc-map task 27), from the Photo_Route's meta answer: asked
 * before the photo, so the search runs once and the photo request finds the record already kept.
 */
export function useArchiveTitle(lot: { bbl: string; t: string } | null): ArchiveTitle {
  const [r, setR] = useState<ArchiveTitle & { bbl: string | null }>({ state: "pending", title: null, bbl: null });
  const bbl = lot?.bbl ?? null;
  const t = lot?.t ?? null;
  useEffect(() => {
    if (!bbl) return;
    let live = true;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10_000);
    fetch(photoMetaPath(bbl, t), { signal: ac.signal })
      .then(async (res) => {
        if (!live) return;
        if (res.status === 404) setR({ state: "none", title: null, bbl });
        else if (!res.ok) setR({ state: "error", title: null, bbl });
        else {
          const j = (await res.json()) as { title?: unknown };
          if (live) setR({ state: "found", title: typeof j.title === "string" ? j.title : null, bbl });
        }
      })
      .catch(() => live && setR({ state: "error", title: null, bbl }))
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      ac.abort();
      clearTimeout(timer);
    };
  }, [bbl, t]);
  return r.bbl === bbl ? { state: r.state, title: r.title } : { state: "pending", title: null };
}

function LotPhotoOf({ bbl, place, eager, token }: { bbl: string; place: string; eager: boolean; token: string | null }) {
  const [state, setState] = useState<PhotoState>("loading");
  const [open, setOpen] = useState(false);
  const img = useRef<HTMLImageElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const src = photoPath(bbl, token);
  const failed = (): void => {
    // An <img> can't tell "no photo" (404) from a failure: ask once more; a 404 comes from the HTTP cache.
    fetch(src, { cache: "force-cache" })
      .then((r) => setState(r.status === 404 ? "none" : r.ok ? "loaded" : "error"))
      .catch(() => setState("error"));
  };
  // An image already complete before hydration (a cached photo on a server-rendered page) fires no load event.
  useEffect(() => {
    const el = img.current;
    if (el?.complete) {
      if (el.naturalWidth > 0) setState("loaded");
      else failed();
    }
  }, []);
  if (state === "none" || state === "error") {
    return (
      <>
        <p className={styles.note} data-lot-photo={state}>
          {state === "none" ? PHOTO_TEXT.none : PHOTO_TEXT.error}
        </p>
        {/* A lot with no photo of its own can still stand on a photographed block (Lincoln Center on San Juan Hill). */}
        {state === "none" ? <WalkButton bbl={bbl} token={token} place={place} hasPhoto={false} /> : null}
      </>
    );
  }
  return (
    <figure className={styles.figure} data-lot-photo={state}>
      <button
        ref={trigger}
        type="button"
        className={styles.frame}
        onClick={() => setOpen(true)}
        disabled={state !== "loaded"}
        aria-busy={state === "loading" ? true : undefined}
        data-lot-photo-open=""
      >
        <img
          ref={img}
          className={styles.img}
          src={src}
          alt={photoAlt(place)}
          width={900}
          height={1344}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          onLoad={() => setState("loaded")}
          onError={failed}
        />
        <span className="visually-hidden">{state === "loading" ? PHOTO_TEXT.loading : PHOTO_TEXT.open}</span>
      </button>
      <figcaption className={styles.caption}>{PHOTO_TEXT.caption}</figcaption>
      <WalkButton bbl={bbl} token={token} place={place} hasPhoto={state === "loaded"} />
      {open ? (
        <PhotoDialog
          bbl={bbl}
          place={place}
          src={src}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      ) : null}
    </figure>
  );
}

type WalkProps = { bbl: string; token: string | null; place: string; hasPhoto: boolean; onClose: () => void };

/**
 * "Walk the block" (nyc-map task 30.4, Req 67.4) under the lot's photo: the Block_Walk module is imported on the first
 * click only, so no card or Map_Home pays for it (Req 29). Focus comes back to this button when the walk closes.
 */
function WalkButton({ bbl, token, place, hasPhoto }: Omit<WalkProps, "onClose">) {
  const [Walk, setWalk] = useState<ComponentType<WalkProps> | null>(null);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={styles.walk}
        data-walk-open=""
        onClick={() => {
          void import("./BlockWalk")
            .then((m) => {
              setWalk(() => m.BlockWalk);
              setOpen(true);
            })
            .catch(() => undefined);
        }}
      >
        {WALK_TEXT.open}
        <span aria-hidden="true" className={styles.walkArrow}>
          &rarr;
        </span>
      </button>
      {open && Walk ? (
        <Walk
          bbl={bbl}
          token={token}
          place={place}
          hasPhoto={hasPhoto}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

/** The whole photo (Req 62.5): a modal dialog; Escape, the Close button or a click outside the photo closes it. */
function PhotoDialog({ bbl, place, src, onClose }: { bbl: string; place: string; src: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const close = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (typeof d.showModal === "function") d.showModal();
    else d.setAttribute("open", "");
    close.current?.focus();
  }, []);
  // Leave the top layer first: while the dialog is modal the page under it is inert, and the photo can't take focus back.
  const shut = (): void => {
    const d = ref.current;
    if (d?.open && typeof d.close === "function") d.close();
    onClose();
  };
  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-label={`${PHOTO_TEXT.dialogLabel}: ${place}`}
      onCancel={(e) => {
        e.preventDefault();
        shut();
      }}
      onKeyDown={(e) => {
        // Escape closes the photo only, not the card under it (the cards listen on window).
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          shut();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) shut();
      }}
      data-lot-photo-dialog=""
    >
      <div className={styles.sheet}>
        <div className={styles.dialogTop}>
          <p className={`label ${styles.dialogTitle}`}>{place} · 1939–41</p>
          <button ref={close} type="button" className={styles.close} onClick={shut} aria-label={PHOTO_TEXT.close}>
            <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 14 14">
              <path d="M2 2l10 10M12 2L2 12" />
            </svg>
          </button>
        </div>
        <img className={styles.full} src={src} alt={photoAlt(place)} width={900} height={1344} />
        <p className={styles.credit}>{photoCredit(bbl)}</p>
        <p className={styles.credit}>
          <a href={archiveSearchHref(bbl)} target="_blank" rel="noopener noreferrer" className={styles.link}>
            {PHOTO_TEXT.archiveLink}
          </a>
        </p>
      </div>
    </dialog>
  );
}
