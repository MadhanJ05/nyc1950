// Side-of-street tie-break.
// Spec: .kiro/specs/district-resolver/design.md section 3.6 (requirements 14.2 to 14.5, 14.8).
//
// The geocoder returns the interior point of the census block the house stands in (the
// Side_Point). On a street that is a district boundary, the address point sits on the line and
// matches the districts on both sides; the Side_Point sits on one side only.
//
// The tie-break only reorders `found` (14.2) or appends one Candidate (14.4). It never removes
// one before the top-4 cut, so the set of ED IDs is the same with and without it, except for the
// Candidate that 14.4 adds (14.6). With `tie_break` none, `found` is returned unchanged.
import type { CityDataset, Outline } from "./dataset";
import type { TieBreakOutcome } from "./decide";
import { haversine, pointVsRing, type LatLon } from "./geometry";
import type { Found } from "./search";

/** 14.3, 14.8: the side-point choice needs a Side_Point at most this far (inclusive) from the address point. */
export const SIDE_POINT_MAX_M = 150;

export interface TieBreakResult {
  /** The list to decide on: reordered (14.2), extended by one (14.4), or unchanged (14.5). */
  found: Found[];
  /** The 14.3 / 14.4 outcome for `decide`. */
  outcome: TieBreakOutcome;
}

const NONE: TieBreakOutcome = { tie_break: "none", choice: null, forceCandidates: false };

/** Inside or on the boundary of the Outline's outer ring, with zero tolerance. */
function containsOrOn(o: Outline, p: LatLon): boolean {
  return o.geometry !== null && pointVsRing(p, o.geometry.coordinates[0]).contains;
}

/**
 * Apply the side-point tie-break.
 *
 * @param point the geocoded address point that was searched
 * @param sidePoint the Side_Point of the same Geocode_Match, or null
 * @param found the ranked `search(point)` list (contains / within_tolerance, 13.5 order)
 */
export function sidePointTieBreak(
  cd: CityDataset,
  point: LatLon,
  sidePoint: LatLon | null,
  found: readonly Found[],
): TieBreakResult {
  const unchanged: TieBreakResult = { found: [...found], outcome: NONE };
  if (sidePoint === null) return unchanged; // 14.5

  // 14.2: a boundary-street tie. The Side_Point must lie in exactly one of the tied Outlines.
  if (found.length >= 2) {
    const hits = found.filter((f) => containsOrOn(f.outline, sidePoint));
    if (hits.length !== 1) return unchanged; // 14.5: none or more than one
    const winner = hits[0];
    const ranked = [winner, ...found.filter((f) => f !== winner)];
    const choice =
      winner.outline.quality === "exact" && haversine(sidePoint, point) <= SIDE_POINT_MAX_M ? winner : null; // 14.3, 14.8
    return { found: ranked, outcome: { tie_break: "side_point", choice, forceCandidates: false } };
  }

  // 14.4: the point is clearly inside A (nothing else within tolerance, which holds because
  // `found` has one entry) and the Side_Point is clearly inside a different B.
  if (found.length === 1 && found[0].basis === "contains") {
    const a = found[0];
    if (containsOrOn(a.outline, sidePoint)) return unchanged;
    const bs = cd
      .outlinesInBox(sidePoint.lon, sidePoint.lat, sidePoint.lon, sidePoint.lat)
      .filter((o) => o !== a.outline && o.quality !== "unresolved" && containsOrOn(o, sidePoint));
    if (bs.length === 1) {
      const b = bs[0];
      const ring = b.geometry!.coordinates[0];
      const second: Found = { outline: b, basis: "nearby", distance_m: pointVsRing(point, ring).distance };
      return {
        found: [a, second],
        outcome: { tie_break: "side_point_conflict", choice: null, forceCandidates: true },
      };
    }
  }
  return unchanged; // 14.5
}
