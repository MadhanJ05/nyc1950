// Street_Continuity (requirement 21, design 19.6) and Street_Snap (requirement 22, design 19.7).
// Pure: no I/O, never throws on scan data. `inheritStreets` works on the lines of ONE Page, on a copy of the cached
// scan: it reads only `written_street`, so an inherited street is never collected and never builds on its own result.
// The Street_Similarity port, the Known_Street_Set builder and `snapStreet` are further down. The files that read the
// Street_Name_List and the outline sides are in streetNames.ts.
//
// match.ts and streets.ts import each other, but only inside function bodies (no value is used while a module loads).

import { format } from "../resolver/streetKey";
import { aliasRelated, houseEqual, keyOf, keysMatch, streetMatch, EMPTY_ALIASES } from "./match";
import type { AliasIndex } from "./match";
import type { CoveredCity, EffectiveLine, InterpretContext, StreetKey } from "./types";

/** One street of a Known_Street_Set. */
export interface KnownStreet {
  /** The spelling to return from a snap: the Street_Name_List spelling when the list has the street, else the side's. */
  name: string;
  /** Street_Key of `name` (after ordinal removal, as `streetMatch` reads it). */
  key: StreetKey;
  /** `format(key)`: lowercase direction, core name and type joined by single spaces. The input of Street_Similarity. */
  text: string;
  /** True when the Street_Name_List marks the street as one that exists in the 1950 outlines only (a UI autocomplete may use it). It never changes a snap. */
  in1950Only: boolean;
}

/**
 * The streets known for one (city, ED): the street names of the ED's outline sides plus the city's Street_Name_List,
 * each reduced to a Street_Key, de-duplicated by `text` and sorted by `text` (design 19.7). Build it with
 * `buildKnownStreetSet`. `null` in an InterpretContext means "not available": no snap happens.
 */
export interface KnownStreetSet {
  city: CoveredCity;
  streets: KnownStreet[];
}

/** A name of the Street_Name_List. */
export interface ListedStreet {
  name: string;
  in1950Only: boolean;
}

const isBlank = (s: string): boolean => s.trim() === "";

// ---------- Street_Similarity: a port of difflib.SequenceMatcher(None, a, b) ----------

type Cps = readonly string[];

/**
 * `difflib.SequenceMatcher.find_longest_match` with no junk function: the longest block of `a[alo:ahi]` and
 * `b[blo:bhi]`, the earliest in `a`, then the earliest in `b` on a tie. `b2j` already lacks the popular elements
 * (autojunk), which only the two extension loops can still match.
 */
function findLongestMatch(
  a: Cps,
  b: Cps,
  b2j: ReadonlyMap<string, readonly number[]>,
  alo: number,
  ahi: number,
  blo: number,
  bhi: number,
): [number, number, number] {
  let besti = alo;
  let bestj = blo;
  let bestsize = 0;
  let j2len = new Map<number, number>();
  for (let i = alo; i < ahi; i++) {
    const newj2len = new Map<number, number>();
    for (const j of b2j.get(a[i]) ?? []) {
      if (j < blo) continue;
      if (j >= bhi) break;
      const k = (j2len.get(j - 1) ?? 0) + 1;
      newj2len.set(j, k);
      if (k > bestsize) {
        besti = i - k + 1;
        bestj = j - k + 1;
        bestsize = k;
      }
    }
    j2len = newj2len;
  }
  // Extend with equal elements, popular ones included (difflib's two non-junk loops; there is no junk here).
  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
    besti--;
    bestj--;
    bestsize++;
  }
  while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
    bestsize++;
  }
  return [besti, bestj, bestsize];
}

/** `b2j` of difflib: element -> ascending indexes in `b`, without the popular elements when `len(b) >= 200`. */
function chainB(b: Cps): Map<string, number[]> {
  const b2j = new Map<string, number[]>();
  b.forEach((elt, i) => {
    const list = b2j.get(elt);
    if (list === undefined) b2j.set(elt, [i]);
    else list.push(i);
  });
  const n = b.length;
  if (n >= 200) {
    const ntest = Math.floor(n / 100) + 1;
    for (const [elt, idxs] of [...b2j]) if (idxs.length > ntest) b2j.delete(elt);
  }
  return b2j;
}

function matchingCharsOf(a: Cps, b: Cps): number {
  const b2j = chainB(b);
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  let total = 0;
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
    const [i, j, k] = findLongestMatch(a, b, b2j, alo, ahi, blo, bhi);
    if (k > 0) {
      total += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return total;
}

/**
 * M of `difflib.SequenceMatcher(None, a, b)`: the number of characters in its matching blocks, found by the
 * longest-matching-block recursion, with difflib's tie-breaking and its `autojunk` rule (a popular element of a `b` of
 * 200 or more characters is not used to seed a block, but still extends one). Characters are code points, as in Python.
 */
export function matchingChars(a: string, b: string): number {
  return matchingCharsOf(Array.from(a), Array.from(b));
}

/**
 * Street_Similarity as exact integers: `m` is `matchingChars(a, b)` and `t = len(a) + len(b)`. The ratio of difflib is
 * `2·m/t` (1 when `t` is 0). Compare with integers, never with a rounded float (design 19.7): `similarity >= 0.88` is
 * `200·m >= 88·t`.
 */
export function similarity(a: string, b: string): { m: number; t: number } {
  const aa = Array.from(a);
  const bb = Array.from(b);
  return { m: matchingCharsOf(aa, bb), t: aa.length + bb.length };
}

/** `difflib`'s `ratio()` from `similarity`: 1.0 for two empty strings. For display and tests only. */
export function similarityRatio(s: { m: number; t: number }): number {
  return s.t === 0 ? 1 : (2 * s.m) / s.t;
}

/**
 * The Street_Snap threshold as a whole percent: a snap needs `similarity >= 0.88`, i.e. `200·m >= SNAP_THRESHOLD_PERCENT·t`.
 * The Suggestion_Builder uses the same constant for its Typo_Name test (experience requirement 3, glossary Typo_Name).
 */
export const SNAP_THRESHOLD_PERCENT = 88;

// ---------- Known_Street_Set ----------

/**
 * Build the Known_Street_Set of a city from the side names of one ED and the city's Street_Name_List (design 19.7).
 * Each name is reduced to a Street_Key with the same function `streetMatch` uses; names that do not normalize or have
 * an empty core are skipped. De-duplicated by `text`: a Street_Name_List spelling wins over a side's, and between two
 * of the same source the smaller `name` wins. Sorted by `text`, so nothing depends on the order of the inputs.
 */
export function buildKnownStreetSet(
  city: CoveredCity,
  sides: readonly string[],
  list: readonly ListedStreet[],
): KnownStreetSet {
  const byText = new Map<string, KnownStreet & { listed: boolean }>();
  const add = (name: string, in1950Only: boolean, listed: boolean): void => {
    const key = keyOf(name);
    if (key === null || key.core === "") return;
    const text = format(key);
    const cur = byText.get(text);
    const better = cur === undefined || (listed && !cur.listed) || (listed === cur.listed && name < cur.name);
    if (better) byText.set(text, { name, key, text, in1950Only, listed });
  };
  for (const s of sides) add(s, false, false);
  for (const l of list) add(l.name, l.in1950Only, true);
  const streets = [...byText.values()]
    .sort((x, y) => (x.text < y.text ? -1 : x.text > y.text ? 1 : 0))
    .map(({ name, key, text, in1950Only }) => ({ name, key, text, in1950Only }));
  return { city, streets };
}

// ---------- Street_Snap ----------

interface Candidate {
  s: KnownStreet;
  m: number;
  t: number;
}

const sameKey = (a: StreetKey, b: StreetKey): boolean => a.dir === b.dir && a.core === b.core && a.type === b.type;

function snapWith(
  effective: string,
  known: KnownStreetSet | null,
  city: CoveredCity,
  aliases: AliasIndex,
  prune: boolean,
): string {
  if (known === null || known.city !== city) return "";
  const ek = keyOf(effective);
  if (ek === null || ek.core === "") return "";

  // Already a Street_Match of a street of the set (with the Alias_Table): no snap.
  for (const s of known.streets) {
    if (keysMatch(ek, s.key) || aliasRelated(ek, s.key, city, aliases)) return "";
  }

  const ea = Array.from(format(ek));
  const cands: Candidate[] = [];
  let bestM = -1;
  let bestT = 1;
  for (const s of known.streets) {
    if (s.key.core === "") continue;
    const bb = Array.from(s.text);
    const t = ea.length + bb.length;
    if (prune && bestM >= 0) {
      // Upper bound of M is min(la, lb). When even that leaves the 0.05 margin to the best so far, the street cannot be
      // the best, tie with it or break its margin, so it is not compared.
      const mu = Math.min(ea.length, bb.length);
      if (40 * (bestM * t - mu * bestT) >= bestT * t) continue;
    }
    const m = matchingCharsOf(ea, bb);
    cands.push({ s, m, t });
    if (bestM < 0 || m * bestT > bestM * t) {
      bestM = m;
      bestT = t;
    }
  }
  if (cands.length === 0) return "";

  // The streets at the highest similarity (M1·T2 = M2·T1). They must all be one street or Alias_Table relatives.
  const tied = cands
    .filter((c) => c.m * bestT === bestM * c.t)
    .sort((x, y) => (x.s.text < y.s.text ? -1 : x.s.text > y.s.text ? 1 : x.s.name < y.s.name ? -1 : x.s.name > y.s.name ? 1 : 0));
  const best = tied[0];
  const related = (c: Candidate): boolean =>
    sameKey(c.s.key, best.s.key) || aliasRelated(c.s.key, best.s.key, city, aliases);
  if (!tied.every(related)) return ""; // a tie never snaps

  const bk = best.s.key;
  if (200 * best.m < SNAP_THRESHOLD_PERCENT * best.t) return "";
  if (ek.core[0] !== bk.core[0]) return "";
  if (/[0-9]/.test(ek.core) || /[0-9]/.test(bk.core)) return "";
  if (ek.dir !== "" && bk.dir !== "" && ek.dir !== bk.dir) return "";
  for (const c of cands) {
    if (related(c)) continue;
    if (40 * (best.m * c.t - c.m * best.t) < best.t * c.t) return "";
  }
  return best.s.name;
}

/**
 * Street_Snap (requirement 22.1 to 22.3, 22.7, 22.12; design 19.7): the name of the street of `known` that
 * `effective` was probably meant to be, or "" when no snap applies. A pure function of its arguments, independent of
 * the order of `known.streets`. All comparisons are exact integers (`200·M >= 88·T`; margin
 * `40·(M1·T2 − M2·T1) >= T1·T2`).
 *
 * "" when: `known` is null or of another city; `effective` is empty or does not normalize; `effective` is already a
 * Street_Match (with the Alias_Table) of a street of the set; the streets at the highest similarity are not one street
 * or Alias_Table relatives; the best similarity is below 0.88; the first letters of the cores differ; a core holds a
 * digit; both have a direction and the directions differ; or an unrelated street is closer than 0.05 to the best.
 * Never changes `effective` and never returns a street outside `known`.
 */
export function snapStreet(
  effective: string,
  known: KnownStreetSet | null,
  city: CoveredCity,
  aliases: AliasIndex = EMPTY_ALIASES,
): string {
  return snapWith(effective, known, city, aliases, true);
}

/** `snapStreet` without the upper-bound pruning: compares `effective` with every street. For tests only. */
export function snapStreetNaive(
  effective: string,
  known: KnownStreetSet | null,
  city: CoveredCity,
  aliases: AliasIndex = EMPTY_ALIASES,
): string {
  return snapWith(effective, known, city, aliases, false);
}

/**
 * Street_Snap on the lines of one Page (requirement 22.1, 22.4; design 19.6 step 6), in place, after Street_Continuity.
 * For each line with a non-empty Effective_Street (`street`), whatever its basis, it stores `snapStreet(street, ...)` in
 * `street_snapped_to` and changes nothing else: `street` and `written_street` are never replaced (requirement 22.4). A
 * line with an empty Effective_Street gets "". When `ctx.known` is null nothing is snapped, so every line keeps "".
 * `memo` caches the result per distinct Effective_Street text; share one map across the Pages of one ED (the Known_Street_Set
 * is that ED's). No I/O, no model call. Returns `lines`.
 */
export function snapLines(
  lines: EffectiveLine[],
  ctx: InterpretContext,
  memo: Map<string, string> = new Map(),
): EffectiveLine[] {
  if (ctx.known === null) return lines;
  for (const line of lines) {
    if (isBlank(line.street)) {
      line.street_snapped_to = "";
      continue;
    }
    let snapped = memo.get(line.street);
    if (snapped === undefined) {
      snapped = snapStreet(line.street, ctx.known, ctx.city, ctx.aliases);
      memo.set(line.street, snapped);
    }
    line.street_snapped_to = snapped;
  }
  return lines;
}

/**
 * Street_Continuity on the lines of one Page (requirement 21.1 to 21.5, 21.11), in place. For each line with a
 * non-empty `house` and an empty `written_street`, it collects the lines of the Page whose house equals it
 * (requirement 5.4) and whose `written_street` is non-empty. When every collected pair is a Street_Match it sets
 * `street` to the `written_street` of the nearest collected line (smallest absolute line difference, the earlier line
 * on a tie), exactly as stored, and `street_basis` to `inherited`. Otherwise the line keeps what Carry_Forward gave it
 * (`carried` or `none`). A line with a Written_Street keeps it (basis `written`); a line with no house is left alone.
 * Returns `lines`.
 */
export function inheritStreets(
  lines: EffectiveLine[],
  ctx: Pick<InterpretContext, "city" | "aliases">,
): EffectiveLine[] {
  const sources = lines.filter((l) => !isBlank(l.written_street));
  if (sources.length === 0) return lines;

  const memo = new Map<string, boolean>();
  const agree = (a: string, b: string): boolean => {
    const k = `${a}\u0000${b}`;
    let v = memo.get(k);
    if (v === undefined) {
      v = streetMatch(a, b, ctx.city, ctx.aliases);
      memo.set(k, v);
      memo.set(`${b}\u0000${a}`, v);
    }
    return v;
  };

  for (const line of lines) {
    if (isBlank(line.house) || !isBlank(line.written_street)) continue;
    const collected = sources.filter((s) => houseEqual(s.house, line.house));
    if (collected.length === 0) continue;

    let consistent = true;
    for (let i = 0; consistent && i < collected.length; i++) {
      for (let j = i + 1; j < collected.length; j++) {
        if (!agree(collected[i].written_street, collected[j].written_street)) {
          consistent = false;
          break;
        }
      }
    }
    if (!consistent) continue;

    let nearest = collected[0];
    for (const c of collected) {
      const dc = Math.abs(c.line - line.line);
      const dn = Math.abs(nearest.line - line.line);
      if (dc < dn || (dc === dn && c.line < nearest.line)) nearest = c;
    }
    line.street = nearest.written_street;
    line.street_basis = "inherited";
  }
  return lines;
}
