// Response shaping (minimal slice).
// Spec: .kiro/specs/district-resolver/design.md section 3.10 (requirements 10.13, 13.8, 18.1, 18.2, 18.5).
//
// - One envelope with every field of `ResolveResponse`, always in the same key order, so the
//   serialized bytes depend only on the values (13.8).
// - Fixed message strings. `not_placed` names no district (15.7).
// - Candidate fields: ED, quality, reason, basis, confidence, whole-metre distance, sides, geometry.
// - Final order by Confidence then distance (18.5).
//
// Not done yet (task 13.6): Douglas-Peucker simplification and the 51,200-byte check, segment
// `map_position`, and the `tie_break` and `side_point` shaping of task 9.1. `geometry` is the
// Outline's outer ring as shipped.
import type { Decision, Decided } from "./decide";
import type { LatLon } from "./geometry";
import type {
  Candidate,
  CoveredCity,
  MapPosition,
  ResolveResponse,
  TieBreak,
} from "./types";

/** Fixed `message` strings (design section 3.10). Messages never name a district or a person. */
export const MESSAGES = {
  confident: "Found the 1950 district for this address.",
  candidates: "This address could be in one of these 1950 districts. We'll check the census pages of each.",
  not_placed: "We couldn't place this address.",
  not_covered: "This address isn't covered yet. We cover Manhattan and Boston.",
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
    side_point: null,
    tie_break: decision.tie_break,
    address_exists_today: input.addressExistsToday,
    map_position: mapPosition,
    message: MESSAGES[decision.status],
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
