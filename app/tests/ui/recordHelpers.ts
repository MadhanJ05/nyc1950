// Builders of reader result pieces for the record helper tests (experience spec task 3.7).
// Hand-made: no recorded data and no network. Named recordHelpers.ts so that vitest does not run it as a test.
import type { Evidence, PageHeader, PersonOut, PersonRecord, SegmentOut } from "../../src/lib/reader/types";

export function personRecord(line: number, over: Partial<PersonRecord> = {}): PersonRecord {
  return {
    line,
    surname: "Prostak",
    given_name: "John",
    surname_from_ditto: false,
    relationship: "Head",
    sex: "M",
    age_as_written: "45",
    birthplace: "Poland",
    occupation: "General helper",
    industry: "restaurant",
    legibility: "clear",
    ...over,
  };
}

export function evidence(line: number, over: Partial<Evidence> = {}): Evidence {
  return {
    ed: "31-533",
    file: "43290879-New_York-009353-0008.jpg",
    image_url: "https://example.invalid/page.jpg",
    image_index: 9,
    line,
    line_crop_url: `/api/reader/line/31-533/43290879-New_York-009353-0008.jpg/${line}?g=1`,
    line_box_pct: { x: 0, y: 10, w: 100, h: 3 },
    geometry_source: "detected",
    ...over,
  };
}

export function personOut(line: number, over: { person?: Partial<PersonRecord>; evidence?: Partial<Evidence> } = {}): PersonOut {
  return { person: personRecord(line, over.person), evidence: evidence(line, over.evidence) };
}

export function header(sheet: string | null, over: Partial<PageHeader> = {}): PageHeader {
  return { v: 1, date_started: "April 27, 1950", sheet_number: sheet, enumerator_name: "Sidney Kluger", ...over };
}

export function segment(over: Partial<SegmentOut> = {}): SegmentOut {
  return {
    file: "43290879-New_York-009353-0008.jpg",
    image_index: 9,
    first_line: 1,
    last_line: 10,
    ed: "31-533",
    status: "read",
    persons: [],
    suppressed_lines: [],
    header: header("7"),
    header_crop_url: "/api/reader/header/31-533/43290879-New_York-009353-0008.jpg",
    units: [],
    geometry_source: "detected",
    ...over,
  };
}
