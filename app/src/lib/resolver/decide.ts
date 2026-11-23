// Status and confidence rule.
// Spec: .kiro/specs/district-resolver/design.md section 3.7
// (requirements 15.1 to 15.9, 14.3 and 14.4 through the `TieBreakOutcome` hook).
//
// `decide` takes the full ranked `found` list (search or nearby), the query point and the
// city dataset. It returns Candidates with Confidence, not yet rounded or serialized: `shape.ts`
// does that. Distances stay unrounded here.
import type { CityDataset, Outline } from "./dataset";
import { pointVsRing, type LatLon } from "./geometry";
import { compareNearby, search, topCandidates, type Found } from "./search";
import type { Basis, Confidence, TieBreak } from "./types";

/** A Candidate before serialization. */
export interface Decided {
  outline: Outline;
  basis: Basis;
  confidence: Confidence;
  /** Metres, unrounded; null when there is no query point. */
  distance_m: number | null;
  notes: "range_conflict"[];
}

/**
 * What the side-point tie-break (task 9.1) tells `decide`. Until then every call uses
 * `NO_TIE_BREAK`: no choice, no forced `candidates`, `tie_break` none.
 */
export interface TieBreakOutcome {
  tie_break: TieBreak;
  /** The 14.3 side-point choice: a Candidate that Requirement 15.1 treats as the single containing exact Outline. */
  choice: Found | null;
  /** 14.4: return `candidates`, never `confident`. */
  forceCandidates: boolean;
}

export const NO_TIE_BREAK: TieBreakOutcome = Object.freeze({
  tie_break: "none",
  choice: null,
  forceCandidates: false,
});

export type DecisionStatus = "confident" | "candidates" | "not_placed";

export interface Decision {
  status: DecisionStatus;
  candidates: Decided[];
  /** Number found before the top-4 cut (13.6), plus 1 when a second Candidate was added (15.6). */
  candidate_total: number;
  tie_break: TieBreak;
}

export function toDecided(f: Found, confidence: Confidence): Decided {
  return { outline: f.outline, basis: f.basis, confidence, distance_m: f.distance_m, notes: [] };
}

/** 15.3, 15.4: medium for exact with contains or within_tolerance, low for everything else. */
export function nonConfidentConfidence(f: Found): Confidence {
  return f.outline.quality === "exact" && (f.basis === "contains" || f.basis === "within_tolerance") ? "medium" : "low";
}

/**
 * 15.1, first branch: exactly one Candidate, `exact`, Basis `contains`, and no other Outline of
 * any Quality_Flag within the 13.2/13.3 tolerance of the point. The tolerance check searches
 * the city again instead of trusting that `found` is complete.
 */
function soleContainingExact(cd: CityDataset, p: LatLon, found: readonly Found[], tb: TieBreakOutcome): Found | null {
  if (found.length !== 1 || tb.tie_break === "side_point_conflict") return null;
  const only = found[0];
  if (only.outline.quality !== "exact" || only.basis !== "contains") return null;
  const others = search(cd, p).filter((f) => f.outline !== only.outline);
  return others.length === 0 ? only : null;
}

/** The non-`unresolved` Outline of the city, not in `exclude`, with the smallest boundary distance (15.6). */
export function nearestOther(cd: CityDataset, p: LatLon, exclude: readonly Found[]): Found | null {
  const skip = new Set<Outline>(exclude.map((f) => f.outline));
  let best: Found | null = null;
  for (const o of cd.indexed) {
    if (skip.has(o) || o.quality === "unresolved" || o.geometry === null) continue;
    const cand: Found = { outline: o, basis: "nearby", distance_m: pointVsRing(p, o.geometry.coordinates[0]).distance };
    if (best === null || compareNearby(cand, best) < 0) best = cand;
  }
  return best;
}

/**
 * Decide the Status and the Confidence of every Candidate.
 *
 * - no Candidate found: `not_placed` (15.7);
 * - the side-point choice, or a single `exact` `contains` Candidate with nothing else within
 *   tolerance, and no forced `candidates`: `confident`, one Candidate with `high` (15.1, 15.2, 15.8);
 * - otherwise `candidates` with `medium` or `low` (15.3, 15.4), the first 4 when more were found
 *   (15.5). A single Candidate is padded with the nearest other Outline as `nearby`/`low` (15.6),
 *   or stays alone when the city has no other Outline (15.9).
 */
export function decide(
  cd: CityDataset,
  p: LatLon,
  found: readonly Found[],
  tb: TieBreakOutcome = NO_TIE_BREAK,
): Decision {
  if (found.length === 0) {
    return { status: "not_placed", candidates: [], candidate_total: 0, tie_break: tb.tie_break };
  }

  const sure = tb.forceCandidates ? null : (tb.choice ?? soleContainingExact(cd, p, found, tb));
  if (sure !== null) {
    return {
      status: "confident",
      candidates: [toDecided(sure, "high")],
      candidate_total: found.length,
      tie_break: tb.tie_break,
    };
  }

  const top = topCandidates(found);
  const candidates = top.candidates.map((f) => toDecided(f, nonConfidentConfidence(f)));
  let total = top.candidate_total;
  if (found.length === 1) {
    const other = nearestOther(cd, p, found);
    if (other !== null) {
      candidates.push(toDecided(other, "low"));
      total += 1;
    }
  }
  return { status: "candidates", candidates, candidate_total: total, tie_break: tb.tie_break };
}
