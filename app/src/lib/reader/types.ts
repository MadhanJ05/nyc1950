// Shared types of the page reader.
// Spec: .kiro/specs/page-reader/design.md, "Data Models" (and section 9 for Evidence).
//
// PersonRecord is the only person shape. It has exactly the 11 Person_Record fields.

import type { CoveredCity } from "../resolver/types";
import type { StreetKey } from "../resolver/streetKey";
import type { AliasIndex } from "./match";
import type { PageGeometry } from "./lineGeometry";
import type { KnownStreetSet } from "./streets";

export type { CoveredCity, StreetKey };

// ---------- requests ----------
export interface LookupRequest {
  house_number: string;
  street: string;
  city: CoveredCity;
  eds: string[];
  /** Place_ID of each ED, same length and order as `eds`, `null` when none (design 24.9). Absent: no Place. */
  places?: (string | null)[];
}
/** File names, 1..16, all pages of the lookup's current ED. */
export interface ScanRequest {
  lookup_id: string;
  pages: string[];
}
/** File names, 1..4, all in the read plan. */
export interface ReadRequest {
  lookup_id: string;
  pages: string[];
}

// ---------- scan ----------
export interface ScanEntry {
  line: number;
  house_number: string;
  unit: string;
  street: string;
  confidence: "high" | "low";
}
/** Sorted by line, lines 1..30 unique. */
export interface PageScan {
  v: 1;
  entries: ScanEntry[];
}
export type PageState = "scanned" | "fetch_failed" | "scan_failed" | "unscanned";
/** Where an Effective_Street came from (requirement 21). */
export type StreetBasis = "written" | "carried" | "inherited" | "none";
export interface EffectiveLine {
  line: number;
  house: string;
  /** Effective_Street: written, carried or inherited. Used for matching only. */
  street: string;
  written: boolean;
  confidence: "high" | "low" | null;
  /** Written_Street: the line's own Scan_Entry street exactly as stored, or "". */
  written_street: string;
  street_basis: StreetBasis;
  /** "" when no snap applied; set by Street_Snap (requirement 22) and nowhere else. Never replaces `street` or `written_street`. */
  street_snapped_to: string;
}
/**
 * What steps 5 and 6 of the interpretation need (design 19.3): the city, the Alias_Table and the Known_Street_Set of
 * the Page's ED (null when it could not be loaded). Without a context only steps 1 to 4 run.
 */
export interface InterpretContext {
  city: CoveredCity;
  aliases: AliasIndex;
  known: KnownStreetSet | null;
}

export interface LineSegment {
  file: string;
  image_index: number;
  first_line: number;
  last_line: number;
}
/** Match_Strength (glossary, requirement 22.5): `street_snapped` is a possible match through Street_Snap. */
export type MatchStrength = "exact" | "street_snapped" | "street_unconfirmed";
export interface LineMatch {
  ed: string;
  match_strength: MatchStrength;
  low_confidence: boolean;
  house_number: string;
  /**
   * The distinct non-empty Written_Streets of the run's lines (exact string equality), exactly as stored, in line
   * order; [] when no line has one (Req 21.7). The only street text the UI may show as written.
   */
  written_streets: string[];
  /**
   * `written` when every line is `written`, else `inherited` when any line is, else `carried`. `none` (design 19.6;
   * not one of the three values of Req 21.7) for a run with no street at all, i.e. a `street_unconfirmed` run.
   */
  street_basis: StreetBasis;
  /** The first non-empty `street_snapped_to` of the run's lines, or "". Never replaces a Written_Street (Req 22.4). */
  street_snapped_to: string;
  /** One per Page, in image order. */
  segments: LineSegment[];
}

// ---------- read ----------
/** Runtime values. The offline harness adds "unknown" in its own types. */
export type Legibility = "clear" | "unclear" | "illegible";
/** Exactly these 11 fields. */
export interface PersonRecord {
  line: number;
  surname: string;
  given_name: string;
  surname_from_ditto: boolean;
  relationship: string;
  sex: string;
  age_as_written: string;
  birthplace: string;
  occupation: string;
  industry: string;
  legibility: Legibility;
}
export interface HouseholdReading {
  v: 1;
  persons: PersonRecord[];
}

// ---------- page header ----------
/**
 * The printed header of a matched Page, read once per Page (Req 18). Exactly three fields, each the string as
 * written on the page or null. No other header field exists.
 */
export interface PageHeader {
  v: 1;
  date_started: string | null;
  sheet_number: string | null;
  enumerator_name: string | null;
}

// ---------- page geometry ----------
// Defined in lineGeometry.ts (the only home of the line positions); re-exported so callers import types from here.
// It holds fractions of the page and no person data (Req 19.11).
export type { LineBand, PageGeometry } from "./lineGeometry";

// ---------- evidence ----------
export interface Evidence {
  ed: string;
  file: string;
  image_url: string;
  image_index: number;
  line: number;
  /** /api/reader/line/<ed>/<file>/<line>?g=<Geometry_Version> */
  line_crop_url: string;
  /** The Line_Band of the line as percentages of the page, for the full-page zoom outline (Req 19.10). */
  line_box_pct: { x: number; y: number; w: number; h: number };
  /** Of the Page_Geometry that gave `line_box_pct`; `calibrated` means the position is an estimate (Req 19.10, 19.12). */
  geometry_source: "detected" | "calibrated";
}

// ---------- progress and results ----------
export type LookupOutcome =
  | "found"
  | "found_unconfirmed"
  | "budget_exhausted"
  | "partial"
  | "not_found";
export type LineStatus =
  | "read"
  | "no_persons"
  | "not_read"
  | "suppressed"
  | "read_failed"
  | "pending";
export type Notice = "budget_exhausted" | "cap_pages" | "cap_calls" | "reader_unavailable" | "header_failed";

export interface EdProgress {
  ed: string;
  page_total: number;
  scanned: number;
  complete: boolean;
  failed: { file: string; status: "fetch_failed" | "scan_failed" }[];
}
export interface Progress {
  eds: EdProgress[];
  matches_found: number;
  current_ed: string | null;
  finished: boolean;
}

export interface LookupStarted {
  lookup_id: string;
  /** Pages of all candidate EDs (Req 23.6). */
  total_pages: number;
  /** The effective page cap of this Lookup (Req 23.6). */
  page_cap: number;
  eds: { ed: string; page_count: number; pages: string[] }[];
  next: { ed: string; pages: string[] } | null;
}
export interface ScanResponse {
  lookup_id: string;
  progress: Progress;
  next: { ed: string; pages: string[] } | null;
  notices: Notice[];
  /** Present when finished with matches. */
  read_plan?: string[];
  /** Present when finished. */
  result?: LookupResult;
}
export interface ReadResponse {
  lookup_id: string;
  remaining: string[];
  notices: Notice[];
  result: LookupResult;
}

export interface PersonOut {
  person: PersonRecord;
  evidence: Evidence;
}
export interface SegmentOut extends LineSegment {
  ed: string;
  status: LineStatus;
  persons: PersonOut[];
  /** Line numbers only. */
  suppressed_lines: number[];
  /** The Page's header, repeated on each segment of the Page. Null when not read, failed or not a read-plan Page. */
  header: PageHeader | null;
  /** /api/reader/header/<ed>/<file> */
  header_crop_url: string;
  /**
   * Additive (experience Req 9.1, 9.5): one entry per line of the segment with a non-empty Written_Unit (the `unit` of the
   * line's Scan_Entry after the Unit_Split and the Apartment_Rule, exactly as stored), in line order. No entry for a
   * suppressed line. Empty when no line has a unit.
   */
  units: { line: number; unit: string }[];
  /**
   * Additive (experience Req 9.2): the Geometry_Source of the Page_Geometry of the segment's Page, or null when the Page has
   * no Page_Geometry in the cache (or the Page is not in the read plan, so none was loaded).
   */
  geometry_source: PageGeometry["source"] | null;
  /**
   * Additive (nyc-map Req 1.2, 1.4): the lines the Page's Household_Reading covered, first to last inclusive, or null
   * when the segment has no usable reading (`not_read`, `pending`, `read_failed`). A live reading covers the
   * Household_Crop, lines 1 to 30; a Fixture_Mode Household_Fixture covers the lines it declares it transcribed.
   * Absent on payloads built before the field existed: the UI then derives the coverage from the Line_Status.
   */
  covered_lines?: CoveredLines | null;
}
/** First and last line of a Household_Reading's coverage, inclusive, 1 <= first <= last <= 30. */
export type CoveredLines = [number, number];
export type StreetNote = "street not legible on the page" | "street read differently, matched to the nearest known street";
export interface MatchOut extends Omit<LineMatch, "segments"> {
  /** Req 9.4: set for `street_unconfirmed` and `street_snapped` matches, never for `exact`. */
  street_note?: StreetNote;
  segments: SegmentOut[];
}
export interface LookupResult {
  outcome: LookupOutcome;
  message: string;
  candidate_eds: string[];
  matches: MatchOut[];
  unchecked_pages: {
    ed: string;
    file: string;
    status: "fetch_failed" | "scan_failed" | "unscanned";
  }[];
  /** Present whenever matches.length > 0. */
  report_link?: string;
  /** Present with `not_found`, `partial` and `budget_exhausted` (Req 27.1). */
  search_report?: SearchReport;
}

// ---------- search report (zero-choice lookup, design 24.6) ----------
export type UnreadCause = "fetch_failed" | "scan_failed" | "cap_pages" | "cap_calls" | "daily_budget";
export const UNREAD_CAUSES: readonly UnreadCause[] = ["fetch_failed", "scan_failed", "cap_pages", "cap_calls", "daily_budget"];
export type AbsenceCode =
  | "street_not_on_pages"
  | "number_gap"
  | "above_highest_number"
  | "below_lowest_number"
  | "blank_address_lines";
export const NEARBY_LABEL = "nearby number, not the address you asked for" as const;
export interface NearbyHousehold {
  relation: "variant" | "below" | "above";
  house_number_as_written: string;
  numeric_distance: number;
  same_parity: boolean;
  ed: string;
  file: string;
  first_line: number;
  last_line: number;
  written_streets: string[];
  street_snapped_to: string;
  line_status: LineStatus;
  persons: PersonOut[];
  /** One per line, Line_Crop URL unless the line is suppressed (lines of a suppressed line are left out). */
  line_evidence: Evidence[];
  suppressed_lines: number[];
  header: PageHeader | null;
  /** The lines the Page's Household_Reading covered (see `SegmentOut.covered_lines`). */
  covered_lines?: CoveredLines | null;
  /** Other runs of this number that start at a line where it is written (nyc-map Req 2.1). */
  also_on: { ed: string; file: string; image_index: number; first_line: number }[];
  label: typeof NEARBY_LABEL;
}
export interface SearchReport {
  house_number: string;
  street: string;
  districts: {
    ed: string;
    place_id: string | null;
    total_pages: number;
    pages_read: number;
    unread: { file: string; cause: UnreadCause }[];
  }[];
  pages_read: number;
  total_pages: number;
  stop: null | "cap_pages" | "cap_calls" | "daily_budget";
  unread_by_cause: Record<UnreadCause, number>;
  nearby: NearbyHousehold[];
  reasons: { code: AbsenceCode; evidence: Record<string, unknown> }[];
  retry: "none" | "same_search";
  message: string;
}

// ---------- store ----------
export interface LookupRecord {
  v: 1;
  id: string;
  created_ms: number;
  request: LookupRequest;
  street_key: StreetKey;
  eds: { ed: string; pages: { file: string; image_index: number }[] }[];
}
