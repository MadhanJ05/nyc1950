// The Map_Notices of the Map_View and the Fallback_Tile share of the current view (nyc-map Req 14.4, 14.5, 14.6;
// design section 11).
//
// Pure: no DOM and no MapLibre import. The MapIslandLoader (first-load JS) shows the one notice that applies; the
// MapIsland (Map_Chunk) reports the Fallback_Tile share. A notice speaks of the map only: no error code, no HTTP status,
// no stack, and never a word about the Search or its answer (Req 14.6, 30.3).

import { tileKey, fallbackNoticeShown, fallbackShare, type TileRef } from "./tileUrl";

/** `tiles`: half or more of the view's Then_Layer tiles are Fallback_Tiles. `failed`: chunk, WebGL or context loss. */
export type MapNoticeKind = "tiles" | "failed";

/** A notice's text below 900 px (`narrow`, where the Panel is the sheet below the map) and from 900 px (`wide`). */
export interface MapNoticeText {
  narrow: string;
  wide: string;
}

/** Why the map could not run. Every one keeps the backdrop and shows the same `failed` notice (Req 14.5). */
export type MapFailure = "chunk" | "webgl" | "context";

export function mapNoticeText(kind: MapNoticeKind, thenYear: "1951" | "1924"): MapNoticeText {
  if (kind === "tiles") {
    const t = `The ${thenYear} aerial isn't loading right now. The census record is not affected.`;
    return { narrow: t, wide: t };
  }
  // Short (Req 14.5 as amended 29 Nov 2026): the search and the census record work without the map on every screen,
  // and on Map_Home there is no record "below". The narrow line stays small enough not to become the page's Largest
  // Contentful Paint in a browser without WebGL.
  return { narrow: "The map can't start in this browser.", wide: "The map can't start in this browser. Search still works." };
}

/** The one notice to show: a failure wins over the tile notice, which shows only while the share is half or more. */
export function selectMapNotice(s: { failure: MapFailure | null; fallbackShown: boolean }): MapNoticeKind | null {
  if (s.failure) return "failed";
  return s.fallbackShown ? "tiles" : null;
}

/**
 * The Fallback_Tile share of the tiles of the current view whose result is known (`results`: tileKey → fallback).
 * Tiles of the view not requested yet, and results of tiles outside the view, do not count (Req 14.4).
 */
export function viewFallbackShare(results: ReadonlyMap<string, boolean>, view: Iterable<TileRef>): number {
  const known: { fallback: boolean }[] = [];
  for (const t of view) {
    const f = results.get(tileKey(t));
    if (f !== undefined) known.push({ fallback: f });
  }
  return fallbackShare(known);
}

/** Whether the tile notice shows for the current view (Req 14.4: at half or more, gone again below half). */
export const viewFallbackNoticeShown = (results: ReadonlyMap<string, boolean>, view: Iterable<TileRef>): boolean =>
  fallbackNoticeShown(viewFallbackShare(results, view));
