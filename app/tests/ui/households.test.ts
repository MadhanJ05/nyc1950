// Example tests for lib/ui/households.ts (experience spec task 3.7).
// Validates: Requirements 8.4, 8.14, 8.15, 8.16, 28.1.
import { describe, expect, it } from "vitest";
import { callbackSheets, groupHouseholds, noPersonLines, showNoPersonCrops, unshownLine } from "../../src/lib/ui/households";
import { header, personOut, segment } from "./recordHelpers";

const lines = (groups: ReturnType<typeof groupHouseholds>) => groups.map((g) => ({ label: g.label, lines: g.persons.map((p) => p.person.line) }));

describe("groupHouseholds", () => {
  it("starts a group at each written unit and runs it to the line before the next one", () => {
    const seg = segment({
      persons: [1, 2, 3, 4, 5, 6].map((n) => personOut(n)),
      units: [
        { line: 1, unit: "1F" },
        { line: 3, unit: "2F" },
        { line: 4, unit: "3F" },
      ],
    });
    expect(lines(groupHouseholds([seg]))).toEqual([
      { label: "1F", lines: [1, 2] },
      { label: "2F", lines: [3] },
      { label: "3F", lines: [4, 5, 6] },
    ]);
  });

  it("puts persons before the first written unit in a group labelled null", () => {
    const seg = segment({ persons: [1, 2, 3].map((n) => personOut(n)), units: [{ line: 3, unit: "4B" }] });
    expect(lines(groupHouseholds([seg]))).toEqual([
      { label: null, lines: [1, 2] },
      { label: "4B", lines: [3] },
    ]);
  });

  it("gives one null group when no line has a unit", () => {
    const seg = segment({ persons: [1, 2].map((n) => personOut(n)) });
    expect(lines(groupHouseholds([seg]))).toEqual([{ label: null, lines: [1, 2] }]);
  });

  it("keeps the unit exactly as stored", () => {
    const seg = segment({ persons: [personOut(1)], units: [{ line: 1, unit: "Apt. 1-F rear" }] });
    expect(groupHouseholds([seg])[0]!.label).toBe("Apt. 1-F rear");
  });

  it("continues a group across segments until the next unit, in segment then line order", () => {
    const a = segment({ persons: [personOut(9), personOut(10)], first_line: 9, last_line: 10, units: [{ line: 9, unit: "1A" }] });
    const b = segment({ persons: [personOut(1), personOut(2), personOut(3)], first_line: 1, last_line: 3, units: [{ line: 3, unit: "1B" }] });
    expect(lines(groupHouseholds([a, b]))).toEqual([
      { label: "1A", lines: [9, 10, 1, 2] },
      { label: "1B", lines: [3] },
    ]);
  });

  it("partitions the persons in order: every person once, none added", () => {
    const a = segment({ persons: [5, 6, 7].map((n) => personOut(n)), units: [{ line: 6, unit: "X" }] });
    const b = segment({ persons: [1, 2].map((n) => personOut(n)), units: [{ line: 2, unit: "Y" }] });
    const all = groupHouseholds([a, b]).flatMap((g) => g.persons);
    expect(all).toEqual([...a.persons, ...b.persons]);
  });

  it("orders persons by line within a segment even when given out of order", () => {
    const seg = segment({ persons: [personOut(3), personOut(1), personOut(2)], units: [{ line: 1, unit: "A" }] });
    expect(lines(groupHouseholds([seg]))).toEqual([{ label: "A", lines: [1, 2, 3] }]);
  });

  it("returns no group for a unit line without a person, and ends the group before it", () => {
    const seg = segment({ persons: [personOut(1), personOut(4)], units: [{ line: 1, unit: "A" }, { line: 3, unit: "B" }] });
    expect(lines(groupHouseholds([seg]))).toEqual([
      { label: "A", lines: [1] },
      { label: "B", lines: [4] },
    ]);
  });

  it("returns nothing for no segments or no persons", () => {
    expect(groupHouseholds([])).toEqual([]);
    expect(groupHouseholds([segment()])).toEqual([]);
  });
});

describe("noPersonLines", () => {
  it("does not call the line of a person that is not shown empty, and claims nothing when that line is unknown", () => {
    const seg = segment({ first_line: 1, last_line: 5, persons: [personOut(1)] });
    expect(noPersonLines(seg, [3])).toEqual([2, 4, 5]);
    expect(noPersonLines(seg, [3, null])).toEqual([]);
  });

  it("reads the line of an unshown person from its record, else its evidence, else null", () => {
    expect(unshownLine(personOut(4, { evidence: { ed: "" } }))).toBe(4);
    expect(unshownLine({ person: { line: "x" }, evidence: { line: 6 } })).toBe(6);
    expect(unshownLine({ person: null, evidence: null })).toBeNull();
    expect(unshownLine(null)).toBeNull();
  });
  it("lists the lines of the range that have no person and are not suppressed", () => {
    const seg = segment({ first_line: 1, last_line: 8, persons: [1, 2, 5].map((n) => personOut(n)), suppressed_lines: [3] });
    expect(noPersonLines(seg)).toEqual([4, 6, 7, 8]);
  });

  it("also works for a no_persons segment", () => {
    expect(noPersonLines(segment({ status: "no_persons", first_line: 4, last_line: 6 }))).toEqual([4, 5, 6]);
  });

  it.each(["not_read", "suppressed", "read_failed", "pending"] as const)("claims nothing for a %s segment", (status) => {
    expect(noPersonLines(segment({ status, first_line: 1, last_line: 5 }))).toEqual([]);
  });

  it("shows the crops of those lines only when the Page has detected geometry", () => {
    expect(showNoPersonCrops(segment({ geometry_source: "detected" }))).toBe(true);
    expect(showNoPersonCrops(segment({ geometry_source: "calibrated" }))).toBe(false);
    expect(showNoPersonCrops(segment({ geometry_source: null }))).toBe(false);
  });
});

describe("callbackSheets", () => {
  const at = (sheet: string | null, file = "p.jpg") => segment({ file, header: sheet === null ? null : header(sheet) });

  it("flags sheet 71 and not sheet 70", () => {
    expect(callbackSheets([at("71")]).map((c) => c.sheet)).toEqual(["71"]);
    expect(callbackSheets([at("70")])).toEqual([]);
  });

  it("flags higher sheets and keeps the number as written", () => {
    expect(callbackSheets([at("72", "a"), at("075", "b"), at("1200", "c")]).map((c) => c.sheet)).toEqual(["72", "075", "1200"]);
  });

  it("ignores a null header and sheet numbers that are not whole numbers", () => {
    expect(callbackSheets([at(null), at("71A"), at("71.5"), at(" 71"), at("")])).toEqual([]);
  });

  it("names the Page of each sheet once, in segment order", () => {
    const out = callbackSheets([at("74", "b"), at("74", "b"), at("72", "a")]);
    expect(out).toEqual([
      { ed: "31-533", file: "b", sheet: "74" },
      { ed: "31-533", file: "a", sheet: "72" },
    ]);
  });
});
