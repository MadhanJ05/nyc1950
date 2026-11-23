// Pure core of the Runtime_Resolver: from a geocode answer to a ResolveResponse.
// Spec: .kiro/specs/district-resolver/design.md section 3.1 (requirements 10.11, 10.13, 11.2, 11.3, 13.8, 15).
//
// `decideFromGeocode` chains: flip filter -> city bounding box -> first remaining match ->
// search (or nearby) -> decide -> shape. No I/O. `resolve(req, deps)` (task 6.5, below) adds
// validation, coverage, the dataset, the geocode cache and the geocoder fetch around it.
//
// Left for later tasks and marked here so they slot in without reshaping this function:
//   9.1  side-point tie-break (passes a `TieBreakOutcome` to `decide`)
//   9.4  ZIP filter and multi-match disambiguation (replaces "first remaining match")
//   13.2 / 13.4 vanished-address block rule and street-name fallback (replace the no-match branch)
import { coverageDecision, notCoveredResponse, type CoverageDecision, type CoverageTable } from "./coverage";
import type { Bbox, Dataset } from "./dataset";
import { decide } from "./decide";
import {
  buildGeocodeUrl,
  fetchGeographies,
  flipFilter,
  requestedDirection,
  type FetchLike,
  type GeocodeMatch,
  type GeocodeRequest,
} from "./geocoder";
import { cacheKey, type GeocodeCache, type GeographiesEntry } from "./geocodeCache";
import type { LatLon } from "./geometry";
import { nearby, search } from "./search";
import { orderResponse, shapeDecision, shapeNotCovered, shapeNotPlaced } from "./shape";
import type { ResolveResponse } from "./types";
import { invalidRequestResponse, validate, type ValidRequest } from "./validate";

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

/**
 * The I/O the orchestration needs, injected so tests and the harness can bind their own.
 *
 * Differences from design section 3: `fetchGeocode` is a `FetchLike` (what `fetchGeographies`
 * calls, with the per-attempt timeout signal it creates), not `(url, signal) => Promise<unknown>`.
 * `blockRule` is added with task 13 (the Block_Rule module does not exist yet).
 */
export interface ResolverDeps {
  /** Loaded once per instance (19.3); rejects with `DatasetError` (19.10). */
  dataset: () => Promise<Dataset>;
  /** Rejects with `CoverageTableError` (10.14). */
  coverage: () => Promise<CoverageTable>;
  cache: GeocodeCache;
  /** Bound to a thrower by the harness, so a cache miss there is reported rather than fetched. */
  fetchGeocode: FetchLike;
}

/**
 * Full lookup: validate -> coverage -> dataset -> cache -> (miss) Census geocoder -> decide.
 *
 * - Invalid input gives `invalid_request` and an uncovered city gives `not_covered`, both before
 *   any dataset load, cache read or geocoder call (10.2, 10.9).
 * - A cache hit makes no fetch call (11.5).
 * - `DatasetError` and `CoverageTableError` propagate to the caller (19.10, 10.14).
 */
export async function resolve(req: unknown, deps: ResolverDeps): Promise<ResolveResponse> {
  const v = validate(req);
  if (!v.ok) return invalidRequestResponse(v.invalid_fields);

  const table = await deps.coverage();
  const cov = coverageDecision(v.request, table);
  if (!cov.covered) return notCoveredResponse();

  const ds = await deps.dataset();

  const geoReq: GeocodeRequest = {
    street: v.request.address,
    city: v.request.city,
    state: cov.state,
    zip: v.request.zip,
  };
  const key = cacheKey(geoReq);

  let cached: GeographiesEntry | null = null;
  try {
    cached = await deps.cache.get(key);
  } catch {
    cached = null; // a broken cache must not break a lookup: treat as a miss
  }
  if (cached !== null) return decideFromGeocode(v.request, cov, cached, ds);

  const fetched = await fetchGeographies(buildGeocodeUrl(geoReq), deps.fetchGeocode);
  if (!fetched.ok) {
    // TODO(9.8): final wording and tests for the unavailable path (2 failed attempts, never cached).
    return orderResponse({
      status: "geocoder_unavailable",
      city: cov.city,
      candidates: [],
      candidate_total: 0,
      side_point: null,
      tie_break: "none",
      address_exists_today: null,
      map_position: null,
      message: "The address lookup service is not responding. Please try again in a moment.",
    });
  }
  // TODO(9.8): write every parseable response (including zero matches) to deps.cache before returning (11.6).
  return decideFromGeocode(v.request, cov, { matches: fetched.matches }, ds);
}
