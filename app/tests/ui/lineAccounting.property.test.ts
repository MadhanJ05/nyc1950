// Feature: nyc-map, Property 1: Line_Accounting partitions every shown line exactly once
// Validates: Requirements 1.1, 1.2, 1.6
//
// Subjects: `lineAccounting`, `segmentAccounting`, `nearbyAccounting` and `readingCoverage` (src/lib/ui/lineAccounting.ts),
// driven with generated line ranges, Person_Records on some lines, suppressed lines, persons the record cannot show,
// Line_Status values and Geometry_Source values.
//
//   1a  every line from first to last sits in exactly one of the five categories; no category holds a line outside the
//       range; each category lists its lines in ascending order.
//   1b  the category of each line follows the precedence withheld > person > cannot_show > no_person (covered) > unread,
//       so a line without a Person_Record is a No_Person_Line exactly when the Household_Reading covered it (Req 1.2).
//   1c  no Line_Crop without a Person_Row or a statement: crops are shown only on a `detected` Page, and never for the
//       withheld and cannot_show groups; every line with a crop is a Person_Row or sits under a No_Person/Unread statement.
//   1d  the same holds for generated SegmentOut and NearbyHousehold values through the two wrappers, which take the
//       coverage from an explicit generated `covered_lines` and fall back to `readingCoverage(status)` without one.
//
// Offline and pure: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { LineStatus, NearbyHousehold, SegmentOut } from "../../src/lib/reader/types";
import { NEARBY_LABEL } from "../../src/lib/reader/types";
import {
  LINE_CATEGORIES,
  lineAccounting,
  nearbyAccounting,
  readingCoverage,
  segmentAccounting,
  type Coverage,
  type GeometrySource,
  type LineAccounting,
  type LineAccountingInput,
  type LineCategory,
} from "../../src/lib/ui/lineAccounting";
import { evidence, personOut } from "./recordHelpers";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 1 (lineAccounting.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const STATUSES: readonly LineStatus[] = ["read", "no_persons", "not_read", "suppressed", "read_failed", "pending"];
const GEOMETRY: readonly GeometrySource[] = ["detected", "calibrated", null];

// ---------- generators ----------

/** A line range on a 30-line Page: first 1..30, last first..30 (a single line included). */
const rangeArb = fc
  .integer({ min: 1, max: 30 })
  .chain((first) => fc.integer({ min: first, max: 30 }).map((last) => ({ first, last })));

/** A subset of the range, plus now and then a line just outside it (which must be ignored). */
const linesIn = (first: number, last: number) =>
  fc.uniqueArray(fc.integer({ min: Math.max(1, first - 2), max: Math.min(30, last + 2) }), { maxLength: last - first + 5 });

/** The coverage the helper is given: usually the one of the status, sometimes any span (or none) of the Page. */
const coverageArb = (status: LineStatus): fc.Arbitrary<Coverage> =>
  fc.oneof(
    { weight: 3, arbitrary: fc.constant(readingCoverage(status)) },
    {
      weight: 1,
      arbitrary: fc.option(
        fc
          .integer({ min: 1, max: 30 })
          .chain((a) => fc.integer({ min: a, max: 30 }).map((b) => ({ first: a, last: b }))),
        { nil: null },
      ),
    },
  );

const inputArb: fc.Arbitrary<LineAccountingInput> = rangeArb.chain(({ first, last }) =>
  fc.constantFrom(...STATUSES).chain((status) =>
    fc.record({
      first_line: fc.constant(first),
      last_line: fc.constant(last),
      person_lines: linesIn(first, last),
      suppressed_lines: linesIn(first, last),
      unshown_lines: fc.oneof(
        fc.constant(undefined),
        fc.array(fc.option(fc.integer({ min: first, max: last }), { nil: null, freq: 8 }), { maxLength: 3 }),
      ),
      status: fc.constant(status),
      geometry_source: fc.constantFrom(...GEOMETRY),
      covered: coverageArb(status),
    }),
  ),
);

// ---------- oracle and checks ----------

function expectedCategory(n: number, input: LineAccountingInput): LineCategory {
  const unshown = input.unshown_lines ?? [];
  if (input.suppressed_lines.includes(n)) return "withheld";
  if (input.person_lines.includes(n)) return "person";
  if (unshown.includes(null) || unshown.includes(n)) return "cannot_show";
  const c = input.covered;
  if (c !== null && n >= c.first && n <= c.last) return "no_person";
  return "unread";
}

/** 1a and 1c for any accounting of the lines first..last on a Page of the given Geometry_Source. */
function checkPartition(acc: LineAccounting, first: number, last: number, geometry: GeometrySource): void {
  expect(Object.keys(acc).sort()).toEqual([...LINE_CATEGORIES].sort());
  const seen = new Map<number, LineCategory[]>();
  for (const cat of LINE_CATEGORIES) {
    const { lines } = acc[cat];
    expect(lines).toEqual([...lines].sort((a, b) => a - b));
    for (const n of lines) seen.set(n, [...(seen.get(n) ?? []), cat]);
  }
  for (let n = first; n <= last; n++) expect(seen.get(n)?.length, `line ${n}: ${seen.get(n)}`).toBe(1);
  for (const n of seen.keys()) expect(n >= first && n <= last, `line ${n} outside ${first}..${last}`).toBe(true);

  // 1c: a crop only on a detected Page, only beside a Person_Row or a No_Person/Unread statement.
  expect(acc.withheld.crops).toBe(false);
  expect(acc.cannot_show.crops).toBe(false);
  for (const cat of LINE_CATEGORIES) {
    if (acc[cat].crops) {
      expect(geometry).toBe("detected");
      expect(["person", "no_person", "unread"]).toContain(cat);
    }
  }
}

describe("Property 1: Line_Accounting partitions every shown line exactly once", () => {
  it("lineAccounting: each line in exactly one category, by the precedence, crops only with a row or statement", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const acc = lineAccounting(input);
        checkPartition(acc, input.first_line, input.last_line, input.geometry_source);
        for (let n = input.first_line; n <= input.last_line; n++) {
          expect(acc[expectedCategory(n, input)].lines, `line ${n}`).toContain(n);
        }
        // Person_Rows exist exactly for the person lines that are not withheld.
        for (const n of acc.person.lines) expect(input.person_lines).toContain(n);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("readingCoverage: a Page with a reading covers lines 1-30, any other status covers none", () => {
    for (const s of STATUSES) {
      const c = readingCoverage(s);
      if (s === "read" || s === "no_persons" || s === "suppressed") expect(c).toEqual({ first: 1, last: 30 });
      else expect(c).toBeNull();
    }
  });

  const segmentArb = rangeArb.chain(({ first, last }) =>
    fc.record({
      first: fc.constant(first),
      last: fc.constant(last),
      person_lines: linesIn(first, last),
      suppressed_lines: linesIn(first, last),
      unshown: fc.array(fc.option(fc.integer({ min: first, max: last }), { nil: null, freq: 8 }), { maxLength: 3 }),
      status: fc.constantFrom(...STATUSES),
      geometry_source: fc.constantFrom(...GEOMETRY),
      // The explicit coverage the server sends (absent on an older payload, null with no reading, or any span).
      covered_lines: fc.oneof(
        fc.constant(undefined),
        fc.constant(null),
        fc.integer({ min: 1, max: 30 }).chain((a) => fc.integer({ min: a, max: 30 }).map((b): [number, number] => [a, b])),
      ),
    }),
  );

  /** The coverage a generated payload stands for: its `covered_lines`, or the Line_Status's when it has none. */
  const coverageOf = (g: { covered_lines: [number, number] | null | undefined; status: LineStatus }): Coverage =>
    g.covered_lines === undefined ? readingCoverage(g.status) : g.covered_lines === null ? null : { first: g.covered_lines[0], last: g.covered_lines[1] };

  it("segmentAccounting: a generated Line_Match segment is partitioned exactly once", () => {
    fc.assert(
      fc.property(segmentArb, (g) => {
        const s: Pick<SegmentOut, "first_line" | "last_line" | "persons" | "suppressed_lines" | "status" | "geometry_source" | "covered_lines"> = {
          first_line: g.first,
          last_line: g.last,
          persons: g.person_lines.map((n) => personOut(n)),
          suppressed_lines: g.suppressed_lines,
          status: g.status,
          geometry_source: g.geometry_source,
          ...(g.covered_lines !== undefined ? { covered_lines: g.covered_lines } : {}),
        };
        const acc = segmentAccounting(s, g.unshown);
        checkPartition(acc, g.first, g.last, g.geometry_source);
        const covered = coverageOf(g);
        for (const n of acc.no_person.lines) expect(covered !== null && n >= covered.first && n <= covered.last).toBe(true);
        for (const n of acc.unread.lines) expect(covered === null || n < covered.first || n > covered.last).toBe(true);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("nearbyAccounting: a generated Nearby_Household is partitioned exactly once", () => {
    fc.assert(
      fc.property(segmentArb, fc.boolean(), (g, withLineEvidence) => {
        const geometry = g.geometry_source;
        const ev = (n: number) => evidence(n, { geometry_source: geometry ?? undefined });
        const persons = g.person_lines.map((n) => ({ ...personOut(n), evidence: ev(n) }));
        const suppressed = new Set(g.suppressed_lines);
        const lineEvidence = [];
        if (withLineEvidence) for (let n = g.first; n <= g.last; n++) if (!suppressed.has(n)) lineEvidence.push(ev(n));
        const n: Pick<NearbyHousehold, "first_line" | "last_line" | "suppressed_lines" | "line_status" | "line_evidence" | "persons" | "covered_lines"> & {
          label: typeof NEARBY_LABEL;
        } = {
          first_line: g.first,
          last_line: g.last,
          suppressed_lines: g.suppressed_lines,
          line_status: g.status,
          line_evidence: lineEvidence,
          persons,
          label: NEARBY_LABEL,
          ...(g.covered_lines !== undefined ? { covered_lines: g.covered_lines } : {}),
        };
        const acc = nearbyAccounting(n, g.person_lines, g.unshown);
        // The Geometry_Source is that of the household's Evidence; with no Evidence at all it is null.
        const effective: GeometrySource =
          geometry === null || (lineEvidence.length === 0 && persons.length === 0) ? null : geometry;
        checkPartition(acc, g.first, g.last, effective);
        const covered = coverageOf(g);
        for (const l of acc.no_person.lines) expect(covered !== null && l >= covered.first && l <= covered.last).toBe(true);
        for (const l of acc.unread.lines) expect(covered === null || l < covered.first || l > covered.last).toBe(true);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
