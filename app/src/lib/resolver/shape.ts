// Response shaping.
// Spec: .kiro/specs/district-resolver/design.md section 3.10 (requirements 10.13, 13.8, 18.1 to 18.6).
//
// - One envelope with every field of `ResolveResponse`, always in the same key order, so the
//   serialized bytes depend only on the values (13.8).
// - Fixed message strings. `not_placed` names no district (15.7).
// - Candidate fields: ED, quality, reason, basis, confidence, whole-metre distance, sides, geometry.
// - Final order by Confidence then distance (18.5); the 14.2/14.4, 16.4 and 17.4 orders are kept.
// - `map_position` is the geocoded point, the vanished block segment, or null (18.2).
// - Geometry is simplified with Douglas-Peucker (1 m, doubling to 32 m while a ring has more than 200
//   positions); a simplified ring that is not a simple closed ring is rejected in favour of the previous
//   tolerance. The serialized response must be at most 51,200 bytes (18.3): if it is larger, every ring is
//   moved to the next tolerance, up to 32 m. A response still larger than that raises `ResponseTooLargeError`
//   (the design says `shape` "asserts the byte size" and does not define another outcome).
// - `unresolved` Candidates have null geometry and null distance (18.6).
// - The response type has no person-data field, and race is never a field (18.4).
//
// `side_point` and `tie_break` are shaped per 14.7. With a side-point tie-break the first
// Candidate stays first (14.2, 14.4).
import type { Decision, Decided } from "./decide";
import { isSimpleRing, localFrame, project, type LatLon } from "./geometry";
import type {
  Candidate,
  CoveredCity,
  MapPosition,
  Place,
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
  multi_place: "This address exists in more than one place. We'll check the census pages of each.",
  street_position: "We couldn't place this address exactly. We'll check the census pages of the districts where this street runs.",
  zip_missed: "The ZIP code you gave matched none of the places we found for this address. We'll check each of them.",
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
  "places",
  "place_total",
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

function copyGeometry(g: NonNullable<Decided["outline"]["geometry"]>, level: number): NonNullable<Candidate["geometry"]> {
  // Only the outer ring is shipped: the builder emits no holes (geometry.ts).
  return { type: "Polygon", coordinates: [pickRing(g.coordinates[0], level).map((pos) => [pos[0], pos[1]] as [number, number])] };
}

// ---------------------------------------------------------------------------------------------
// Simplification (18.3)

/** Douglas-Peucker tolerances in metres: 1 doubling to 32. */
export const SIMPLIFY_TOLERANCES_M = [1, 2, 4, 8, 16, 32] as const;
/** A ring with more than this many positions is simplified at the next tolerance. */
export const MAX_RING_POSITIONS = 200;
/** 18.3: the largest serialized response, in bytes, before transport compression. */
export const MAX_RESPONSE_BYTES = 51_200;

type Pos = readonly [number, number] | readonly number[];

/** Raised when a response is still over `MAX_RESPONSE_BYTES` with every ring at 32 m. */
export class ResponseTooLargeError extends Error {
  readonly bytes: number;
  constructor(bytes: number) {
    super(`response is ${bytes} bytes after simplification at 32 m; the limit is ${MAX_RESPONSE_BYTES}`);
    this.name = "ResponseTooLargeError";
    this.bytes = bytes;
  }
}

function distToSegment(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}

/**
 * Douglas-Peucker on a closed ring in local metres. The ring is split at the vertex farthest from the first
 * one, so both halves are open polylines with distinct end points. Every dropped vertex ends within `tol`
 * metres of the result. Returns the kept positions (first equals last), or the input when it has fewer than
 * 4 positions.
 */
export function douglasPeuckerRing(ring: readonly Pos[], tol: number): Pos[] {
  const n = ring.length;
  if (n < 4) return [...ring];
  const f = localFrame({ lat: ring[0][1], lon: ring[0][0] });
  const pts = ring.map((c) => project(f, c[0], c[1]));
  let far = 1;
  let farD = -1;
  for (let i = 1; i < n - 1; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const keep = new Array<boolean>(n).fill(false);
  keep[0] = keep[far] = keep[n - 1] = true;
  const stack: [number, number][] = [
    [0, far],
    [far, n - 1],
  ];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop() as [number, number];
    let worst = -1;
    let worstD = tol;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToSegment(pts[i], pts[lo], pts[hi]);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = true;
      stack.push([lo, worst], [worst, hi]);
    }
  }
  return ring.filter((_, i) => keep[i]);
}

/**
 * The accepted simplifications of a ring, one per tolerance 1, 2, 4 ... 32 m. The chain stops at the first
 * tolerance whose result is not a simple closed ring of at least 4 positions: that result is discarded and
 * the previous one stands. When even 1 m is rejected the chain is the ring as given.
 */
export function simplifyChain(ring: readonly Pos[]): Pos[][] {
  const chain: Pos[][] = [];
  for (const tol of SIMPLIFY_TOLERANCES_M) {
    const r = douglasPeuckerRing(ring, tol);
    if (r.length < 4 || !isSimpleRing(r)) break;
    chain.push(r);
  }
  return chain.length > 0 ? chain : [[...ring]];
}

const chains = new WeakMap<object, Pos[][]>();

/**
 * The ring to ship at `level` (0 = start at 1 m, 5 = start at 32 m): the chain entry for that tolerance, moved
 * to coarser tolerances while the ring has more than `MAX_RING_POSITIONS` positions.
 */
function pickRing(ring: readonly Pos[], level: number): readonly Pos[] {
  let chain = chains.get(ring);
  if (chain === undefined) {
    chain = simplifyChain(ring);
    chains.set(ring, chain);
  }
  let i = Math.min(level, chain.length - 1);
  while (i < chain.length - 1 && chain[i].length > MAX_RING_POSITIONS) i++;
  return chain[i];
}

const encoder = new TextEncoder();

/** Bytes of the response as `JSON.stringify` writes it (UTF-8, no whitespace). */
export function responseBytes(r: ResolveResponse): number {
  return encoder.encode(JSON.stringify(r)).length;
}

/**
 * 18.3: builds the response at the finest tolerance, and while it is over `MAX_RESPONSE_BYTES` builds it again
 * with every ring at the next tolerance. Throws `ResponseTooLargeError` after 32 m.
 */
function withinBudget(build: (level: number) => ResolveResponse): ResolveResponse {
  let bytes = 0;
  for (let level = 0; level < SIMPLIFY_TOLERANCES_M.length; level++) {
    const r = build(level);
    bytes = responseBytes(r);
    if (bytes <= MAX_RESPONSE_BYTES) return r;
  }
  throw new ResponseTooLargeError(bytes);
}

/** 18.1, 18.6: one Candidate in fixed key order. Distance is rounded to whole metres; null for `unresolved`. */
export function toCandidate(d: Decided, level = 0): Candidate {
  const o = d.outline;
  return {
    ed: o.ed,
    quality: o.quality,
    reason: o.quality === "exact" ? null : o.reason,
    basis: d.basis,
    confidence: d.confidence,
    distance_m: o.quality === "unresolved" || d.distance_m === null ? null : Math.round(d.distance_m),
    sides: [...o.sides],
    geometry: o.quality === "unresolved" || o.geometry === null ? null : copyGeometry(o.geometry, level),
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
  const mapPosition: MapPosition = { kind: "point", lat: round6(input.point.lat), lon: round6(input.point.lon) };
  return withinBudget((level) =>
    orderResponse({
      status: decision.status,
      city: input.city,
      candidates: orderCandidates(decision.candidates.map((d) => toCandidate(d, level)), decision.tie_break),
      candidate_total: decision.candidate_total,
      side_point: input.sidePoint ?? null,
      tie_break: decision.tie_break,
      address_exists_today: input.addressExistsToday,
      map_position: mapPosition,
      message: MESSAGES[decision.status],
    }),
  );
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
  /** Zero-choice lookup: the Places (at most 3) in the geocoder's order, and the number of Places before the cut. */
  places: Place[];
  place_total: number;
}

/**
 * `multi_place` (zero-choice lookup, replaces the former choice status): the Places and their Candidates in scan order.
 * No single point was resolved, so `side_point` is null, `tie_break` is `none` (14.7) and there is
 * no `map_position`.
 */
export function shapeMultiPlace(input: DisambiguationInput): ResolveResponse {
  return withinBudget((level) =>
    orderResponse({
      status: "multi_place",
      city: input.city,
      // Scan order (Places in the geocoder's order, a Place's Candidates ranked): never re-sorted.
      candidates: input.candidates.map((d) => toCandidate(d, level)),
      candidate_total: input.candidate_total,
      matches: input.matches,
      match_total: input.match_total,
      places: input.places,
      place_total: input.place_total,
      side_point: null,
      tie_break: "none",
      address_exists_today: true,
      map_position: null,
      message: input.zipMissed ? MESSAGES.zip_missed : MESSAGES.multi_place,
    }),
  );
}

export interface VanishedInput {
  city: CoveredCity;
  decision: Decision;
  /** End points of the inferred block segment, [lat, lon] (18.2). */
  segment: { a: readonly [number, number]; b: readonly [number, number] };
}

/** 16.7: stated in every vanished-address response, followed by the status message. */
export const VANISHED_MESSAGE = "This address no longer exists. The 1950 district is inferred from its block position.";

/**
 * Response for a Vanished_Address resolved by the block rule (16.3 to 16.7). The Candidate order of 16.4 is
 * kept (18.5): only a stable sort by Confidence, since distances are 0 or null by construction. There is no
 * geocoded point, so `side_point` is null; `address_exists_today` is false and `map_position` is the segment.
 */
export function shapeVanished(input: VanishedInput): ResolveResponse {
  const { decision, segment } = input;
  const pos = (p: readonly [number, number]): [number, number] => [round6(p[0]), round6(p[1])];
  return withinBudget((level) =>
    orderResponse({
      status: decision.status,
      city: input.city,
      candidates: decision.candidates
        .map((d) => toCandidate(d, level))
        .sort((x, y) => CONFIDENCE_RANK[x.confidence] - CONFIDENCE_RANK[y.confidence]),
      candidate_total: decision.candidate_total,
      side_point: null,
      tie_break: "none",
      address_exists_today: false,
      map_position: { kind: "segment", a: pos(segment.a), b: pos(segment.b) },
      message: `${VANISHED_MESSAGE} ${MESSAGES[decision.status]}`,
    }),
  );
}

/** 17.2, 17.3: the reason appended to the `not_placed` message when the street-name fallback selected 0 or too many. */
export const STREET_FALLBACK_REASONS = {
  none: "No 1950 district names this street.",
  too_many: "This street names more 1950 districts than one search can read.",
} as const;

export interface StreetFallbackInput {
  city: CoveredCity;
  /** `candidates` (17.4, 17.5), or `not_placed` for 0 or too many districts (17.2, 17.3). */
  outcome: { kind: "none" | "too_many" } | { kind: "candidates"; decision: Decision; status?: "street_position" };
  /** 16.8: the address is a Vanished_Address (Manhattan numbered E/W street), so the 16.7 message is kept. */
  vanished: boolean;
}

/**
 * Response of the street-name fallback (17.1 to 17.6, 16.8). Never `confident`. `address_exists_today` is false
 * (the geocoder had no match), there is no point or segment to show, `side_point` is null and `tie_break` is
 * `none`. Candidate order is the fallback's (ascending ED, or the district then its neighbour); the 18.5 sort is
 * stable, and every Candidate is `low` with a null distance, so it keeps that order.
 *
 * Message: the 16.7 vanished text first when `vanished`, then the status message, then for `not_placed` the
 * 17.2 or 17.3 reason.
 */
export function shapeStreetFallback(input: StreetFallbackInput): ResolveResponse {
  const { outcome } = input;
  const status = outcome.kind === "candidates" ? (outcome.status ?? outcome.decision.status) : "not_placed";
  const parts: string[] = [];
  if (input.vanished) parts.push(VANISHED_MESSAGE);
  parts.push(MESSAGES[status]);
  if (outcome.kind !== "candidates") parts.push(STREET_FALLBACK_REASONS[outcome.kind]);
  return withinBudget((level) =>
    orderResponse({
      status,
      city: input.city,
      candidates:
        outcome.kind === "candidates"
          ? outcome.decision.candidates
              .map((d) => toCandidate(d, level))
              .sort((x, y) => CONFIDENCE_RANK[x.confidence] - CONFIDENCE_RANK[y.confidence])
          : [],
      candidate_total: outcome.kind === "candidates" ? outcome.decision.candidate_total : 0,
      side_point: null,
      tie_break: "none",
      address_exists_today: false,
      map_position: null,
      message: parts.join(" "),
    }),
  );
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
