// The matcher: unit split, apartment rule, carry-forward, house and street equality, and the search for the
// Line_Matches of one ED. Pure: no I/O, never throws on scan data, reads no environment variable.
// Spec: .kiro/specs/page-reader/design.md section 6; requirements 5.1 to 5.9 (5.10 follows from
// the construction: a line matches only when its carried house equals the requested house).
//
// Nothing here corrects a read value. A street or house number is compared as written; the only
// transformations are the ones the requirements name (apartment rule, ordinal removal, `½` as
// `1/2`, case folding of the letter suffix, the resolver's Street_Normalizer).

import { normalize } from "../resolver/streetKey";
import type { StreetKey } from "../resolver/streetKey";
import { canonicalStreet } from "./validate";
import type {
  CoveredCity,
  EffectiveLine,
  LineMatch,
  LineSegment,
  LookupRequest,
  PageScan,
  ScanEntry,
} from "./types";

// ---------- Alias_Table ----------

/** One non-vanished Alias_Table entry, both names already reduced to Street_Keys. */
export interface AliasPair {
  old: StreetKey;
  new: StreetKey;
}
/** The Alias_Table of data/ref/aliases.json, per Covered_City. Vanished entries add no relation. */
export type AliasIndex = Readonly<Record<CoveredCity, readonly AliasPair[]>>;

/** No aliases. The default of every function that takes an AliasIndex. */
export const EMPTY_ALIASES: AliasIndex = Object.freeze({ manhattan: [], boston: [] });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Street_Key of a street name after ordinal removal (decision D3), or null when invalid. */
const keyOf = (street: string): StreetKey | null => normalize(canonicalStreet(street));

/**
 * Build the AliasIndex from the parsed `data/ref/aliases.json` (format of the district-resolver
 * design, "Alias_Table"). Entries with `"vanished": true` are skipped. Throws an Error that names
 * the city and the `old` name when an entry has no valid `old`, or a `new` that is not a valid
 * street name; the resolver's own loader rejects the same files.
 */
export function buildAliasIndex(raw: unknown): AliasIndex {
  const out: Record<CoveredCity, AliasPair[]> = { manhattan: [], boston: [] };
  if (!isRecord(raw) || !isRecord(raw.cities)) throw new Error("aliases: missing `cities`");
  for (const city of ["manhattan", "boston"] as const) {
    const list = raw.cities[city];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`aliases: city "${city}" is not a list`);
    for (const e of list) {
      if (!isRecord(e)) throw new Error(`aliases: city "${city}" has a non-object entry`);
      const oldName = e.old;
      const oldKey = typeof oldName === "string" ? keyOf(oldName) : null;
      if (oldKey === null) throw new Error(`aliases: city "${city}": invalid old name ${JSON.stringify(oldName)}`);
      if (e.vanished === true) continue;
      const newKey = typeof e.new === "string" ? keyOf(e.new) : null;
      if (newKey === null) throw new Error(`aliases: city "${city}", old "${String(oldName)}": invalid new name`);
      out[city].push({ old: oldKey, new: newKey });
    }
  }
  return out;
}

// ---------- equality ----------

/** Equal direction and core, and equal type or no type on either side. Symmetric. */
function keysMatch(a: StreetKey, b: StreetKey): boolean {
  return a.dir === b.dir && a.core === b.core && (a.type === b.type || a.type === "" || b.type === "");
}

/**
 * Street_Match (requirement 5.4): after ordinal removal on both sides, the Street_Keys have equal
 * direction and core and equal type or no type on either side, or an Alias_Table entry of the city
 * relates them (either way round, under the same rule). An empty or invalid street never matches.
 * Symmetric.
 */
export function streetMatch(
  a: string,
  b: string,
  city: CoveredCity,
  aliases: AliasIndex = EMPTY_ALIASES,
): boolean {
  const ka = keyOf(a);
  const kb = keyOf(b);
  if (ka === null || kb === null || ka.core === "" || kb.core === "") return false;
  if (keysMatch(ka, kb)) return true;
  for (const p of aliases[city] ?? []) {
    if ((keysMatch(p.old, ka) && keysMatch(p.new, kb)) || (keysMatch(p.old, kb) && keysMatch(p.new, ka))) {
      return true;
    }
  }
  return false;
}

/** Digits and `1/2` fraction of a house number (`½` read as `1/2`, every other character removed). */
const houseDigits = (h: string): string => h.replace(/½/g, "1/2").replace(/[^0-9/]/g, "");
/** Trailing letter suffix, lowercased: "12A" and "12 a" give "a"; "12" and "12 1/2" give "". */
const houseSuffix = (h: string): string => (/[0-9/½]\s*([A-Za-z]+)\s*$/.exec(h)?.[1] ?? "").toLowerCase();

/**
 * House-number equality (requirement 5.4): equal digits-and-fraction parts and equal letter
 * suffixes (case-insensitive). A suffix on one side only is not equal. A house number with no
 * digits equals nothing. Reflexive on every string with a digit, and symmetric.
 */
export function houseEqual(a: string, b: string): boolean {
  const da = houseDigits(a);
  const db = houseDigits(b);
  return da !== "" && da === db && houseSuffix(a) === houseSuffix(b);
}

// ---------- unit split and apartment rule ----------

/** Apartment_Floor_Token (glossary): a word that starts with a letter, or 1 to 3 digits plus up to 3 letters. */
const APARTMENT_FLOOR_TOKEN = /^(?:[A-Za-z][A-Za-z0-9./-]*|[0-9]{1,3}[A-Za-z]{0,3})$/;
/** A 2 to 5 digit number, whitespace, then the rest. */
const UNIT_SPLIT = /^([0-9]{2,5})[ \t]+(.+)$/;

/**
 * Unit_Split (requirement 5.12 to 5.14): the model sometimes puts the whole column-2 cell into `unit` ("74 1F": the
 * house number written above the floor) and leaves `house_number` empty. When `house_number` is empty and the trimmed
 * `unit` is a 2 to 5 digit number followed by whitespace and an Apartment_Floor_Token, that number becomes the
 * `house_number` and the rest stays the `unit`. A 1-digit first number ("2 Fl"), 6 or more digits, or no token after
 * the number is not split. `line`, `street` and `confidence` are untouched, and the input is never modified
 * (the cached Page_Scan keeps the raw model values). Idempotent: after a split the house number is not empty.
 */
export function unitSplit(e: ScanEntry): ScanEntry {
  if (e.house_number.trim() !== "") return e;
  const m = UNIT_SPLIT.exec(e.unit.trim());
  if (m === null) return e;
  const firstWord = /^\S+/.exec(m[2])?.[0] ?? "";
  if (!APARTMENT_FLOOR_TOKEN.test(firstWord)) return e;
  return { ...e, house_number: m[1], unit: m[2] };
}

/** Digits of the leading number of a house number: `688` 3, `12A` 2, `12 1/2` 2, "" 0. */
const digitCount = (h: string): number => /^\D*([0-9]+)/.exec(h)?.[1].length ?? 0;

/**
 * Apartment_Rule (requirement 5.15 to 5.17): a `house_number` that is a lone 1 or 2 digit number after trimming is an
 * apartment ONLY WHEN the carried house number (the one in effect from the nearest earlier line) has more digits
 * (`2` after `688`). It then moves to `unit` (ahead of any unit already read) and `house_number` becomes "".
 * Otherwise it stays a house number (Manhattan has real house numbers like 74 and 76): that holds with no carried
 * house number, and with a carried one of the same or fewer digits. Every other entry is returned unchanged.
 */
export function applyApartmentRule(e: ScanEntry, carriedHouse = ""): ScanEntry {
  const hn = e.house_number.trim();
  if (!/^[0-9]{1,2}$/.test(hn)) return e;
  if (digitCount(carriedHouse) <= hn.length) return e;
  return { ...e, house_number: "", unit: e.unit ? `${hn} ${e.unit}` : hn };
}

// ---------- interpretation and carry-forward ----------

/** One Page of an ED as the matcher sees it. Only a `scanned` slot has a Page_Scan. */
export type PageSlot =
  | { state: "scanned"; file: string; image_index: number; scan: PageScan }
  | { state: "fetch_failed" | "scan_failed" | "unscanned"; file: string; image_index: number };

/** The 30 Effective_Address lines of one scanned Page, with the Page's identity. */
export interface EffectivePage {
  file: string;
  image_index: number;
  /** Lines 1..30 in order. */
  lines: EffectiveLine[];
}

/** An EffectivePage plus the Scan_Entries after the Unit_Split and the Apartment_Rule (one per written line). */
export interface InterpretedPage extends EffectivePage {
  entries: ScanEntry[];
}

const LINES_PER_PAGE = 30;

/**
 * The single interpretation pass over the Pages of one ED (requirements 5.1, 5.2, 5.3, 5.12 to 5.17). Slots are taken
 * in image order. The carried (house, street) starts empty and is reset to empty when a slot is not scanned or when
 * its image index is not the previous slot's index plus one. Each scanned Page yields 30 lines. For each entry, in
 * line order:
 *   1. the Unit_Split;
 *   2. the Apartment_Rule against the carried house number (so the decision depends on the earlier lines);
 *   3. an entry whose house number is then non-empty sets the carried house (the line is `written`); an apartment
 *      leaves the carried house unchanged;
 *   4. an entry with a non-empty street sets the carried street.
 * Every line takes the carried house and street, so a line with no entry, or an apartment-only entry, inherits both.
 * Each line records the `confidence` of its own entry (null when it has none). Values are kept exactly as read; the
 * input is never modified. Non-scanned slots produce no output.
 */
export function interpretPages(slots: readonly PageSlot[]): InterpretedPage[] {
  const ordered = [...slots].sort((a, b) => a.image_index - b.image_index);
  const out: InterpretedPage[] = [];
  let house = "";
  let street = "";
  let prevIndex: number | null = null;
  for (const slot of ordered) {
    const gap = prevIndex !== null && slot.image_index !== prevIndex + 1;
    prevIndex = slot.image_index;
    if (slot.state !== "scanned" || gap) {
      house = "";
      street = "";
    }
    if (slot.state !== "scanned") continue;

    const byLine = new Map<number, ScanEntry>();
    for (const raw of slot.scan.entries) {
      if (!byLine.has(raw.line)) byLine.set(raw.line, raw);
    }
    const lines: EffectiveLine[] = [];
    const entries: ScanEntry[] = [];
    for (let line = 1; line <= LINES_PER_PAGE; line++) {
      const raw = byLine.get(line);
      let written = false;
      if (raw !== undefined) {
        const e = applyApartmentRule(unitSplit(raw), house);
        entries.push(e);
        if (e.house_number.trim() !== "") {
          house = e.house_number;
          written = true;
        }
        if (e.street.trim() !== "") street = e.street;
      }
      lines.push({ line, house, street, written, confidence: raw?.confidence ?? null });
    }
    out.push({ file: slot.file, image_index: slot.image_index, lines, entries });
  }
  return out;
}

/** Carry_Forward over the Pages of one ED: the lines of `interpretPages`, without the interpreted entries. */
export function carryForward(slots: readonly PageSlot[]): EffectivePage[] {
  return interpretPages(slots).map(({ entries: _entries, ...page }) => page);
}

// ---------- matching ----------

type Label = "exact" | "street_unconfirmed";

/** The requested address. The city selects the Alias_Table entries. */
export type MatchRequest = Pick<LookupRequest, "house_number" | "street" | "city">;

function labelOf(line: EffectiveLine, req: MatchRequest, aliases: AliasIndex): Label | null {
  if (!houseEqual(line.house, req.house_number)) return null;
  if (line.street.trim() === "") return "street_unconfirmed";
  return streetMatch(line.street, req.street, req.city, aliases) ? "exact" : null;
}

interface OpenRun {
  label: Label;
  house: string;
  street: string;
  low: boolean;
  segments: LineSegment[];
  /** Image index of the Page that holds the run's last line. */
  lastIndex: number;
}

/**
 * Line_Matches of one ED (requirements 5.4 to 5.9). A line is `exact` when its carried house
 * equals the requested house and its carried street is a Street_Match; `street_unconfirmed` when
 * the house is equal and the carried street is empty; otherwise it matches nothing, including a
 * written street that does not match (5.6). A Line_Match is a maximal run of consecutive lines
 * with the same label. A run continues from line 30 of one Page to line 1 of the next only when
 * the next Page's image index follows. Each run lists one segment per Page. `low_confidence` is
 * set when any line of the run has an entry with confidence `low`. Matches are ordered by first
 * image index, then first line. An ED with no matching line gives [].
 *
 * `pages` is the output of `carryForward`; lines are used as given.
 */
export function findLineMatches(
  ed: string,
  pages: readonly EffectivePage[],
  request: MatchRequest,
  aliases: AliasIndex = EMPTY_ALIASES,
): LineMatch[] {
  const ordered = [...pages].sort((a, b) => a.image_index - b.image_index);
  const matches: LineMatch[] = [];
  let run: OpenRun | null = null;

  const close = (): void => {
    if (run === null) return;
    matches.push({
      ed,
      match_strength: run.label,
      low_confidence: run.low,
      house_number: run.house,
      street_as_written: run.street,
      segments: run.segments,
    });
    run = null;
  };

  for (const page of ordered) {
    // A run cannot cross a gap in image indexes.
    if (run !== null && (run as OpenRun).lastIndex + 1 !== page.image_index) close();
    for (const line of page.lines) {
      const label = labelOf(line, request, aliases);
      const open = run as OpenRun | null;
      if (label === null || (open !== null && open.label !== label)) close();
      if (label === null) continue;

      if (run === null) {
        run = {
          label,
          house: line.house,
          street: line.street,
          low: false,
          segments: [],
          lastIndex: page.image_index,
        };
      }
      const r: OpenRun = run;
      if (line.confidence === "low") r.low = true;
      r.lastIndex = page.image_index;
      const seg = r.segments[r.segments.length - 1];
      if (seg !== undefined && seg.file === page.file && seg.last_line + 1 === line.line) {
        seg.last_line = line.line;
      } else {
        r.segments.push({ file: page.file, image_index: page.image_index, first_line: line.line, last_line: line.line });
      }
    }
  }
  close();
  return matches;
}
