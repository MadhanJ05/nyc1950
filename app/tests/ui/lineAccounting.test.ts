// Line_Accounting helper examples (nyc-map task 1.1). The partition property is task 1.2 and the rendered `found`
// fixture is task 1.3; this file checks the helper's category rules on hand-made inputs. No network, no model call.
//
// Validates: Requirements 1.2, 1.3, 1.4, 1.5
import { describe, expect, it } from "vitest";
import { lineAccounting, readingCoverage, segmentAccounting, type LineAccountingInput } from "../../src/lib/ui/lineAccounting";
import { unreadLinesText, cannotShowLinesText, lineList } from "../../src/lib/ui/messages";
import { foundSegment } from "./recordFixture";

const base = (over: Partial<LineAccountingInput> = {}): LineAccountingInput => ({
  first_line: 1,
  last_line: 6,
  person_lines: [1, 2],
  suppressed_lines: [],
  status: "read",
  geometry_source: "detected",
  covered: { first: 1, last: 30 },
  ...over,
});

describe("lineAccounting", () => {
  it("the `found` segment: lines 1-10 persons, 12 withheld, 11, 13, 14 covered by the reading with no person", () => {
    const seg = foundSegment();
    expect(seg.status).toBe("read");
    const acc = segmentAccounting(seg);
    expect(acc.person.lines).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(acc.withheld).toEqual({ lines: [12], crops: false });
    expect(acc.no_person).toEqual({ lines: [11, 13, 14], crops: true });
    expect(acc.unread.lines).toEqual([]);
    expect(acc.cannot_show.lines).toEqual([]);
  });

  it("chooses Unread_Line or No_Person_Line from the coverage, not from the line", () => {
    const acc = lineAccounting(base({ covered: { first: 1, last: 4 } }));
    expect(acc.no_person.lines).toEqual([3, 4]);
    expect(acc.unread.lines).toEqual([5, 6]);
    const none = lineAccounting(base({ covered: null, status: "not_read", person_lines: [] }));
    expect(none.unread.lines).toEqual([1, 2, 3, 4, 5, 6]);
    expect(none.no_person.lines).toEqual([]);
  });

  it("derives the coverage from the Line_Status: a reading covers the Household_Crop lines 1-30", () => {
    for (const s of ["read", "no_persons", "suppressed"] as const) expect(readingCoverage(s)).toEqual({ first: 1, last: 30 });
    for (const s of ["not_read", "read_failed", "pending"] as const) expect(readingCoverage(s)).toBeNull();
  });

  it("puts withheld before person, and a left-out person's line under cannot_show", () => {
    const acc = lineAccounting(base({ person_lines: [1, 2, 3], suppressed_lines: [3], unshown_lines: [4] }));
    expect(acc.withheld.lines).toEqual([3]);
    expect(acc.person.lines).toEqual([1, 2]);
    expect(acc.cannot_show).toEqual({ lines: [4], crops: false });
    expect(acc.no_person.lines).toEqual([5, 6]);
  });

  it("claims no empty line when a left-out person's line cannot be told", () => {
    const acc = lineAccounting(base({ unshown_lines: [null] }));
    expect(acc.no_person.lines).toEqual([]);
    expect(acc.unread.lines).toEqual([]);
    expect(acc.cannot_show.lines).toEqual([3, 4, 5, 6]);
  });

  it("shows crops only on a detected page", () => {
    for (const g of ["calibrated", null] as const) {
      const acc = lineAccounting(base({ geometry_source: g }));
      expect([acc.person.crops, acc.no_person.crops, acc.unread.crops]).toEqual([false, false, false]);
    }
  });
});

describe("Line_Accounting texts", () => {
  it("names the lines", () => {
    expect(lineList([11, 13, 14])).toBe("11, 13 and 14");
    expect(lineList([15, 16, 17, 18])).toBe("15\u201318");
    expect(unreadLinesText([5, 6, 7, 9])).toBe("These lines weren't read: lines 5\u20137 and 9");
    expect(unreadLinesText([4])).toBe("This line wasn't read: line 4");
    expect(unreadLinesText([])).toBe("");
    expect(cannotShowLinesText(1)).toBe("1 line couldn't be shown");
    expect(cannotShowLinesText(2)).toBe("2 lines couldn't be shown");
  });
});
