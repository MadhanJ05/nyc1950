// The Bottom_Sheet below 900 px (nyc-map task 14.1; Req 26.3 to 26.5). Pure.
//
// As built: the Panel is in the page's flow, starting SHEET_PEEK_PX above the bottom of the small viewport, over the
// fixed map; a Sheet_State is a scroll position of the page. `peek` shows the 132 px top of the Panel, `half` puts its
// top at the middle of the viewport, `full` 72 px below the top (the search band stays visible).

import { SEARCH_BAND_PX, SHEET_PEEK_PX, type SheetState } from "./camera";

/** The page scroll (px) that shows a Sheet_State in a viewport `height` px tall. */
export function sheetScroll(state: SheetState, height: number): number {
  const panelTop = Math.max(0, height - SHEET_PEEK_PX);
  if (state === "peek") return 0;
  if (state === "half") return Math.max(0, panelTop - Math.round(height / 2));
  return Math.max(0, panelTop - SEARCH_BAND_PX);
}

/** The Sheet_State nearest a page scroll. */
export function sheetAt(scroll: number, height: number): SheetState {
  const states: SheetState[] = ["peek", "half", "full"];
  return states.reduce((best, s) => (Math.abs(sheetScroll(s, height) - scroll) < Math.abs(sheetScroll(best, height) - scroll) ? s : best), "peek");
}

/** The next state of the handle (Enter or Space or a click): peek -> half -> full -> peek. */
export const nextSheet = (s: SheetState): SheetState => (s === "peek" ? "half" : s === "half" ? "full" : "peek");
