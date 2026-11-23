// Pure core of the Runtime_Resolver: from a geocode answer to a ResolveResponse.
// Spec: .kiro/specs/district-resolver/design.md section 3.1 (requirements 10.11, 10.13, 11.2, 11.3, 13.8, 15).
//
// `decideFromGeocode` chains: flip filter -> city bounding box -> ZIP filter and ED-set comparison
// (disambiguate.ts) -> search (or nearby) -> decide -> shape. No I/O. `resolve(req, deps)` (task 6.5, below) adds
// validation, coverage, the dataset, the geocode cache and the geocoder fetch around it.
//
// Left for later tasks and marked here so they slot in without reshaping this function:
//   13.2 / 13.4 vanished-address block rule and street-name fallback (replace the no-match branch)
import { cityZipConflictResponse, coverageDecision, notCoveredResponse, type CoverageDecision, type CoverageTable } from "./coverage";
import type { Bbox, Dataset } from "./dataset";
import { decide } from "./decide";
import { allSameEdSet, analyseMatch, chooseResolved, disambiguationResponse, zipFilter } from "./disambiguate";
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
import { shapeDecision, shapeGeocoderUnavailable, shapeNotCovered, shapeNotPlaced } from "./shape";
import { sidePointTieBreak } from "./tieBreak";
import type { ResolveResponse, SidePoint } from "./types";
import { invalidRequestResponse, validate, type ValidRequest } from "./validate";

/** The part of a cached or fetched geographies entry that the pure core reads. */
export interface GeocodeResult {
  matches: readonly GeocodeMatch[];
}

/** True when the point is inside the box; a point exactly on an edge counts as inside (10.11). */
export function insideBbox(b: Bbox | null, p: LatLon): boolean {
  return b !== null && p.lon >= b[0] && p.lon <= b[2] && p.lat >= b[1] && p.lat <= b[3];
}

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** 14.7: the Side_Point of the resolved match with its tigerLine side and id, 6 dp; null without one. */
function toSidePoint(m: GeocodeMatch): SidePoint | null {
  if (m.side_point === null) return null;
  return {
    lat: round6(m.side_point.lat),
    lon: round6(m.side_point.lon),
    tiger_side: m.tiger_side,
    tiger_line_id: m.tiger_line_id,
  };
}

/**
 * Turn a geocode answer for a covered city into a response. Pure and deterministic (13.8).
 *
 * - All matches dropped by the flip filter, or none returned: `not_placed`, `address_exists_today` false.
 * - No remaining match inside the union bounding box of the city's Outlines: `not_covered` (10.11).
 * - Otherwise the ZIP filter and the ED-set comparison run (12). Several places, or a ZIP that matches
 *   none, give `needs_disambiguation`. Else one match is resolved (12.7): the side-point tie-break
 *   runs (14), and `decide` gives the Status.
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

  // 12.6, 12.8: the request's ZIP narrows the matches, or is reported as matching none.
  const zf = zipFilter(inside, req.zip);
  const infos = zf.matches.map((m) => analyseMatch(cd, m));
  // 12.1, 12.8: several places, or a ZIP that matches none of them: the user picks (never a guess).
  if (zf.zipMissed || !allSameEdSet(infos)) return disambiguationResponse(cd, cov.city, infos, zf.zipMissed);

  // 12.7: one match, or several with the same ED set. This is the only way to reach `confident` (15.1).
  const info = chooseResolved(infos);
  const m = info.match;
  const point: LatLon = { lat: m.lat, lon: m.lon };
  const tb = sidePointTieBreak(cd, point, m.side_point, info.searched);
  let found = tb.found;
  if (found.length === 0) found = info.near; // 13.7: computed by `analyseMatch` when the search is empty
  const decision = decide(cd, point, found, tb.outcome);
  return shapeDecision({ city: cov.city, decision, point, addressExistsToday: true, sidePoint: toSidePoint(m) });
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
  if (!cov.covered) return cov.conflict ? cityZipConflictResponse() : notCoveredResponse();

  const ds = await deps.dataset();

  const geoReq: GeocodeRequest = {
    street: v.request.address,
    city: cov.fromZip ? null : v.request.city, // 11.1: no city when coverage came from the ZIP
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
  // 11.1, 11.4: 2 attempts of 10 s each (at most 20 s, within the 30 s of 19.6). A failure is never cached.
  if (!fetched.ok) return shapeGeocoderUnavailable(cov.city);

  // 11.6: write every parseable response, including one with 0 matches, before returning, so a repeat
  // lookup makes 0 geocoder calls. The stored matches are the parsed ones, before the flip filter.
  try {
    await deps.cache.put(key, { kind: "geographies", v: 1, request: geoReq, matches: fetched.matches });
  } catch {
    // a broken cache must not break a lookup (same rule as the read above)
  }
  return decideFromGeocode(v.request, cov, { matches: fetched.matches }, ds);
}
