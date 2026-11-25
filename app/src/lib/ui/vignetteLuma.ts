/**
 * Pure model of the Lamp_Vignette gradient in app/src/app/styles/base.css (Req 30). The CSS stays the literal source;
 * this module mirrors it so a test can state "the glow is plain ink before the box edge" without a browser.
 *
 *   radial-gradient(ellipse 62% 78% at <lamp-x> -6%, var(--lamp-soft), transparent 55%)
 *
 * The ellipse has radii 62% of the box width and 78% of the box height around (lampX, -6% of the height). The colour runs
 * from `--lamp-soft` (alpha .14) at the centre to transparent at 55% of the ellipse, and is transparent beyond.
 */
export const VIGNETTE = {
  radiusX: 0.62,
  radiusY: 0.78,
  centreY: -0.06,
  lampX: 0.5,
  lampXWide: 0.38,
  stop: 0.55,
  alpha: 0.14,
} as const;

/** Alpha of the glow (0 to `VIGNETTE.alpha`) at (x, y) inside a box of width `boxWidth` and height `boxHeight`. */
export function vignetteAlpha(
  x: number,
  y: number,
  boxWidth: number,
  boxHeight: number,
  lampX: number = VIGNETTE.lampX,
): number {
  const dx = (x - lampX * boxWidth) / (VIGNETTE.radiusX * boxWidth);
  const dy = (y - VIGNETTE.centreY * boxHeight) / (VIGNETTE.radiusY * boxHeight);
  const t = Math.hypot(dx, dy);
  if (t >= VIGNETTE.stop) return 0;
  return VIGNETTE.alpha * (1 - t / VIGNETTE.stop);
}

/** The lowest y (in px) from which the glow is plain ink in the column at `x`, or `boxHeight` when it never reaches it. */
export function fadeEndY(x: number, boxWidth: number, boxHeight: number, lampX: number = VIGNETTE.lampX): number {
  for (let y = 0; y <= boxHeight; y += 1) {
    if (vignetteAlpha(x, y, boxWidth, boxHeight, lampX) === 0) return y;
  }
  return boxHeight;
}
