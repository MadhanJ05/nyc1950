// The Divider of then and now (nyc-map task 13.1; Req 21.4, 21.8). Pure.
//
// `p` is the Divider's place as a percentage of the visible map area's width (0: all today, 100: all then). The `then`
// map shows left of it and the `today` map right of it, clipped by `clipInset`.

export const clampPct = (p: number): number => (Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 50);

/** Width in px of the `then` side of a visible area `width` px wide (Property 16: proportional and monotonic). */
export const thenWidth = (p: number, width: number): number => (clampPct(p) / 100) * Math.max(0, width);

/** The Divider's x in px from the viewport's left edge, for a visible area starting `left` px in and `width` px wide. */
export const dividerX = (p: number, left: number, width: number): number => left + thenWidth(p, width);

/** The `today` map's clip: everything left of the Divider is cut away. */
export const clipInset = (p: number, left: number, width: number): string => `inset(0 0 0 ${Math.round(dividerX(p, left, width) * 100) / 100}px)`;

/** Keyboard steps (Req 21.4): arrows 2, Page keys 10, Home 0, End 100; null for any other key. */
export function stepDivider(p: number, key: string): number | null {
  const steps: Record<string, number> = { ArrowLeft: -2, ArrowDown: -2, ArrowRight: 2, ArrowUp: 2, PageDown: -10, PageUp: 10 };
  if (key === "Home") return 0;
  if (key === "End") return 100;
  if (Object.hasOwn(steps, key)) return clampPct(p + steps[key]);
  return null;
}

/** The Divider's place for a pointer at `clientX` (drag), clamped to the visible area. */
export const pctAt = (clientX: number, left: number, width: number): number =>
  width > 0 ? clampPct(((clientX - left) / width) * 100) : 50;
