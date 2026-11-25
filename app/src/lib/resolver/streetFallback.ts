// Street-name fallback for addresses with no Geocode_Match.
// Spec: .kiro/specs/district-resolver/design.md section 3.9 (requirements 17.1 to 17.6, 16.8).
//
// Used after the vanished-address block rule (blockRule.ts) found nothing, and for every other in-scope
// address the geocoder does not know (Boston's erased streets, Manhattan streets that are not numbered E/W).
// It selects the 1950 districts whose Sides name the requested street, from the `sides` index built at
// dataset load (unresolved districts included, 17.6), and never answers `confident`: with no point to test, a
// street name alone cannot pick one district, so every Candidate is `low` (17.4, 17.5) and the Status is
// `candidates` or `not_placed`.
//
//   0 districts   -> none       (17.2)
//   1 district    -> the district plus the nearest other one (17.5)
//   2 to 4        -> all of them, ascending ED (17.4)
//   more than 4   -> too_many   (17.3)
import type { CityDataset, Outline } from "./dataset";
import { compareEd } from "./dataset";
import { sameStreet } from "./blockRule";
import { nearestOther, type Decision, type Decided } from "./decide";
import type { LatLon } from "./geometry";
import type { Found } from "./search";
import { format, normalize, type StreetKey } from "./streetKey";

/** 17.3: more districts than this on one street name is too many to offer. */
export const MAX_STREET_CANDIDATES = 4;

export type StreetFallbackResult =
  /** 17.2: no 1950 district names the street. */
  | { kind: "none" }
  /** 17.3: more than 4 districts name it. */
  | { kind: "too_many"; matched: number }
  /** 17.4, 17.5: `decision.status` is always `candidates`, every Candidate `low`, every distance null. */
  | { kind: "candidates"; decision: Decision; status?: "street_position" };

interface SideEntry {
  key: StreetKey;
  eds: readonly string[];
}

const parsedSides = new WeakMap<CityDataset, readonly SideEntry[]>();

/** The `sides` index with its keys parsed back into Street_Keys (`normalize(format(k))` is `k`). Cached per city. */
function sideEntries(cd: CityDataset): readonly SideEntry[] {
  let list = parsedSides.get(cd);
  if (list === undefined) {
    const out: SideEntry[] = [];
    for (const [k, eds] of cd.sides) {
      const key = normalize(k);
      if (key !== null) out.push({ key, eds });
    }
    list = out;
    parsedSides.set(cd, list);
  }
  return list;
}

/**
 * Districts whose Sides name the street, ascending ED order (17.4), unresolved ones included (17.6).
 *
 * "Name the street" is equal direction and core name, and equal street type; a Side with no type (or a
 * request with none) matches any type. The 1950 Side names mostly carry no type (`W. 103rd`, `Cambridge`),
 * so exact type equality would never match a modern `W 103rd St` or `Cambridge St`. This is the same
 * comparison the block rule uses for House_Number_Range streets (`sameStreet`).
 */
export function districtsNamingStreet(cd: CityDataset, street: StreetKey): string[] {
  const eds = new Set<string>();
  for (const e of sideEntries(cd)) {
    if (sameStreet(street, e.key)) for (const ed of e.eds) eds.add(ed);
  }
  return [...eds].sort(compareEd);
}

/** Area centroid of a closed ring in lon/lat (outlines are small enough for this); vertex mean for a flat ring. */
export function ringCentroid(ring: readonly (readonly number[])[]): LatLon {
  // Relative to the first vertex: with absolute coordinates the cross products cancel and lose digits.
  const [ox, oy] = ring[0];
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const x0 = ring[i][0] - ox;
    const y0 = ring[i][1] - oy;
    const x1 = ring[i + 1][0] - ox;
    const y1 = ring[i + 1][1] - oy;
    const w = x0 * y1 - x1 * y0;
    a += w;
    cx += (x0 + x1) * w;
    cy += (y0 + y1) * w;
  }
  if (a !== 0) return { lat: oy + cy / (3 * a), lon: ox + cx / (3 * a) };
  const pts = ring.length > 1 ? ring.slice(0, -1) : ring;
  return {
    lat: pts.reduce((s, p) => s + p[1], 0) / pts.length,
    lon: pts.reduce((s, p) => s + p[0], 0) / pts.length,
  };
}

const lowStreetName = (o: Outline): Decided => ({
  outline: o,
  basis: "street_name",
  confidence: "low",
  distance_m: null,
  notes: [],
});

/**
 * 17.5, the nearest other district for a single selected one. With an Outline: the nearest other non-
 * `unresolved` Outline of the city measured from this Outline's centroid (15.6). Without one (`unresolved`): the
 * lowest other ED ID that names one of its other (crossing) Sides, else the lowest other ED ID in the city.
 * Null when the city has no other district.
 */
function nearestOtherDistrict(cd: CityDataset, only: Outline, street: StreetKey): Outline | null {
  if (only.geometry !== null) {
    const self: Found = { outline: only, basis: "contains", distance_m: 0 };
    return nearestOther(cd, ringCentroid(only.geometry.coordinates[0]), [self])?.outline ?? null;
  }
  const crossing = new Set<string>();
  for (const s of only.sides) {
    const k = normalize(s);
    if (k !== null && !sameStreet(street, k)) crossing.add(format(k));
  }
  let best: string | null = null;
  for (const k of crossing) {
    for (const ed of cd.sides.get(k) ?? []) {
      if (ed !== only.ed && (best === null || compareEd(ed, best) < 0)) best = ed;
    }
  }
  if (best !== null) return cd.byEd.get(best) ?? null;
  return cd.outlines.find((o) => o.ed !== only.ed) ?? null; // outlines are in ED order
}

/**
 * Street-name fallback for a street in one city (design 3.9). `streetName` is the street part of the address
 * as typed (`W 103rd St`). An invalid street name selects nothing.
 *
 * Every Candidate has Basis `street_name` and Confidence `low`, and a null distance (there is no query
 * point). The Candidate that pads a single district (17.5) is the nearest other district, so its Basis is
 * `nearby`: it is next to the district that names the street, it does not name the street itself.
 */
export function streetNameFallback(cd: CityDataset, streetName: string, houseNumber?: string): StreetFallbackResult {
  const street = normalize(streetName);
  if (street === null) return { kind: "none" };
  const eds = districtsNamingStreet(cd, street);
  if (eds.length === 0) return { kind: "none" };
  if (eds.length > MAX_STREET_CANDIDATES) {
    // Zero-choice lookup: never `not_placed` for a street that exists. The 4 districts whose house-number ranges on
    // this street are nearest the number come first (a range that holds it is distance 0); districts without a range
    // for this street follow in ascending ED order. Every Candidate is `low` and the status is `street_position`.
    const n = houseNumber === undefined ? NaN : Number(/^\d+/.exec(houseNumber.trim())?.[0] ?? NaN);
    const dist = (ed: string): number => {
      const o = cd.byEd.get(ed);
      if (o === undefined || Number.isNaN(n)) return Infinity;
      let best = Infinity;
      for (const r of o.house_number_ranges) {
        const k = normalize(r.street);
        if (k === null || !sameStreet(street, k)) continue;
        best = Math.min(best, n >= r.low && n <= r.high ? 0 : Math.min(Math.abs(n - r.low), Math.abs(n - r.high)));
      }
      return best;
    };
    const ranked = [...eds].sort((a, b) => dist(a) - dist(b) || compareEd(a, b)).slice(0, MAX_STREET_CANDIDATES);
    const picked = ranked.flatMap((ed) => (cd.byEd.get(ed) === undefined ? [] : [cd.byEd.get(ed)!])).map(lowStreetName);
    return {
      kind: "candidates",
      status: "street_position",
      decision: { status: "candidates", candidates: picked, candidate_total: eds.length, tie_break: "none" },
    };
  }

  const selected = eds.flatMap((ed) => {
    const o = cd.byEd.get(ed);
    return o === undefined ? [] : [o];
  });
  if (selected.length === 0) return { kind: "none" }; // unreachable: every indexed ED is in `byEd`
  const candidates: Decided[] = selected.map(lowStreetName);
  if (selected.length === 1) {
    const other = nearestOtherDistrict(cd, selected[0], street);
    if (other !== null) candidates.push({ ...lowStreetName(other), basis: "nearby" });
  }
  return {
    kind: "candidates",
    decision: { status: "candidates", candidates, candidate_total: candidates.length, tie_break: "none" },
  };
}
