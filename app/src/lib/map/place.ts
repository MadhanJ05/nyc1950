// Tap anything: the Place_Card's lookup (nyc-map tasks 9.5, 9.6; Req 43, 44). No MapLibre code.
//
// `openPlaceAt(controller, at)` rounds the position to 5 decimals (the Here_Route rounds the same way), opens the card in
// its `pending` state, asks `/api/here` once and settles the card as `lot`, `no_lot`, `outside` or `error` (8 s timeout,
// Req 44.8). A later tap replaces an earlier one; a late answer for a replaced tap is dropped. The Place_Action hands the
// lot's Search_Address to the Map_Search_Field's Search (the `po:search` event), so the Search is the typed one.

import type { HereResponse } from "../here/here";
import type { MapController } from "./controller";

export const HERE_TIMEOUT_MS = 8000;
export const SEARCH_EVENT = "po:search";
/** Sent on window with the MapController's card whenever it changes (lib/map/live.ts); PanelRouter listens. */
export const CARD_EVENT = "po:card";

const round5 = (v: number): number => Math.round(v * 1e5) / 1e5 + 0;

let seq = 0;

export async function openPlaceAt(
  controller: MapController,
  at: { lat: number; lon: number },
  opts: { fetch?: typeof fetch; openedBy?: "tap" | "whats_here" | "enter" | "url" | "link" } = {},
): Promise<void> {
  const mine = ++seq;
  const pos = { lat: round5(at.lat), lon: round5(at.lon) };
  const openedBy = opts.openedBy ?? "tap";
  controller.openCard({ kind: "place", state: "pending", at: pos, answer: null, openedBy });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HERE_TIMEOUT_MS);
  let answer: HereResponse | null = null;
  try {
    const res = await (opts.fetch ?? fetch)(`/api/here?lat=${pos.lat}&lon=${pos.lon}`, { signal: ac.signal });
    if (res.ok) answer = (await res.json()) as HereResponse;
  } catch {
    answer = null;
  } finally {
    clearTimeout(timer);
  }
  if (mine !== seq) return;
  const c = controller.getState().card;
  if (c.kind !== "place" || c.at.lat !== pos.lat || c.at.lon !== pos.lon) return; // closed or replaced meanwhile
  const state = answer === null ? "error" : answer.lot ? "lot" : answer.districts.length > 0 ? "no_lot" : "outside";
  controller.openCard({ kind: "place", state, at: pos, answer, openedBy });
}

/** The Place_Action (Req 44.3, 17.14): the typed Search of the Search_Address, run by the Map_Search_Field's Search. */
export function searchFromPlace(address: string): void {
  window.dispatchEvent(new CustomEvent(SEARCH_EVENT, { detail: { address } }));
}
