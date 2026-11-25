// Scorer of the Reader_Harness (offline, free). Spec: .kiro/specs/page-reader/design.md, section 14;
// requirements 5.11, 14.1, 14.3, 14.4, 14.5.
//
// A port of the scoring rules of `pipeline/score.py` (`score`, `lookups`) and
// `pipeline/run_households.py` (`score`, `close`, `letters`), run on adapted recordings
// (`adapter.ts`). With the apartment rule off it must reproduce the counts of
// `tests/baselines/reader_python_reference.json` exactly; `tests/reader/scoreParity.test.ts` checks it.
//
// Nothing here calls the network or modifies an input. Only the Reader_Harness imports this file.
//
// Where the port differs from Python on purpose, the difference is named in a comment:
//   - the apartment rule (requirement 5.1) is an option, on by default;
//   - ages are compared as `age_as_written === String(key.age)` (requirement 14.4);
//   - similarity thresholds are compared as exact fractions, not floats (requirement 14.5).

import { carryForward, findLineMatches, houseEqual, interpretPages } from "../../src/lib/reader/match";
import type { AliasIndex, InterpretedPage, PageSlot } from "../../src/lib/reader/match";
import type { CoveredCity, InterpretContext, PageScan, ScanEntry } from "../../src/lib/reader/types";
import type { EvalReading } from "./adapter";

// ---------- exact fractions (requirement 14.5) ----------

/** A measure as correct / scored counts. Ratios are compared by cross-multiplication, never rounded. */
export interface Fraction {
  correct: number;
  scored: number;
}

/**
 * Sign of `a/b - c/d` for non-negative integers, by cross-multiplication (`a*d` against `c*b`).
 * Both denominators must be positive, so a measure with nothing scored is never silently equal to
 * everything: it throws a RangeError instead.
 */
export function compareFractions(x: Fraction, y: Fraction): -1 | 0 | 1 {
  if (!(x.scored > 0) || !(y.scored > 0)) {
    throw new RangeError("compareFractions: a fraction with nothing scored has no ratio");
  }
  const left = x.correct * y.scored;
  const right = y.correct * x.scored;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** True when `x >= floor` as exact fractions. Equality passes (requirement 14.5). */
export function atLeast(x: Fraction, floor: Fraction): boolean {
  return compareFractions(x, floor) >= 0;
}

// ---------- shared string rules ----------

/** `letters()` of run_households.py: lowercase a-z only. */
export function letters(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^a-z]/g, "");
}

/** Python `str.replace` of every occurrence of a fixed string. */
const rep = (s: string, from: string, to: string): string => s.split(from).join(to);

/** `nunit()` of score.py: unit text reduced for comparison ("1st Floor" and "1 Fl" are equal). */
export function nunit(u: string): string {
  let s = u.toLowerCase();
  s = rep(s, "floor", "fl");
  s = rep(s, "first", "1");
  s = rep(s, "second", "2");
  s = rep(s, "third", "3");
  s = s.replace(/(\d)(st|nd|rd|th)\b/g, "$1");
  s = rep(s, "basement", "base");
  s = rep(s, "bsmt", "base");
  s = rep(s, "bas", "base");
  s = rep(s, "basee", "base");
  s = rep(s, "apt", "");
  s = rep(s, "fl", "");
  s = rep(s, "#", "");
  return s.replace(/[^a-z0-9]/g, "");
}

/** `nhouse()` of score.py: only digits, `/` and `½` survive. */
export function nhouse(h: string | null | undefined): string {
  return (h ?? "").replace(/[^0-9/½]/g, "");
}

// ---------- difflib.SequenceMatcher(None, a, b) ----------

/**
 * Number of characters in the matching blocks of Python's `difflib.SequenceMatcher(None, a, b)`
 * (the `M` of `ratio() = 2*M/T`). A direct port of `find_longest_match` and `get_matching_blocks`,
 * with no junk function and with `autojunk` on (it only acts when `b` has 200 or more characters),
 * so that tie-breaking, and therefore `M`, equals Python's. Not symmetric in general: keep the
 * argument order of the Python call (`a` is the model's text, `b` the key's).
 */
export function matchingChars(a: string, b: string): number {
  const b2j = new Map<string, number[]>();
  for (let i = 0; i < b.length; i++) {
    const list = b2j.get(b[i]);
    if (list === undefined) b2j.set(b[i], [i]);
    else list.push(i);
  }
  // autojunk: elements that occur in more than 1% + 1 of a long `b` are not used to find matches.
  const popular = new Set<string>();
  if (b.length >= 200) {
    const ntest = Math.floor(b.length / 100) + 1;
    for (const [ch, idxs] of b2j) {
      if (idxs.length > ntest) popular.add(ch);
    }
    for (const ch of popular) b2j.delete(ch);
  }

  const longest = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      const js = b2j.get(a[i]);
      if (js !== undefined) {
        for (const j of js) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) ?? 0) + 1;
          next.set(j, k);
          if (k > bestsize) {
            besti = i - k + 1;
            bestj = j - k + 1;
            bestsize = k;
          }
        }
      }
      j2len = next;
    }
    // Extend through elements that were left out of b2j (popular ones). With no junk this is
    // the whole of Python's extension step.
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
      bestsize++;
    }
    return [besti, bestj, bestsize];
  };

  let total = 0;
  const queue: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k > 0) {
      total += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return total;
}

/**
 * Close_Match (requirement glossary; `close()` of run_households.py): the letters (a-z, lowercase)
 * are equal, or, for a text of more than 3 letters, `SequenceMatcher.ratio() >= num/den`. The
 * threshold is an exact fraction (Python's `thr` of 0.85, 0.8 or 0.7 is 85/100, 80/100 or 70/100),
 * so no float is compared. `ratio() = 2*M/T` is compared as `2*M*den >= num*T`.
 */
export function closeMatch(a: string, b: string, thr: Fraction = { correct: 85, scored: 100 }): boolean {
  const la = letters(a);
  const lb = letters(b);
  if (la === lb) return true;
  if (la.length <= 3) return false;
  const m = matchingChars(la, lb);
  return 2 * m * thr.scored >= thr.correct * (la.length + lb.length);
}

const THR_NAME: Fraction = { correct: 85, scored: 100 };
const THR_REL: Fraction = { correct: 80, scored: 100 };
const THR_OCC: Fraction = { correct: 70, scored: 100 };

// ---------- answer keys ----------

/** One line of `tests/fixtures/house_numbers_key.json`. `house` is "" for an apartment-only line. */
export interface HouseKeyEntry {
  line: number;
  street: string;
  house: string;
  unit: string;
  alt?: string[];
  exclude?: boolean;
}
/** One sheet of the house-number Answer_Key. */
export interface HouseKeyPage {
  ed: string;
  idx: number;
  entries: HouseKeyEntry[];
}
/** `house_numbers_key.json`: sheet id -> page. */
export type HouseNumbersKey = Record<string, HouseKeyPage>;

/** One person of `tests/fixtures/households_key.json`. A `"?"` field is illegible and not scored. */
export interface HouseholdKeyPerson {
  line: number;
  surname: string;
  given: string;
  relationship: string;
  age: number | string;
  birthplace: string;
  occupation: string;
}
/** `households_key.json`: sheet id -> people. */
export type HouseholdsKey = Record<string, HouseholdKeyPerson[]>;

// ---------- house numbers (score.py `score`) ----------

/** One scoring problem, as the Python error tuples: a missed key line, a wrong house, an extra line. */
export interface ScoreError {
  tag: string;
  line: number;
  kind: "MISSED" | "WRONG_HOUSE" | "EXTRA";
  detail: string;
}

/** Counts of `score.score`, under the same names. */
export interface HouseCounts {
  entries: number;
  missed: number;
  extra: number;
  house_entries: number;
  house_ok: number;
  unit_ok: number;
  apt_only: number;
  apt_only_noinvent: number;
  low_conf: number;
  low_conf_wrong: number;
}

export interface HouseScore {
  counts: HouseCounts;
  errors: ScoreError[];
}

export interface HouseScoreOptions {
  /**
   * Apply the Apartment_Rule (requirement 5.1) to each scan entry before scoring. Default true.
   * Off reproduces `score.py`, which reads the raw `house_number`.
   */
  apartmentRule?: boolean;
  /** Sheets to score, default every sheet of the key. Used for per-page results. */
  tags?: readonly string[];
}

/**
 * The Scan_Entries of each sheet after the runtime interpretation (Unit_Split, then the Apartment_Rule against the
 * carried house number, requirements 5.12 to 5.17), from the same `interpretPages` pass the product uses (design
 * section 19.4). For each ED of the key the sheets become `PageSlot`s (image index = the key's `idx`; a sheet with
 * no scan is `unscanned`), so the carried house number follows the product's rules (reset at a gap or a missing
 * scan). With `interpret` false the raw entries are returned, which is what `score.py` reads.
 */
export function interpretedEntries(
  key: Readonly<Record<string, { ed: string; idx: number }>>,
  scans: Readonly<Record<string, PageScan | undefined>>,
  tags: readonly string[],
  interpret: boolean,
): Record<string, ScanEntry[]> {
  const out: Record<string, ScanEntry[]> = {};
  if (!interpret) {
    for (const t of tags) out[t] = [...(scans[t]?.entries ?? [])];
    return out;
  }
  const sheets = interpretedSheets(key, scans, tags);
  for (const t of tags) out[t] = sheets[t]?.entries ?? [];
  return out;
}

/**
 * The same `interpretPages` pass as `interpretedEntries` (one call per ED, image order, `unscanned` for a sheet with no
 * scan), but it returns each sheet's whole InterpretedPage (entries and the 30 EffectiveLines), and it passes the
 * `InterpretContext` that `ctxOf(ed)` gives for the ED, if any. The NYC_Boston scorer needs the lines to read the
 * Effective_Street and its snap (design 20.3, requirement 14.25). A sheet with no scan has no page (`undefined`).
 * Without `ctxOf`, or when it returns `undefined`, steps 5 and 6 do not run: this is what Chicago and Detroit use.
 */
export function interpretedSheets(
  key: Readonly<Record<string, { ed: string; idx: number }>>,
  scans: Readonly<Record<string, PageScan | undefined>>,
  tags: readonly string[],
  ctxOf?: (ed: string) => InterpretContext | undefined,
): Record<string, InterpretedPage | undefined> {
  const out: Record<string, InterpretedPage | undefined> = {};
  for (const ed of new Set(tags.map((t) => key[t].ed))) {
    const inEd = tags.filter((t) => key[t].ed === ed);
    const slots: PageSlot[] = inEd.map((t): PageSlot => {
      const scan = scans[t];
      return scan === undefined
        ? { state: "unscanned", file: t, image_index: key[t].idx }
        : { state: "scanned", file: t, image_index: key[t].idx, scan };
    });
    for (const page of interpretPages(slots, ctxOf?.(ed))) out[page.file] = page;
  }
  return out;
}

/**
 * House-number scoring on adapted scans (requirement 14.3), the rules of `score.score`:
 * a key line is matched to the scan entry on the same line, or on a line 1 away when that line
 * has no key entry of its own and was not used already. The house-number denominator counts
 * matched, non-excluded key entries that have a written house. Key lines with no scan entry are
 * `missed`. A scan sheet that is absent from `scans` scores as a page with no entries.
 */
export function scoreHouseNumbers(
  key: HouseNumbersKey,
  scans: Readonly<Record<string, PageScan | undefined>>,
  opts: HouseScoreOptions = {},
): HouseScore {
  const rule = opts.apartmentRule ?? true;
  const counts: HouseCounts = {
    entries: 0,
    missed: 0,
    extra: 0,
    house_entries: 0,
    house_ok: 0,
    unit_ok: 0,
    apt_only: 0,
    apt_only_noinvent: 0,
    low_conf: 0,
    low_conf_wrong: 0,
  };
  const errors: ScoreError[] = [];

  const tagList = opts.tags ?? Object.keys(key);
  const interpreted = interpretedEntries(key, scans, tagList, rule);
  for (const tag of tagList) {
    const k = key[tag];
    const ments: ScanEntry[] = interpreted[tag] ?? [];
    const byLine = new Map<number, ScanEntry>();
    for (const m of ments) if (!byLine.has(m.line)) byLine.set(m.line, m);
    const used = new Set<number>();

    for (const e of k.entries) {
      if (e.exclude) continue;
      counts.entries++;
      let m = byLine.get(e.line);
      if (m === undefined) {
        for (const d of [-1, 1]) {
          const mm = byLine.get(e.line + d);
          if (mm !== undefined && !used.has(e.line + d) && !k.entries.some((x) => x.line === e.line + d)) {
            m = mm;
            break;
          }
        }
      }
      if (m === undefined) {
        counts.missed++;
        errors.push({ tag, line: e.line, kind: "MISSED", detail: `house ${JSON.stringify(e.house)} unit ${JSON.stringify(e.unit)}` });
        continue;
      }
      used.add(m.line);
      if (e.house !== "") {
        counts.house_entries++;
        const ok = [e.house, ...(e.alt ?? [])].includes(nhouse(m.house_number));
        if (ok) counts.house_ok++;
        else {
          errors.push({
            tag,
            line: e.line,
            kind: "WRONG_HOUSE",
            detail: `key ${JSON.stringify(e.house)}, read ${JSON.stringify(m.house_number)} ${JSON.stringify(m.unit)}`,
          });
        }
        if (m.confidence === "low") {
          counts.low_conf++;
          if (!ok) counts.low_conf_wrong++;
        }
      } else {
        counts.apt_only++;
        if (nhouse(m.house_number) === "") counts.apt_only_noinvent++;
      }
      if (nunit(m.unit) === nunit(e.unit)) counts.unit_ok++;
    }

    const keyLines = new Set(k.entries.map((e) => e.line));
    for (const m of ments) {
      if (!keyLines.has(m.line) && !used.has(m.line)) {
        counts.extra++;
        errors.push({ tag, line: m.line, kind: "EXTRA", detail: `read ${JSON.stringify(m.house_number)} ${JSON.stringify(m.unit)}` });
      }
    }
  }
  return { counts, errors };
}

// ---------- lookup pairs (score.py `lookups`, requirement 5.11) ----------

/** The fields of `score.lookups`, plus the integer counts behind `pair_recall`. */
export interface LookupScore {
  addresses: number;
  all_pages_found: number;
  some_page_found: number;
  /** `round(found / key_pairs, 3)`, as Python. */
  pair_recall: number;
  spurious_pairs: number;
  wrong_pages: number;
  /** |K & M|: (ED, house, page) pairs of the key that were found. */
  found: number;
  /** |K|: (ED, house, page) pairs of the key. */
  key_pairs: number;
}

type Pair = readonly [ed: string, house: string, page: string];
const pairId = (p: Pair): string => `${p[0]}\t${p[1]}\t${p[2]}`;

/** Key pairs K of `lookups()`: carry-forward of house numbers over apartment-only key lines, per ED. */
function keyPairs(key: HouseNumbersKey, tags: readonly string[]): Pair[] {
  return pairsOf(key, tags, (t) =>
    key[t].entries.filter((e) => !e.exclude).map((e): [number, string] => [e.line, e.house]),
  );
}

/**
 * `pairs()` of `lookups()`. For each ED (sorted), for each of its sheets in key order (`idx`),
 * for each entry by line: the house is the entry's own, or the last written one. Like Python, the
 * carried house is not reset at a gap in `idx`.
 */
function pairsOf(
  key: HouseNumbersKey,
  tags: readonly string[],
  entriesOf: (tag: string) => Array<[line: number, house: string]>,
): Pair[] {
  const out = new Map<string, Pair>();
  const eds = [...new Set(tags.map((t) => key[t].ed))].sort();
  for (const ed of eds) {
    let last: string | null = null;
    const inEd = tags.filter((t) => key[t].ed === ed).sort((a, b) => key[a].idx - key[b].idx);
    for (const t of inEd) {
      for (const [, house] of [...entriesOf(t)].sort((x, y) => x[0] - y[0])) {
        const h = house !== "" ? house : last;
        if (house !== "") last = house;
        if (h !== null && h !== "") {
          const p: Pair = [ed, h, t];
          out.set(pairId(p), p);
        }
      }
    }
  }
  return [...out.values()];
}

/** Everything `lookups()` computes from the key pairs K and the model pairs M. */
function summarizePairs(K: readonly Pair[], M: readonly Pair[]): LookupScore {
  const kSet = new Set(K.map(pairId));
  const mSet = new Set(M.map(pairId));
  const houses = new Map<string, Set<string>>(); // "ed\thouse" -> pages of the key
  const mh = new Map<string, Set<string>>(); // "ed\thouse" -> pages of the model
  const add = (m: Map<string, Set<string>>, p: Pair): void => {
    const id = `${p[0]}\t${p[1]}`;
    const s = m.get(id);
    if (s === undefined) m.set(id, new Set([p[2]]));
    else s.add(p[2]);
  };
  for (const p of K) add(houses, p);
  for (const p of M) add(mh, p);

  let all = 0;
  let some = 0;
  for (const [id, pages] of houses) {
    const got = mh.get(id) ?? new Set<string>();
    if ([...pages].every((p) => got.has(p))) all++;
    if ([...pages].some((p) => got.has(p))) some++;
  }
  let wrong = 0;
  for (const [id, pages] of mh) {
    const want = houses.get(id) ?? new Set<string>();
    for (const p of pages) if (!want.has(p)) wrong++;
  }
  let found = 0;
  for (const id of kSet) if (mSet.has(id)) found++;
  let spurious = 0;
  for (const id of mSet) if (!kSet.has(id)) spurious++;
  return {
    addresses: houses.size,
    all_pages_found: all,
    some_page_found: some,
    pair_recall: kSet.size === 0 ? 0 : Math.round((found / kSet.size) * 1000) / 1000,
    spurious_pairs: spurious,
    wrong_pages: wrong,
    found,
    key_pairs: kSet.size,
  };
}

export interface LookupOptions {
  /** Apply the Apartment_Rule to scan entries first (requirement 5.1). Default true. */
  apartmentRule?: boolean;
  /** Sheets to score, default every sheet of the key that has a scan. */
  tags?: readonly string[];
}

/**
 * `score.lookups` ported as written: model pairs are built from the scan entries with the same
 * carry-forward of house numbers as the key (no reset at a gap, no street check). With
 * `apartmentRule: false` it must equal the Python figures exactly. With it on, entries whose house
 * number is an apartment no longer count as house numbers.
 */
export function scoreLookupsPython(
  key: HouseNumbersKey,
  scans: Readonly<Record<string, PageScan | undefined>>,
  opts: LookupOptions = {},
): LookupScore {
  const rule = opts.apartmentRule ?? true;
  const tags = opts.tags ?? Object.keys(key).filter((t) => scans[t] !== undefined);
  const K = keyPairs(key, tags);
  const interpreted = interpretedEntries(key, scans, tags, rule);
  const M = pairsOf(key, tags, (t) =>
    (interpreted[t] ?? []).map((e): [number, string] => [e.line, nhouse(e.house_number)]),
  );
  return summarizePairs(K, M);
}

/** Which street the runtime lookup asks for. */
export type LookupStreet =
  /**
   * The street the key gives for that house (carried over lines with no street). A scan that
   * misreads the street ("Letchel" for "Fletcher") then gives no match, as the product would:
   * a written street that does not match is no match (requirement 5.6). Stricter than Python.
   */
  | "key"
  /**
   * Each street the carry-forward put on a line whose house equals the requested house. The street
   * check is then always satisfied, so the count measures the house-number pairs found through
   * `carryForward` and `findLineMatches` (runs, segments, page continuation), the quantity that
   * `score.lookups` measures and that requirement 5.11 compares. This is the default.
   */
  | "carried";

export interface RuntimeLookupOptions {
  tags?: readonly string[];
  aliases?: AliasIndex;
  city?: CoveredCity;
  street?: LookupStreet;
}

/**
 * The product path (requirement 5.11): for each ED of the key, the sheets become `PageSlot`s
 * (image index = the key's `idx`; a sheet without a scan is `unscanned`), `carryForward` yields the
 * effective lines (apartment rule always on), and `findLineMatches` runs once per distinct written
 * key house and street (see `LookupStreet`). Each segment of each match is one found
 * (ED, house, page) pair. The key's pairs K are the same as in `scoreLookupsPython`, so `found` is
 * comparable with the Python `|K & M|`. The city only selects Alias_Table entries, and none are
 * loaded here, so any covered city gives the same result.
 */
export function scoreLookupsRuntime(
  key: HouseNumbersKey,
  scans: Readonly<Record<string, PageScan | undefined>>,
  opts: RuntimeLookupOptions = {},
): LookupScore {
  const tags = opts.tags ?? Object.keys(key).filter((t) => scans[t] !== undefined);
  const city: CoveredCity = opts.city ?? "boston";
  const mode: LookupStreet = opts.street ?? "carried";
  const K = keyPairs(key, tags);
  const M = new Map<string, Pair>();

  const eds = [...new Set(tags.map((t) => key[t].ed))].sort();
  for (const ed of eds) {
    const inEd = tags.filter((t) => key[t].ed === ed).sort((a, b) => key[a].idx - key[b].idx);
    const slots: PageSlot[] = inEd.map((t): PageSlot => {
      const scan = scans[t];
      return scan === undefined
        ? { state: "unscanned", file: t, image_index: key[t].idx }
        : { state: "scanned", file: t, image_index: key[t].idx, scan };
    });
    const pages = carryForward(slots);

    // The requested (house, street) pairs. A key line with an empty street (the enumerator wrote
    // none) is on the last street the key names, carried over the ED in sheet and line order.
    const requests = new Map<string, { house: string; street: string }>();
    let keyStreet = "";
    for (const t of inEd) {
      for (const e of [...key[t].entries].sort((x, y) => x.line - y.line)) {
        if (e.street !== "") keyStreet = e.street;
        if (e.exclude || e.house === "") continue;
        if (mode === "key") {
          if (keyStreet !== "") requests.set(`${e.house}\t${keyStreet}`, { house: e.house, street: keyStreet });
        } else {
          for (const page of pages) {
            for (const l of page.lines) {
              if (l.street.trim() !== "" && houseEqual(l.house, e.house)) {
                requests.set(`${e.house}\t${l.street}`, { house: e.house, street: l.street });
              }
            }
          }
        }
      }
    }
    for (const r of requests.values()) {
      const matches = findLineMatches(ed, pages, { house_number: r.house, street: r.street, city }, opts.aliases);
      for (const m of matches) {
        for (const seg of m.segments) {
          const p: Pair = [ed, r.house, seg.file];
          M.set(pairId(p), p);
        }
      }
    }
  }
  return summarizePairs(K, [...M.values()]);
}

// ---------- households (run_households.py `score`) ----------

export const HOUSEHOLD_FIELDS = [
  "surname_exact",
  "surname_close",
  "given_close",
  "relationship",
  "age",
  "birthplace",
  "occupation",
] as const;
export type HouseholdField = (typeof HOUSEHOLD_FIELDS)[number];

export interface HouseholdError {
  tag: string;
  line: number;
  /** A field name, or MISSED for a key person with no Person_Record on that line. */
  field: HouseholdField | "MISSED";
  detail: string;
}

export interface HouseholdScore {
  fields: Record<HouseholdField, Fraction>;
  errors: HouseholdError[];
  missed_persons: number;
}

export interface HouseholdScoreOptions {
  /** Sheets to score, default every sheet of the key. Used for per-page results. */
  tags?: readonly string[];
}

/**
 * Household scoring on adapted readings (requirement 14.4), the rules of `run_households.score`.
 * People are matched by line. A key person with no Person_Record on that line counts wrong in
 * every field (scored +1, correct +0), even for a field the key marks `"?"`. Key fields marked `"?"`
 * are skipped for a person who was read; an empty key occupation is skipped too. Birthplace is
 * always scored and compares the first 5 letters. Relationship is correct when the key's letters
 * are contained in the read letters, or the two are a Close_Match at 0.8. Occupation uses 0.7,
 * names 0.85. Age is correct when `age_as_written` equals the decimal string of the key age
 * (not `p["age"] == k["age"]` as in Python; the adapter writes `String(age)`).
 *
 * Throws an Error naming the sheet when `readings` has no reading for a key sheet: a missing
 * recording is a failure, not a score (requirement 14.12). With several persons on one line, the
 * last wins, as in Python; parsed readings have one per line.
 */
export function scoreHouseholds(
  hkey: HouseholdsKey,
  readings: Readonly<Record<string, Pick<EvalReading, "persons"> | undefined>>,
  opts: HouseholdScoreOptions = {},
): HouseholdScore {
  const fields = Object.fromEntries(HOUSEHOLD_FIELDS.map((f) => [f, { correct: 0, scored: 0 }])) as Record<
    HouseholdField,
    Fraction
  >;
  const errors: HouseholdError[] = [];
  let missed = 0;

  for (const tag of opts.tags ?? Object.keys(hkey)) {
    const reading = readings[tag];
    if (reading === undefined) throw new Error(`scoreHouseholds: no reading for sheet ${tag}`);
    const got = new Map(reading.persons.map((p) => [p.line, p] as const));
    for (const k of hkey[tag]) {
      const p = got.get(k.line);
      const chk = (field: HouseholdField, ok: boolean, shown: string): void => {
        fields[field].scored++;
        if (ok) fields[field].correct++;
        else errors.push({ tag, line: k.line, field, detail: shown });
      };
      if (p === undefined) {
        errors.push({ tag, line: k.line, field: "MISSED", detail: k.surname });
        missed++;
        for (const f of HOUSEHOLD_FIELDS) fields[f].scored++;
        continue;
      }
      if (k.surname !== "?") {
        const shown = `${k.surname} -> ${p.surname}`;
        chk("surname_exact", letters(p.surname) === letters(k.surname), shown);
        chk("surname_close", closeMatch(p.surname, k.surname, THR_NAME), shown);
      }
      if (k.given !== "?") {
        chk("given_close", closeMatch(p.given_name, k.given, THR_NAME), `${k.given} -> ${p.given_name}`);
      }
      if (k.relationship !== "?") {
        chk(
          "relationship",
          letters(p.relationship).includes(letters(k.relationship)) || closeMatch(p.relationship, k.relationship, THR_REL),
          `${k.relationship} -> ${p.relationship}`,
        );
      }
      if (k.age !== "?") {
        chk("age", p.age_as_written === String(k.age), `${k.age} -> ${p.age_as_written}`);
      }
      chk("birthplace", letters(p.birthplace).slice(0, 5) === letters(k.birthplace).slice(0, 5), `${k.birthplace} -> ${p.birthplace}`);
      if (k.occupation !== "" && k.occupation !== "?") {
        chk("occupation", closeMatch(p.occupation, k.occupation, THR_OCC), `${k.occupation} -> ${p.occupation}`);
      }
    }
  }
  return { fields, errors, missed_persons: missed };
}
