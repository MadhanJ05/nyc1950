// Public types of the Runtime_Resolver. Spec: .kiro/specs/district-resolver/design.md
// section "TypeScript types".

export type Status =
  | "confident"
  | "candidates"
  | "multi_place"
  | "street_position"
  | "not_placed"
  | "not_covered"
  | "invalid_request"
  | "geocoder_unavailable";
export type QualityFlag = "exact" | "approximate" | "unresolved";
export type Basis = "contains" | "within_tolerance" | "nearby" | "block_rule" | "street_name";
export type Confidence = "high" | "medium" | "low";
export type TieBreak = "side_point" | "side_point_conflict" | "none";
export type ReasonCode =
  | "no_boundary_text"
  | "institution_only"
  | "street_not_found"
  | "street_vanished"
  | "ambiguous_street"
  | "corner_not_found"
  | "corner_not_cached"
  | "city_limits_unresolved"
  | "non_street_boundary_unresolved"
  | "too_few_corners"
  | "invalid_geometry"
  | "no_streets_parsed"
  | "direction_flip"
  | "corner_no_intersection"
  | "corner_near_miss"
  | "corner_geocode_failed"
  | "corner_ambiguous";
export type CoveredCity = "manhattan" | "boston";

export interface ResolveRequest {
  address: string;
  city?: string;
  zip?: string;
}

export interface Candidate {
  ed: string;
  quality: QualityFlag;
  reason: ReasonCode | null; // null iff quality == exact
  basis: Basis;
  confidence: Confidence;
  distance_m: number | null; // whole metres; 0 for contains; null for unresolved / no query point
  sides: string[];
  geometry: { type: "Polygon"; coordinates: [number, number][][] } | null;
  notes: "range_conflict"[];
}

export interface Match {
  id: string;
  matched: string;
  zip: string;
  lat: number;
  lon: number;
}

export interface SidePoint {
  lat: number;
  lon: number; // 6 dp
  tiger_side: "L" | "R" | null;
  tiger_line_id: string | null;
}

export type MapPosition =
  | { kind: "point"; lat: number; lon: number }
  | { kind: "segment"; a: [number, number]; b: [number, number] }
  | null;

/**
 * One Place of a `multi_place` answer (zero-choice lookup, district-resolver Req 23): one geocoder match, its EDs in
 * scan order. `id` is the Match id (`m_...`). `label` is null until the Place_Table exists (neighbourhood labels are
 * deferred, owner 25 Nov 2026). Places are in the geocoder's result order.
 */
export interface Place {
  id: string;
  label: string | null;
  matched: string;
  eds: string[];
}

export interface ResolveResponse {
  status: Status;
  city: CoveredCity | null;
  candidates: Candidate[]; // always present
  candidate_total: number;
  matches?: Match[]; // only for multi_place
  match_total?: number;
  /** Only for multi_place: at most 3 Places, the candidates of each in scan order (the top-level `candidates` order). */
  places?: Place[];
  place_total?: number;
  side_point: SidePoint | null;
  tie_break: TieBreak;
  address_exists_today: boolean | null; // null when no geocode was attempted or it failed
  map_position: MapPosition;
  message: string;
  invalid_fields?: ("address" | "city" | "zip")[];
  /** Fixture_Mode only (experience Req 24.7): the address is not in the recorded geocode cache. Never set outside Fixture_Mode. */
  fixture_miss?: true;
}
