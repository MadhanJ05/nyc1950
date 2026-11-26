// The centre of the visible map area (nyc-map Req 45.2, 51.1). Pure.

import { DESKTOP_MIN_WIDTH, PANEL_WIDTH, SEARCH_BAND_PX, sheetHeight } from "./camera";
import { sheetAt } from "./sheet";

/**
 * The centre of the visible map area in viewport px (Req 45.2): right of the 424 px Panel from 900 px, else between the
 * search band and the top of the Bottom_Sheet in its current state. Pure.
 */
export function visibleCentre(v: { width: number; height: number }, scrollY: number): { x: number; y: number } {
  if (v.width >= DESKTOP_MIN_WIDTH) return { x: PANEL_WIDTH + (v.width - PANEL_WIDTH) / 2, y: v.height / 2 };
  const bottom = v.height - sheetHeight(v, sheetAt(scrollY, v.height));
  return { x: v.width / 2, y: (SEARCH_BAND_PX + Math.max(SEARCH_BAND_PX, bottom)) / 2 };
}

