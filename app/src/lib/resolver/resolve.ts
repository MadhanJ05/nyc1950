// Pure core of the Runtime_Resolver: from a geocode answer to a ResolveResponse.
// Spec: .kiro/specs/district-resolver/design.md section 3.1 (requirements 10.11, 10.13, 11.2, 11.3, 13.8, 15).
//
// `decideFromGeocode` chains: flip filter -> city bounding box -> first remaining match ->
// search (or nearby) -> decide -> shape. No I/O. `resolve(req, deps)` with the cache, the
// geocoder fetch and validation arrives in task 6.5.
//
// Left for later tasks and marked here so they slot in without reshaping this function:
//   9.1  side-point tie-break (passes a `TieBreakOutcome` to `decide`)
//   9.4  ZIP filter and multi-match disambiguation (replaces "first remaining match")
//   13.2 / 13.4 vanished-address block rule and street-name fallback (replace the no-match branch)
import type { CoverageDecision } from "./coverage";
import type { Bbox, Dataset } from "./dataset";
import { decide } from "./decide";
import { flipFilter, requestedDirection, type GeocodeMatch } from "./geocoder";
import type { LatLon } from "./geometry";
import { nearby, search } from "./search";
import { shapeDecision, shapeNotCovered, shapeNotPlaced } from "./shape";
import type { ResolveResponse } from "./types";
import type { ValidRequest } from "./validate";

/** The part of a cached or fetched geographies entry that the pure core reads. */
export interface GeocodeResult {
  matches: readonly GeocodeMatch[];
}

/** True when the point is inside the box; a point exactly on an edge counts as inside (10.11). */
export function insideBbox(b: Bbox | null, p: LatLon): boolean {
  return b !== null && p.lon >= b[0] && p.lon <= b[2] && p.lat >= b[1] && p.lat <= b[3];
}

/**
 * Turn a geocode answer for a covered city into a response. Pure and deterministic (13.8).
 *
 * - All matches dropped by the flip filter, or none returned: `not_placed`, `address_exists_today` false.
 * - No remaining match inside the union bounding box of the city's Outlines: `not_covered` (10.11).
 * - Otherwise the first remaining match is searched; `decide` gives the Status.
 */
export function decideFromGeocode(
  req: ValidRequest,
  cov: Extract<CoverageDecision, { covered: true }>,
  geo: GeocodeResult,
  ds: Dataset,
): ResolveResponse {
  const kept = flipFilter(geo.matches, requestedDirection(req.street));
  if (kept.length === 0) return shapeNotPlaced(cov.city, false);

  const cd = ds.cities[cov.city];
  const inside = kept.filter((m) => insideBbox(cd.bbox, m));
  if (inside.length === 0) return shapeNotCovered(true);

  const m = inside[0];
  const point: LatLon = { lat: m.lat, lon: m.lon };
  let found = search(cd, point);
  if (found.length === 0) found = nearby(cd, point);
  const decision = decide(cd, point, found);
  return shapeDecision({ city: cov.city, decision, point, addressExistsToday: true });
}
