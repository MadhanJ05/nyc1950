// The `found` result of ED 31-533 sheet 7 built from the committed Household_Fixture and Header_Fixture, for the
// record component tests (experience task 3.13). Hand-made around the fixtures: no recording, no network.
// Named recordFixture.ts so that vitest does not run it as a test.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LookupResult, MatchOut, PageHeader, PersonRecord, SegmentOut } from "../../src/lib/reader/types";
import { evidence, segment } from "./recordHelpers";

const FIXTURES = join(__dirname, "..", "fixtures", "ui");
export const household = JSON.parse(readFileSync(join(FIXTURES, "household_31-533_7.json"), "utf8")) as { reading: { persons: PersonRecord[] } };
export const headerFx = JSON.parse(readFileSync(join(FIXTURES, "header_31-533_7.json"), "utf8")) as { header: PageHeader };
export const VERSIONS = { g: "geo-test", s: "abcd1234" };

// Persons of the fixture on sheet 7, units as in the design preview.
const UNITS = [
  { line: 1, unit: "1F" },
  { line: 3, unit: "2F" },
  { line: 4, unit: "3F" },
  { line: 6, unit: "4F" },
  { line: 7, unit: "4B" },
  { line: 9, unit: "1B" },
];

export function foundSegment(over: Partial<SegmentOut> = {}): SegmentOut {
  return segment({
    first_line: 1,
    last_line: 14,
    header: headerFx.header,
    units: UNITS,
    suppressed_lines: [12],
    persons: household.reading.persons.map((person) => ({ person: { ...person, sex: "Zq-not-shown" }, evidence: evidence(person.line) })),
    ...over,
  });
}

export function foundResult(seg: SegmentOut = foundSegment(), over: Partial<MatchOut> = {}, outcome: LookupResult["outcome"] = "found"): LookupResult {
  const match: MatchOut = {
    ed: "31-533",
    match_strength: "exact",
    low_confidence: false,
    house_number: "74",
    written_streets: ["E 7th St"],
    street_basis: "written",
    street_snapped_to: "",
    segments: [seg],
    ...over,
  };
  return { outcome, message: "Found.", candidate_eds: ["31-533"], matches: [match], unchecked_pages: [] };
}

