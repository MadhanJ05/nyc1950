// Response shaping (minimal slice).
// Spec: .kiro/specs/district-resolver/design.md section 3.10 (requirements 10.13, 13.8, 18.1, 18.2, 18.5).
//
// - One envelope with every field of `ResolveResponse`, always in the same key order, so the
//   serialized bytes depend only on the values (13.8).
// - Fixed message strings. `not_placed` names no district (15.7).
// - Candidate fields: ED, quality, reason, basis, confidence, whole-metre distance, sides, geometry.
// - Final order by Confidence then distance (18.5).
//
// `side_point` and `tie_break` are shaped per 14.7. With a side-point tie-break the first
// Candidate stays first (14.2, 14.4).
//
// Not done yet (task 13.6): Douglas-Peucker simplification and the 51,200-byte check, and segment
// `map_position`. `geometry` is the Outline's outer ring as shipped.
import type { Decision, Decided } from "./decide";
import type { LatLon } from "./geometry";
import type {
  Candidate,
  CoveredCity,
  MapPosition,
  Match,
  ResolveResponse,
  SidePoint,
  TieBreak,
} from "./types";

/** Fixed `message` strings (design section 3.10). Messages never name a district or a person. */
export const MESSAGES = {
  confident: "Found the 1950 district for this address.",
  candidates: "This address could be in one of these 1950 districts. We'll check the census pages of each.",
  not_placed: "We couldn't place this address.",
  not_covered: "This address isn't covered yet. We cover Manhattan and Boston.",
  needs_disambiguation: "This address exists in more than one place. Please choose the one you mean.",
  zip_missed: "The ZIP code you gave matched none of the places we found for this address. Please choose the one you mean.",
  geocoder_unavailable: "The address service could not be reached. Please try again.",
} as const;

/** Key order of every response. `matches`, `match_total` and `invalid_fields` are written only when set. */
export const RESPONSE_KEYS = [
  "status",
  "city",
  "candidates",
  "candidate_total",
  "matches",
  "match_total",
  "side_point",
  "tie_break",
  "address_exists_today",
  "map_position",
  "message",
  "invalid_fields",
] as const;

export const CANDIDATE_KEYS = [
  "ed",
  "quality",
  "reason",
  "basis",
  "confidence",
  "distance_m",
  "sides",
  "geometry",
  "notes",
] as const;

const CONFIDENCE_RANK = { high: 0, medium: 1, low: 2 } as const;

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** Rebuild a response with its keys in `RESPONSE_KEYS` order. Optional keys that are undefined are left out. */
export function orderResponse(r: ResolveResponse): ResolveResponse {
  const src = r as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of RESPONSE_KEYS) {
    if (src[k] !== undefined) out[k] = src[k];
  }
  return out as unknown as ResolveResponse;
}

function copyGeometry(g: NonNullable<Decided["outline"]["geometry"]>): NonNullable<Candidate["geometry"]> {
  return { type: "Polygon", coordinates: g.coordinates.map((ring) => ring.map((pos) => [pos[0], pos[1]] as [number, number])) };
}

/** 18.1, 18.6: one Candidate in fixed key order. Distance is rounded to whole metres; null for `unresolved`. */
export function toCandidate(d: Decided): Candidate {
  const o = d.outline;
  return {
    ed: o.ed,
    quality: o.quality,
    reason: o.quality === "exact" ? null : o.reason,
    basis: d.basis,
    confidence: d.confidence,
    distance_m: o.quality === "unresolved" || d.distance_m === null ? null : Math.round(d.distance_m),
    sides: [...o.sides],
    geometry: o.geometry === null ? null : copyGeometry(o.geometry),
    notes: [...d.notes],
  };
}

/**
 * 18.5: stable sort by Confidence (`high`, `medium`, `low`), then ascending distance with null
 * last. With a side-point tie-break the first Candidate stays first (14.2, 14.4) and the rest
 * are sorted.
 */
export function orderCandidates(list: readonly Candidate[], tieBreak: TieBreak): Candidate[] {
  const keepFirst = tieBreak === "side_point" || tieBreak === "side_point_conflict";
  const head = keepFirst ? list.slice(0, 1) : [];
  const rest = list.slice(head.length).sort((a, b) => {
    const c = CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
    if (c !== 0) return c;
    if (a.distance_m === b.distance_m) return 0;
    if (a.distance_m === null) return 1;
    if (b.distance_m === null) return -1;
    return a.distance_m - b.distance_m;
  });
  return [...head, ...rest];
}

export interface ShapeInput {
  city: CoveredCity;
  decision: Decision;
  /** The geocoded point that was resolved (18.2). */
  point: LatLon;
  /** `true` when a Geocode_Match was used. */
  addressExistsToday: boolean | null;
  /** 14.7: the resolved match's Side_Point, already rounded; default null. */
  sidePoint?: SidePoint | null;
}

/** The response for a `Decision` from `decide()`: `confident`, `candidates` or `not_placed`. */
export function shapeDecision(input: ShapeInput): ResolveResponse {
  const { decision } = input;
  const candidates = orderCandidates(decision.candidates.map(toCandidate), decision.tie_break);
  const mapPosition: MapPosition = { kind: "point", lat: round6(input.point.lat), lon: round6(input.point.lon) };
  return orderResponse({
    status: decision.status,
    city: input.city,
    candidates,
    candidate_total: decision.candidate_total,
    side_point: input.sidePoint ?? null,
    tie_break: decision.tie_break,
    address_exists_today: input.addressExistsToday,
    map_position: mapPosition,
    message: MESSAGES[decision.status],
  });
}

export interface DisambiguationInput {
  city: CoveredCity;
  /** 12.5: union Candidates, already cut to 4 with `medium`/`low` Confidence. */
  candidates: readonly Decided[];
  /** 12.5: size of the union (plus one when a second Candidate was added per 15.6). */
  candidate_total: number;
  /** 12.2 to 12.4: sorted, at most 10. */
  matches: Match[];
  /** 12.4: number of qualifying matches. */
  match_total: number;
  /** 12.8: the request's ZIP matched no match. */
  zipMissed: boolean;
}

/**
 * `needs_disambiguation` (12.1, 12.5, 12.8): the matches to pick from plus the union Candidates.
 * No single point was resolved, so `side_point` is null, `tie_break` is `none` (14.7) and there is
 * no `map_position`.
 */
export function shapeNeedsDisambiguation(input: DisambiguationInput): ResolveResponse {
  return orderResponse({
    status: "needs_disambiguation",
    city: input.city,
    candidates: orderCandidates(input.candidates.map(toCandidate), "none"),
    candidate_total: input.candidate_total,
    matches: input.matches,
    match_total: input.match_total,
    side_point: null,
    tie_break: "none",
    address_exists_today: true,
    map_position: null,
    message: input.zipMissed ? MESSAGES.zip_missed : MESSAGES.needs_disambiguation,
  });
}

/** `not_placed` without a resolved point: no candidates, no district named (15.7). */
export function shapeNotPlaced(city: CoveredCity | null, addressExistsToday: boolean | null): ResolveResponse {
  return orderResponse({
    status: "not_placed",
    city,
    candidates: [],
    candidate_total: 0,
    side_point: null,
    tie_break: "none",
    address_exists_today: addressExistsToday,
    map_position: null,
    message: MESSAGES.not_placed,
  });
}

/**
 * `geocoder_unavailable` (11.4): every allowed Census_Geocoder attempt failed. No Candidates, and
 * never `not_placed`: nothing is known about the address, so `address_exists_today` is null.
 */
export function shapeGeocoderUnavailable(city: CoveredCity | null): ResolveResponse {
  return orderResponse({
    status: "geocoder_unavailable",
    city,
    candidates: [],
    candidate_total: 0,
    side_point: null,
    tie_break: "none",
    address_exists_today: null,
    map_position: null,
    message: MESSAGES.geocoder_unavailable,
  });
}

/** `not_covered` for a geocoded point outside the city's union bounding box (10.11). */
export function shapeNotCovered(addressExistsToday: boolean | null): ResolveResponse {
  return orderResponse({
    status: "not_covered",
    city: null,
    candidates: [],
    candidate_total: 0,
    side_point: null,
    tie_break: "none",
    address_exists_today: addressExistsToday,
    map_position: null,
    message: MESSAGES.not_covered,
  });
}
