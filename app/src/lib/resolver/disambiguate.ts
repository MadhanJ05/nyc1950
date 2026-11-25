// Multi-match disambiguation.
// Spec: .kiro/specs/district-resolver/design.md section 3.4 (requirements 12.1 to 12.8, 15.1).
//
// A Boston address such as "26 Green St" exists in several neighbourhoods and the Census Geocoder
// returns one match for each. Picking the first match would be a guess, so:
//
// - 12.6  A ZIP in the request drops matches with another ZIP, if at least one match has it.
//         If none has it, nothing is dropped and `zipMissed` is set (12.8).
// - 12.1  The ED set of a match is the set of ED IDs of its Requirement 13 Candidates. When the
//         point has no contains / within_tolerance Candidate, the set is the `nearby` IDs, so that
//         a match whose own district is `unresolved` still differs from a match in another
//         neighbourhood. An empty set differs from every non-empty set.
// - 12.1  Different ED sets (or `zipMissed`): `multi_place` (zero-choice lookup; the reader scans every Place).
// - 12.7  Equal ED sets: the address is unambiguous and `chooseResolved` picks the match to resolve.
//         Only then may the answer be `confident` (15.1).
import { createHash } from "node:crypto";
import type { CityDataset } from "./dataset";
import { nearestOther, nonConfidentConfidence, toDecided, type Decided } from "./decide";
import type { GeocodeMatch } from "./geocoder";
import { compareFound, compareNearby, MAX_CANDIDATES, nearby, search, type Found } from "./search";
import { shapeMultiPlace } from "./shape";
import type { CoveredCity, Match, Place, ResolveResponse } from "./types";

/** 12.3, 12.4: the `matches` list holds at most this many entries. */
export const MAX_MATCHES = 10;

/** A Geocode_Match with the Requirement 13 search results for its point. */
export interface MatchInfo {
  match: GeocodeMatch;
  /** `search(point)`: contains / within_tolerance, ranked per 13.5. */
  searched: Found[];
  /** `nearby(point)`; filled only when `searched` is empty (13.7). */
  near: Found[];
  /** `searched` when it has entries, else `near`. */
  list: Found[];
  /** Sorted ED IDs of `list` (12.1). Empty only when the point has no Candidate at all. */
  edSet: string[];
}

export interface ZipFilterResult {
  matches: GeocodeMatch[];
  /** 12.8: a ZIP was supplied and no match has it. */
  zipMissed: boolean;
}

const zip5 = (z: string): string => z.trim().slice(0, 5);

/**
 * 12.6, 12.8: keep the matches whose first 5 ZIP digits equal the request's. When the request has
 * no ZIP, or no match has that ZIP, every match is kept and `zipMissed` says whether a ZIP was given
 * but matched nothing.
 */
export function zipFilter(matches: readonly GeocodeMatch[], zip: string | null): ZipFilterResult {
  if (zip === null) return { matches: [...matches], zipMissed: false };
  const want = zip5(zip);
  const same = matches.filter((m) => zip5(m.zip) === want);
  if (same.length > 0) return { matches: same, zipMissed: false };
  return { matches: [...matches], zipMissed: true };
}

/** Run the Requirement 13 search for one match and derive its ED set (12.1). */
export function analyseMatch(cd: CityDataset, m: GeocodeMatch): MatchInfo {
  const point = { lat: m.lat, lon: m.lon };
  const searched = search(cd, point);
  const near = searched.length === 0 ? nearby(cd, point) : [];
  const list = searched.length > 0 ? searched : near;
  const edSet = list.map((f) => f.outline.ed).sort();
  return { match: m, searched, near, list, edSet };
}

/** Two matches share an ED set only when both hold exactly the same ED IDs (12.1). */
export function sameEdSet(a: MatchInfo, b: MatchInfo): boolean {
  return a.edSet.length === b.edSet.length && a.edSet.every((ed, i) => ed === b.edSet[i]);
}

/** True when every match has the same ED set (12.7). Zero or one match is trivially unambiguous. */
export function allSameEdSet(infos: readonly MatchInfo[]): boolean {
  return infos.every((i) => sameEdSet(i, infos[0]));
}

/** 12.3: ascending ZIP, then matched address, then latitude (longitude last, for a total order). */
export function compareMatches(a: GeocodeMatch, b: GeocodeMatch): number {
  if (a.zip !== b.zip) return a.zip < b.zip ? -1 : 1;
  if (a.matched !== b.matched) return a.matched < b.matched ? -1 : 1;
  if (a.lat !== b.lat) return a.lat - b.lat;
  return a.lon - b.lon;
}

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** 12.2: `m_` plus the first 10 hex digits of sha1(matched|lat6|lon6). */
export function matchId(m: GeocodeMatch): string {
  const key = `${m.matched}|${round6(m.lat).toFixed(6)}|${round6(m.lon).toFixed(6)}`;
  return "m_" + createHash("sha1").update(key).digest("hex").slice(0, 10);
}

/**
 * 12.2 to 12.4: the `matches` list. Sorted by (zip, matched, lat), at most 10, `match_total` the
 * number that qualified. Ids are stable; a collision (two matches with the same address and point)
 * gets `-2`, `-3`, ... in sorted order, so ids are unique within the response.
 */
export function buildMatchList(matches: readonly GeocodeMatch[]): { matches: Match[]; match_total: number } {
  const sorted = [...matches].sort(compareMatches);
  const seen = new Map<string, number>();
  const list: Match[] = sorted.slice(0, MAX_MATCHES).map((m) => {
    const base = matchId(m);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { id: n === 1 ? base : `${base}-${n}`, matched: m.matched, zip: m.zip, lat: round6(m.lat), lon: round6(m.lon) };
  });
  return { matches: list, match_total: matches.length };
}

/**
 * 12.7: with equal ED sets, resolve with the match whose point is nearest to an Outline of the set
 * (distance 0 for a point inside one). Ties go to the 12.3 order.
 */
export function chooseResolved(infos: readonly MatchInfo[]): MatchInfo {
  const nearest = (i: MatchInfo): number => (i.list.length === 0 ? Infinity : Math.min(...i.list.map((f) => f.distance_m)));
  return [...infos].sort((a, b) => nearest(a) - nearest(b) || compareMatches(a.match, b.match))[0];
}

/** 12.5: every ED found for any match; an ED keeps its best-ranked entry. Ranked per 13.5. */
export function unionFound(infos: readonly MatchInfo[]): Found[] {
  const best = new Map<string, Found>();
  for (const info of infos) {
    for (const f of info.list) {
      const cur = best.get(f.outline.ed);
      if (cur === undefined || compareFound(f, cur) < 0) best.set(f.outline.ed, f);
    }
  }
  return [...best.values()].sort(compareFound);
}

/**
 * 12.5: the at most 4 Candidates to return from the ranked union. The cut first keeps the best
 * Candidate of each match (ranked per 13.5 among those), then fills the free slots from the rest of
 * the union in 13.5 order. A plain cut of the union would let one neighbourhood with several exact
 * districts push every district of another neighbourhood out (bos25 "110 Warren St": three
 * matches, the true district is the only one of the 02135 match, an `approximate` Outline). The
 * result is returned in 13.5 order. `candidate_total` still counts the whole union.
 */
export function selectCandidates(infos: readonly MatchInfo[], union: readonly Found[]): Found[] {
  const byEd = new Map(union.map((f) => [f.outline.ed, f] as const));
  const heads = new Map<string, Found>();
  for (const info of infos) {
    const head = info.list[0];
    if (head !== undefined) heads.set(head.outline.ed, byEd.get(head.outline.ed)!);
  }
  const picked = [...heads.values()].sort(compareFound).slice(0, MAX_CANDIDATES);
  const taken = new Set(picked.map((f) => f.outline.ed));
  for (const f of union) {
    if (picked.length >= MAX_CANDIDATES) break;
    if (!taken.has(f.outline.ed)) {
      picked.push(f);
      taken.add(f.outline.ed);
    }
  }
  return picked.sort(compareFound);
}

/** At most 3 Places and 6 EDs are returned, 2 EDs per Place at most (district-resolver Req 27.2, design 24 intro). */
export const MAX_PLACES = 3;
export const MAX_PLACE_EDS = 2;
export const MAX_MULTI_PLACE_EDS = 6;

/**
 * The `multi_place` response (zero-choice lookup; replaces the former choice status). One Place per geocoder match, in
 * the geocoder's result order; a match whose ED set adds no ED that an earlier Place lacks is not a new Place. Within a
 * Place its ED list is ranked per 13.5 and cut to 2. Candidates are in scan order (Places in order, then the Place's
 * Candidates), at most 6, never re-sorted. A union of one is padded with the nearest other Outline as `nearby`/`low`
 * (15.6). A union of zero stays empty: no district is invented, and the answer is `not_placed`.
 */
export function disambiguationResponse(
  cd: CityDataset,
  city: CoveredCity,
  infos: readonly MatchInfo[],
  zipMissed: boolean,
): ResolveResponse {
  const taken = new Set<string>();
  const candidates: Decided[] = [];
  const places: Place[] = [];
  let placeTotal = 0;
  for (const info of infos) {
    const fresh = info.list.filter((f) => !taken.has(f.outline.ed));
    if (fresh.length === 0) continue;
    placeTotal += 1;
    if (places.length >= MAX_PLACES) continue;
    const mine = fresh.slice(0, Math.min(MAX_PLACE_EDS, MAX_MULTI_PLACE_EDS - candidates.length));
    if (mine.length === 0) continue;
    for (const f of mine) {
      taken.add(f.outline.ed);
      candidates.push(toDecided(f, nonConfidentConfidence(f)));
    }
    places.push({ id: matchId(info.match), label: null, matched: info.match.matched, eds: mine.map((f) => f.outline.ed) });
  }
  let total = unionFound(infos).length;
  if (candidates.length === 1) {
    let other: Found | null = null;
    for (const info of infos) {
      const cand = nearestOther(cd, { lat: info.match.lat, lon: info.match.lon }, unionFound(infos));
      if (cand !== null && (other === null || compareNearby(cand, other) < 0)) other = cand;
    }
    if (other !== null) {
      candidates.push(toDecided(other, "low"));
      places[0]!.eds.push(other.outline.ed);
      total += 1;
    }
  }
  const list = buildMatchList(infos.map((i) => i.match));
  return shapeMultiPlace({
    city,
    candidates,
    candidate_total: total,
    matches: list.matches,
    match_total: list.match_total,
    zipMissed,
    places,
    place_total: placeTotal,
  });
}
