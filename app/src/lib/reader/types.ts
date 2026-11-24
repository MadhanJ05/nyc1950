// Shared types of the page reader.
// Spec: .kiro/specs/page-reader/design.md, "Data Models" (and section 9 for Evidence).
//
// PersonRecord is the only person shape. It has exactly the 11 Person_Record fields.

import type { CoveredCity } from "../resolver/types";
import type { StreetKey } from "../resolver/streetKey";

export type { CoveredCity, StreetKey };

// ---------- requests ----------
export interface LookupRequest {
  house_number: string;
  street: string;
  city: CoveredCity;
  eds: string[];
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
export interface EffectiveLine {
  line: number;
  house: string;
  street: string;
  written: boolean;
  confidence: "high" | "low" | null;
}

export interface LineSegment {
  file: string;
  image_index: number;
  first_line: number;
  last_line: number;
}
export interface LineMatch {
  ed: string;
  match_strength: "exact" | "street_unconfirmed";
  low_confidence: boolean;
  house_number: string;
  /** Effective_Address street of the first line. */
  street_as_written: string;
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

// ---------- evidence ----------
export interface Evidence {
  ed: string;
  file: string;
  image_url: string;
  image_index: number;
  line: number;
  /** /api/reader/line/<ed>/<file>/<line> */
  line_crop_url: string;
  /** For the full-page zoom outline. */
  line_box_pct: { x: number; y: number; w: number; h: number };
}

// ---------- progress and results ----------
export type LookupOutcome =
  | "found"
  | "found_unconfirmed"
  | "budget_exhausted"
  | "incomplete"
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
}
export interface MatchOut extends Omit<LineMatch, "segments"> {
  street_note?: "street not legible on the page";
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
