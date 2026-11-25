// Page_Viewer maths and texts (experience spec, Requirements 11.1 to 11.10). Browser-safe and pure: no DOM access.
//
// The view is `{ z, cx, cy }`: the zoom (1 = the whole page fits) and the point of the page, as fractions 0..1, that
// sits at the centre of the stage. Every operation keeps the page covering the stage, so it can never be dragged away.

import type { Evidence } from "../reader/types";
import type { AssetVersions } from "./evidence";

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
/** One press of `+`, `-` or an on-screen button. */
export const ZOOM_STEP = 1.5;
/** An arrow key pans by this share of the stage. */
export const PAN_STEP = 0.15;
/** The opening zoom on a `detected` line stays between these. */
const OPEN_ZOOM = { min: 2, max: 4 } as const;
/** The share of the stage width that the opening zoom gives the Line_Outline. */
const OPEN_FILL = 0.94;
/** The page aspect (width / height) until the image reports its own: a page's name side is 144 x 360 at 52.5% width. */
export const DEFAULT_PAGE_ASPECT = 144 / 360 / 0.525;

export interface View {
  z: number;
  cx: number;
  cy: number;
}
/** The stage (W x H px) and the page as it fits inside it at 1x (fw x fh px). */
export interface Fit {
  W: number;
  H: number;
  fw: number;
  fh: number;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const clampZoom = (z: number): number => (Number.isFinite(z) ? clamp(z, MIN_ZOOM, MAX_ZOOM) : MIN_ZOOM);

/** The whole page, contained in the stage. */
export function fitPage(W: number, H: number, aspect: number = DEFAULT_PAGE_ASPECT): Fit {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_PAGE_ASPECT;
  if (!(W > 0) || !(H > 0)) return { W: 0, H: 0, fw: 0, fh: 0 };
  return W / H > a ? { W, H, fw: H * a, fh: H } : { W, H, fw: W, fh: W / a };
}

/** The centre along one axis: a page smaller than the stage stays centred, a larger one never shows the ground. */
function clampCentre(c: number, extent: number, viewport: number): number {
  if (!(extent > 0)) return 0.5;
  const half = viewport / (2 * extent);
  return half >= 0.5 ? 0.5 : clamp(c, half, 1 - half);
}

export function clampView(v: View, fit: Fit): View {
  const z = clampZoom(v.z);
  return { z, cx: clampCentre(v.cx, fit.fw * z, fit.W), cy: clampCentre(v.cy, fit.fh * z, fit.H) };
}

/** Req 11.5: the whole page. */
export const resetView = (): View => ({ z: 1, cx: 0.5, cy: 0.5 });

/** True when the Line_Band has an area (a missing band is `{0,0,0,0}`). */
export const hasLineBox = (b: Evidence["line_box_pct"] | null | undefined): b is Evidence["line_box_pct"] =>
  !!b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0;

/** Req 11.2 and 11.3: a `detected` line opens zoomed and centred on its outline, anything else on the whole page. */
export function initialView(ev: Pick<Evidence, "geometry_source" | "line_box_pct">, fit: Fit): View {
  if (ev.geometry_source !== "detected" || !hasLineBox(ev.line_box_pct) || !(fit.fw > 0)) return resetView();
  const b = ev.line_box_pct;
  const z = clamp((OPEN_FILL * fit.W) / (fit.fw * (b.w / 100)), OPEN_ZOOM.min, OPEN_ZOOM.max);
  return clampView({ z, cx: (b.x + b.w / 2) / 100, cy: (b.y + b.h / 2) / 100 }, fit);
}

/** Zoom to `z`, keeping the page point under `focus` (stage px from the stage centre) where it is. */
export function zoomTo(v: View, z: number, fit: Fit, focus: { x: number; y: number } = { x: 0, y: 0 }): View {
  const next = clampZoom(z);
  if (!(fit.fw > 0)) return { ...v, z: next };
  const px = v.cx + focus.x / (fit.fw * v.z);
  const py = v.cy + focus.y / (fit.fh * v.z);
  return clampView({ z: next, cx: px - focus.x / (fit.fw * next), cy: py - focus.y / (fit.fh * next) }, fit);
}

/** Move the page by `dx`, `dy` stage px (the page follows the pointer, so the centre moves the other way). */
export function panBy(v: View, dx: number, dy: number, fit: Fit): View {
  if (!(fit.fw > 0)) return v;
  return clampView({ z: v.z, cx: v.cx - dx / (fit.fw * v.z), cy: v.cy - dy / (fit.fh * v.z) }, fit);
}

/** The translate (px, from the page's 1x box) and scale that put the view's centre at the stage centre. */
export function viewTransform(v: View, fit: Fit): { tx: number; ty: number; z: number } {
  return { tx: fit.fw / 2 - v.cx * fit.fw * v.z, ty: fit.fh / 2 - v.cy * fit.fh * v.z, z: v.z };
}

/** Req 11.1: the `full` image is wanted once the page is shown larger than the `preview` has pixels. */
export function wantsFull(v: View, fit: Fit, previewNaturalWidth: number, dpr: number): boolean {
  if (!(previewNaturalWidth > 0)) return false;
  return fit.fw * v.z * (dpr > 0 ? dpr : 1) > previewNaturalWidth;
}

export type ViewerKeyAction =
  | { kind: "zoom"; factor: number }
  | { kind: "reset" }
  | { kind: "pan"; dx: number; dy: number };

/** Req 11.4 and 11.5: `+` `-` `0` and the arrows. Unknown keys, and any key with Ctrl, Meta or Alt, return null. */
export function keyAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): ViewerKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case "+":
    case "=":
      return { kind: "zoom", factor: ZOOM_STEP };
    case "-":
    case "_":
      return { kind: "zoom", factor: 1 / ZOOM_STEP };
    case "0":
      return { kind: "reset" };
    case "ArrowLeft":
      return { kind: "pan", dx: PAN_STEP, dy: 0 };
    case "ArrowRight":
      return { kind: "pan", dx: -PAN_STEP, dy: 0 };
    case "ArrowUp":
      return { kind: "pan", dx: 0, dy: PAN_STEP };
    case "ArrowDown":
      return { kind: "pan", dx: 0, dy: -PAN_STEP };
    default:
      return null;
  }
}

/** The Page_Image route URL of a size, carrying the asset versions like the thumbnail does. */
export function pageImageSrc(ed: string, file: string, size: "preview" | "full", versions?: AssetVersions): string {
  const v = versions ? `&g=${encodeURIComponent(versions.g)}&s=${encodeURIComponent(versions.s)}` : "";
  return `/api/reader/page/${encodeURIComponent(ed)}/${encodeURIComponent(file)}?size=${size}${v}`;
}

/** Req 11.6: the accessible name of the dialog. */
export const viewerTitle = (ed: string, sheet: string, line: number): string => `District ${ed} \u00b7 sheet ${sheet} \u00b7 line ${line}`;

/** What an opener hands to the Page_Viewer. */
export interface ViewerOpen {
  evidence: Evidence;
  /** Sheet number as written, or `image I`. */
  sheet: string;
  /** The button that was activated: focus returns to it. */
  opener: HTMLElement;
  /** The element that travels into the page: the image inside the opener, or the opener itself when it has none. */
  source: HTMLElement;
}

export function openRequest(opener: HTMLElement, evidence: Evidence, sheet: string): ViewerOpen {
  return { evidence, sheet, opener, source: opener.querySelector("img") ?? opener };
}

/** Req 11.7: how long the page layer travels between the opener's crop and its place in the viewer. */
export const FLIP_MS = 450;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The FLIP start of the page layer. `layer` is the layer's box in its final place, `band` the box of the line (the
 * Line_Outline, or the top-left of the page when the line has no outline) in that final place, and `crop` the box of
 * the opener's crop on screen. The result is the transform of the layer (with `transform-origin: 0 0`) that puts the
 * centre of `band` on the centre of `crop`, scaled so that the band is as wide as the crop; the layer animates from it
 * to `none`.
 */
export function flipFrom(crop: Box, band: Box, layer: Box): { tx: number; ty: number; scale: number; css: string } {
  const scale = Math.min(Math.max(band.width > 0 ? crop.width / band.width : 1, 0.02), 8);
  const bx = band.x + band.width / 2;
  const by = band.y + band.height / 2;
  const tx = crop.x + crop.width / 2 - layer.x - scale * (bx - layer.x);
  const ty = crop.y + crop.height / 2 - layer.y - scale * (by - layer.y);
  return { tx, ty, scale, css: `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${scale.toFixed(5)})` };
}
