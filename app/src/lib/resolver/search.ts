// Candidate search over one city's Outlines.
// Spec: .kiro/specs/district-resolver/design.md section 3.5 (requirements 13.1 to 13.7, 13.9, 13.11).
//
// `search` returns the full found list. The top-4 cut happens after the side-point
// tie-break (14.2), via `topCandidates`, which also reports `candidate_total`.
import type { CityDataset, Outline } from "./dataset";
import { EPS_M, M_PER_DEG_LAT, pointVsRing, type LatLon } from "./geometry";

export const TOLERANCE_EXACT_M = 20;
export const TOLERANCE_APPROXIMATE_M = 60;
export const NEARBY_M = 400;
export const MAX_CANDIDATES = 4;

/** Query-box slack in degrees (about 0.1 m): keeps points on a box edge in the index result. */
const BOX_PAD_DEG = 1e-6;

export type FoundBasis = "contains" | "within_tolerance" | "nearby";

export interface Found {
  outline: Outline;
  basis: FoundBasis;
  /** Metres to the Outline, unrounded. Exactly 0 for `contains`. The response rounds it. */
  distance_m: number;
}

export interface TopCandidates {
  /** First MAX_CANDIDATES of the list, order unchanged. */
  candidates: Found[];
  /** Length of the list before the cut (13.6, 13.7). */
  candidate_total: number;
}

function ringOf(o: Outline) {
  return o.geometry === null ? null : o.geometry.coordinates[0];
}

/** 13.5: exact before approximate, contains before within_tolerance, distance, then ED as a string. */
export function compareFound(a: Found, b: Found): number {
  const qa = a.outline.quality === "exact" ? 0 : 1;
  const qb = b.outline.quality === "exact" ? 0 : 1;
  if (qa !== qb) return qa - qb;
  const ba = a.basis === "contains" ? 0 : 1;
  const bb = b.basis === "contains" ? 0 : 1;
  if (ba !== bb) return ba - bb;
  if (a.distance_m !== b.distance_m) return a.distance_m - b.distance_m;
  return a.outline.ed < b.outline.ed ? -1 : a.outline.ed > b.outline.ed ? 1 : 0;
}

/** 13.7: ascending distance, then ED as a string. */
export function compareNearby(a: Found, b: Found): number {
  if (a.distance_m !== b.distance_m) return a.distance_m - b.distance_m;
  return a.outline.ed < b.outline.ed ? -1 : a.outline.ed > b.outline.ed ? 1 : 0;
}

/**
 * Every non-`unresolved` Outline that contains the point (boundary counts, distance 0), or that
 * lies outside it within 20 m (exact) or 60 m (approximate), inclusive. Ranked per 13.5.
 */
export function search(cd: CityDataset, p: LatLon): Found[] {
  const hits = cd.outlinesInBox(p.lon - BOX_PAD_DEG, p.lat - BOX_PAD_DEG, p.lon + BOX_PAD_DEG, p.lat + BOX_PAD_DEG);
  const found: Found[] = [];
  for (const o of hits) {
    const ring = ringOf(o);
    if (o.quality === "unresolved" || ring === null) continue; // 13.4
    const r = pointVsRing(p, ring);
    if (r.contains) {
      found.push({ outline: o, basis: "contains", distance_m: 0 });
      continue;
    }
    const tol = o.quality === "exact" ? TOLERANCE_EXACT_M : TOLERANCE_APPROXIMATE_M;
    if (r.distance <= tol + EPS_M) found.push({ outline: o, basis: "within_tolerance", distance_m: r.distance });
  }
  return found.sort(compareFound);
}

/**
 * Every non-`unresolved` Outline within 400 m (inclusive) of the point, Basis `nearby`, by
 * ascending distance then ED. The caller uses it only when `search` found nothing (13.7).
 * An Outline that contains the point is reported at distance 0.
 */
export function nearby(cd: CityDataset, p: LatLon): Found[] {
  const dLat = NEARBY_M / M_PER_DEG_LAT + BOX_PAD_DEG;
  const dLon = NEARBY_M / (M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180)) + BOX_PAD_DEG;
  const hits = cd.outlinesInBox(p.lon - dLon, p.lat - dLat, p.lon + dLon, p.lat + dLat);
  const found: Found[] = [];
  for (const o of hits) {
    const ring = ringOf(o);
    if (o.quality === "unresolved" || ring === null) continue; // 13.4
    const r = pointVsRing(p, ring);
    if (r.distance <= NEARBY_M + EPS_M) found.push({ outline: o, basis: "nearby", distance_m: r.distance });
  }
  return found.sort(compareNearby);
}

/** The first 4 of a ranked list and the count before the cut (13.6). Empty list gives total 0 (13.11). */
export function topCandidates(found: readonly Found[]): TopCandidates {
  return { candidates: found.slice(0, MAX_CANDIDATES), candidate_total: found.length };
}
