"use client";

import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { calibratedCaption, type AssetVersions } from "@/lib/ui/evidence";
import { EVIDENCE_TEXT, VIEWER_TEXT } from "@/lib/ui/messages";
import {
  DEFAULT_PAGE_ASPECT,
  FLIP_MS,
  ZOOM_STEP,
  fitPage,
  flipFrom,
  hasLineBox,
  initialView,
  keyAction,
  pageImageSrc,
  panBy,
  resetView,
  viewTransform,
  viewerTitle,
  wantsFull,
  zoomTo,
  type Box,
  type View,
  type ViewerOpen,
} from "@/lib/ui/pageViewer";
import styles from "./PageViewer.module.css";

/** The longest the open waits for the preview before it starts without it. */
const SETTLE_MS = 700;
/** The page of a line with no outline lands on this much of its width at the crop (the Name_Side_Limit, 52.5%). */
const NAME_SIDE = 0.525;

type Status = "loading" | "ok" | "unavailable" | "withheld";

export interface ViewerHandle {
  open(req: ViewerOpen): Promise<void>;
  close(): Promise<void>;
}

const reducedMotion = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * The full-page viewer (experience Req 11; signature moment 4, "Ink to type").
 *
 * - A native modal `<dialog>`: `showModal()` traps focus, Escape closes it, and focus returns to the opener.
 * - Opening is a zoom from the line into the page (FLIP, `FLIP_MS`): the page layer starts with the line band exactly
 *   over the crop that was clicked (the Line_Crop, the thumbnail or the "See it on the page" button) and animates to its
 *   place, while the backdrop darkens and the bar and footer fade in. Closing runs it backwards. Under
 *   `prefers-reduced-motion` it opens and closes instantly.
 * - The `preview` image shows first; the `full` image is laid over it once the zoom shows more pixels than the
 *   preview has. A `detected` line opens zoomed and centred on its outline, a `calibrated` page on the whole page
 *   with the Calibrated_Caption and no outline.
 * - 410 shows the Withheld_Note with no retry, any other failure the "couldn't be loaded" text with a retry.
 */
export function PageViewer({ versions, ref }: { versions: AssetVersions; ref?: Ref<ViewerHandle> }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const footRef = useRef<HTMLElement>(null);
  const anims = useRef<Animation[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLImageElement>(null);

  const [req, setReq] = useState<ViewerOpen | null>(null);
  const [size, setSize] = useState({ W: 0, H: 0 });
  const [aspect, setAspect] = useState(DEFAULT_PAGE_ASPECT);
  const [naturalWidth, setNaturalWidth] = useState(0);
  const [view, setView] = useState<View>(resetView);
  const [smooth, setSmooth] = useState(false);
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0);
  const [wantFull, setWantFull] = useState(false);
  const [fullReady, setFullReady] = useState(false);

  const reqRef = useRef<ViewerOpen | null>(null);
  const touched = useRef(false);
  const busy = useRef(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});

  const fit = fitPage(size.W, size.H, aspect);
  const t = viewTransform(view, fit);
  const evidence = req?.evidence ?? null;
  const detected = !!evidence && evidence.geometry_source === "detected";
  const showOutline = detected && hasLineBox(evidence.line_box_pct) && status !== "withheld" && status !== "unavailable";

  // ----- measuring and the opening view -----

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !req) return;
    const measure = () => setSize((s) => (s.W === el.clientWidth && s.H === el.clientHeight ? s : { W: el.clientWidth, H: el.clientHeight }));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [req]);

  // Until the visitor moves the page, the view follows the opening rule (the image reports its true aspect late).
  useLayoutEffect(() => {
    if (!req || touched.current || !(fit.fw > 0)) return;
    setView(initialView(req.evidence, fit));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `fit` is derived from these numbers
  }, [req, fit.W, fit.H, fit.fw, fit.fh]);

  useEffect(() => {
    if (!req || wantFull) return;
    if (wantsFull(view, fit, naturalWidth, window.devicePixelRatio || 1)) setWantFull(true);
  }, [req, view, fit, naturalWidth, wantFull]);

  // The wheel needs `preventDefault`, which React's passive wheel listener does not allow.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  wheelRef.current = (e) => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const factor = Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002));
    move((v) => zoomTo(v, v.z * factor, fit, focusOf(e.clientX, e.clientY)), false);
  };

  function focusOf(clientX: number, clientY: number): { x: number; y: number } {
    const r = stageRef.current?.getBoundingClientRect();
    return r ? { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 } : { x: 0, y: 0 };
  }

  /** Every move by the visitor: the opening rule stops following the window, and `smoothly` eases keys and buttons. */
  function move(fn: (v: View) => View, smoothly: boolean): void {
    touched.current = true;
    setSmooth(smoothly);
    setView(fn);
  }

  // ----- open and close -----

  function showDialog(): void {
    const dlg = dialogRef.current;
    if (!dlg || dlg.open) return;
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }

  function hideDialog(): void {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (typeof dlg.close === "function") dlg.close();
    else dlg.removeAttribute("open");
  }

  function commitOpen(next: ViewerOpen): void {
    touched.current = false;
    reqRef.current = next;
    showDialog(); // before the render, so that the stage has a size when the layout effects measure it
    flushSync(() => {
      setReq(next);
      setSize({ W: 0, H: 0 });
      setAspect(DEFAULT_PAGE_ASPECT);
      setNaturalWidth(0);
      setView(resetView());
      setSmooth(false);
      setStatus("loading");
      setAttempt(0);
      setWantFull(false);
      setFullReady(false);
    });
  }

  /** Waits for the preview (it is usually preloaded), but never longer than SETTLE_MS, so the zoom starts with ink on it. */
  async function settle(): Promise<void> {
    const img = previewRef.current;
    if (!img || (img.complete && img.naturalWidth > 0)) return;
    await Promise.race([
      new Promise<void>((resolve) => {
        img.addEventListener("load", () => resolve(), { once: true });
        img.addEventListener("error", () => resolve(), { once: true });
      }),
      sleep(SETTLE_MS),
    ]);
    await sleep(0); // lets React apply the aspect the image reported
  }

  /** The line band in its place on screen: the Line_Outline, or the top-left of the page when the line has none. */
  function bandBox(crop: Box): Box | null {
    const outline = stageRef.current?.querySelector("[data-line-outline]")?.getBoundingClientRect();
    if (outline && outline.width > 0) return outline;
    const page = stageRef.current?.querySelector("img")?.getBoundingClientRect();
    if (!page || page.width === 0) return null;
    const width = page.width * NAME_SIDE;
    return { x: page.x, y: page.y, width, height: crop.width > 0 ? (width * crop.height) / crop.width : width };
  }

  /**
   * The zoom, in (`dir` "in") or out: the page layer (the stage) between the crop's box and its place, the backdrop's
   * opacity, and the bar and the footer. Resolves when it has finished; the animations stay (an "out" holds its last
   * frame) until `clearAnims`.
   */
  async function zoom(dir: "in" | "out", crop: Box): Promise<boolean> {
    const stage = stageRef.current;
    const dlg = dialogRef.current;
    const band = bandBox(crop);
    if (!stage || !dlg || !band || crop.width <= 0 || crop.height <= 0 || typeof stage.animate !== "function") return false;
    const layer = stage.getBoundingClientRect();
    const from = flipFrom(crop, band, layer).css;
    const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease").trim() || "cubic-bezier(.2,.7,.1,1)";
    const opts: KeyframeAnimationOptions = { duration: FLIP_MS, easing: ease, fill: dir === "in" ? "backwards" : "forwards" };
    const fade = dir === "in" ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
    const run: Animation[] = [stage.animate(dir === "in" ? [{ transform: from }, { transform: "none" }] : [{ transform: "none" }, { transform: from }], opts)];
    for (const el of [barRef.current, footRef.current]) if (el) run.push(el.animate(fade, opts));
    try {
      run.push(dlg.animate(fade, { ...opts, pseudoElement: "::backdrop" }));
    } catch {
      // a browser without animated ::backdrop shows it at once
    }
    anims.current = run;
    dlg.removeAttribute("data-pending");
    await Promise.all(run.map((a) => a.finished.catch(() => undefined)));
    return true;
  }

  function clearAnims(): void {
    for (const a of anims.current) a.cancel();
    anims.current = [];
  }

  async function open(next: ViewerOpen): Promise<void> {
    if (busy.current || reqRef.current) return;
    busy.current = true;
    try {
      const crop = next.source.getBoundingClientRect();
      if (reducedMotion() || crop.width <= 0 || crop.height <= 0) {
        commitOpen(next);
        stageRef.current?.focus({ preventScroll: true });
        return;
      }
      // Hidden (but laid out) until the preview is in, so that the zoom starts with ink on it.
      dialogRef.current?.setAttribute("data-pending", "");
      commitOpen(next);
      await settle();
      const played = await zoom("in", crop);
      if (!played) dialogRef.current?.removeAttribute("data-pending");
      clearAnims();
      stageRef.current?.focus({ preventScroll: true });
    } finally {
      busy.current = false;
    }
  }

  async function close(): Promise<void> {
    const cur = reqRef.current;
    if (!cur || busy.current) return;
    busy.current = true;
    const finish = () => {
      clearAnims();
      hideDialog();
      reqRef.current = null;
      flushSync(() => {
        setReq(null);
      });
      if (cur.opener.isConnected) cur.opener.focus({ preventScroll: true });
    };
    try {
      const crop = cur.source.isConnected ? cur.source.getBoundingClientRect() : null;
      if (reducedMotion() || crop === null) {
        finish();
      } else {
        await zoom("out", crop);
        finish();
      }
    } finally {
      busy.current = false;
    }
  }

  useImperativeHandle(ref, () => ({ open, close }));

  // ----- images -----

  async function previewFailed(src: string): Promise<void> {
    let next: Status = "unavailable";
    try {
      const res = await fetch(src, { method: "HEAD" });
      if (res.status === 410) next = "withheld";
    } catch {
      // a network failure reads as "couldn't be loaded right now"
    }
    if (reqRef.current) setStatus(next);
  }

  // ----- input -----

  function onKeyDown(e: ReactKeyboardEvent<HTMLDialogElement>): void {
    const a = keyAction(e);
    if (!a) return;
    e.preventDefault();
    if (a.kind === "reset") move(resetView, true);
    else if (a.kind === "zoom") move((v) => zoomTo(v, v.z * a.factor, fit), true);
    else move((v) => panBy(v, a.dx * fit.W, a.dy * fit.H, fit), true);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = Math.hypot(a.x - b.x, a.y - b.y);
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>): void {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      move((v) => panBy(v, dx, dy, fit), false);
    } else if (pointers.current.size === 2 && pinch.current > 0) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const factor = dist / pinch.current;
      pinch.current = dist;
      const focus = focusOf((a.x + b.x) / 2, (a.y + b.y) / 2);
      move((v) => zoomTo(v, v.z * factor, fit, focus), false);
    }
  }

  function onPointerEnd(e: ReactPointerEvent<HTMLDivElement>): void {
    pointers.current.delete(e.pointerId);
    pinch.current = 0;
  }

  // ----- render -----

  const previewSrc = req ? pageImageSrc(req.evidence.ed, req.evidence.file, "preview", versions) : "";
  const fullSrc = req ? pageImageSrc(req.evidence.ed, req.evidence.file, "full", versions) : "";
  const failed = status === "withheld" || status === "unavailable";
  const pageAlt = req ? `Census page, district ${req.evidence.ed}, sheet ${req.sheet}` : "";
  const contentStyle: CSSProperties = {
    width: fit.fw,
    height: fit.fh,
    left: (fit.W - fit.fw) / 2,
    top: (fit.H - fit.fh) / 2,
    transform: `translate3d(${t.tx}px, ${t.ty}px, 0) scale(${t.z})`,
    ["--inv" as string]: 1 / t.z,
  };

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      // The stable code marker of the Page_Viewer (nyc-map Req 5.2, Budget_Check).
      data-screen="page-viewer"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        void close();
      }}
    >
      <div className={styles.frame}>
        <header ref={barRef} className={styles.bar}>
          <h2 id={titleId} className={`ref ${styles.title}`}>
            {req ? viewerTitle(req.evidence.ed, req.sheet, req.evidence.line) : ""}
          </h2>
          <div className={styles.tools}>
            <button type="button" className={styles.tool} aria-label={VIEWER_TEXT.zoomOut} onClick={() => move((v) => zoomTo(v, v.z / ZOOM_STEP, fit), true)}>
              {"\u2212"}
            </button>
            <span className={`ref ${styles.readout}`} aria-hidden="true">
              {view.z.toFixed(1)}&times;
            </span>
            <button type="button" className={styles.tool} aria-label={VIEWER_TEXT.zoomIn} onClick={() => move((v) => zoomTo(v, v.z * ZOOM_STEP, fit), true)}>
              +
            </button>
            <button type="button" className={`${styles.tool} ${styles.wide}`} onClick={() => move(resetView, true)}>
              {VIEWER_TEXT.wholePage}
            </button>
            <button type="button" className={`${styles.tool} ${styles.wide}`} onClick={() => void close()}>
              {VIEWER_TEXT.close}
            </button>
          </div>
        </header>

        <div
          ref={stageRef}
          className={styles.stage}
          tabIndex={0}
          role="group"
          aria-label={VIEWER_TEXT.stageLabel}
          data-status={status}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          {req && !failed && (
            <div className={`${styles.content} ${smooth ? styles.smooth : ""}`} style={contentStyle}>
              {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG; next/image would re-encode it */}
              <img
                key={`${req.evidence.file}:${attempt}`}
                ref={previewRef}
                className={styles.page}
                src={previewSrc}
                alt={pageAlt}
                draggable={false}
                decoding="async"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setAspect(img.naturalWidth / img.naturalHeight);
                    setNaturalWidth(img.naturalWidth);
                  }
                  setStatus("ok");
                }}
                onError={() => void previewFailed(previewSrc)}
              />
              {wantFull && status === "ok" && (
                // eslint-disable-next-line @next/next/no-img-element -- as above; it lies over the preview until it has loaded
                <img
                  className={`${styles.page} ${styles.full} ${fullReady ? styles.fullReady : ""}`}
                  src={fullSrc}
                  alt=""
                  draggable={false}
                  decoding="async"
                  onLoad={() => setFullReady(true)}
                />
              )}
              {showOutline && evidence && (
                <div
                  className={styles.lineOutline}
                  data-line-outline=""
                  style={{
                    left: `${evidence.line_box_pct.x}%`,
                    top: `${evidence.line_box_pct.y}%`,
                    width: `${evidence.line_box_pct.w}%`,
                    height: `${evidence.line_box_pct.h}%`,
                  }}
                />
              )}
            </div>
          )}
          {req && status === "loading" && <p className={`ref ${styles.note}`}>{VIEWER_TEXT.loading}</p>}
          {req && status === "withheld" && (
            <div className={styles.note} data-viewer-state="withheld">
              <p>{EVIDENCE_TEXT.withheldNote}</p>
            </div>
          )}
          {req && status === "unavailable" && (
            <div className={styles.note} role="group" data-viewer-state="unavailable">
              <p>{EVIDENCE_TEXT.imageUnavailable}</p>
              <button
                type="button"
                className={styles.tool}
                onClick={() => {
                  setStatus("loading");
                  setAttempt((n) => n + 1);
                }}
              >
                {EVIDENCE_TEXT.retry}
              </button>
            </div>
          )}
        </div>

        <footer ref={footRef} className={styles.foot}>
          {req && !detected && status !== "withheld" && (
            <p className={`ref ${styles.caption}`} data-calibrated-caption="">
              {calibratedCaption(req.sheet, req.evidence.line)}
            </p>
          )}
          <p className={styles.credit}>
            {VIEWER_TEXT.credit}
            {req && (
              <>
                {" \u00b7 "}
                <a href={req.evidence.image_url} target="_blank" rel="noopener noreferrer">
                  {VIEWER_TEXT.originalLink}
                </a>
              </>
            )}
          </p>
        </footer>
      </div>
    </dialog>
  );
}
