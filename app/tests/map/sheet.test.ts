// The Bottom_Sheet states as page scrolls (nyc-map tasks 14.1, 14.3; Requirements 26.3 to 26.5).
import { describe, expect, it } from "vitest";
import { nextSheet, sheetAt, sheetScroll } from "@/lib/map/sheet";

describe("sheet", () => {
  it("puts peek at the top of the page, half at the middle, full under the search band", () => {
    expect(sheetScroll("peek", 844)).toBe(0);
    expect(sheetScroll("half", 844)).toBe(844 - 132 - 422);
    expect(sheetScroll("full", 844)).toBe(844 - 132 - 72);
  });
  it("reads the nearest state and cycles peek, half, full", () => {
    expect(sheetAt(0, 844)).toBe("peek");
    expect(sheetAt(300, 844)).toBe("half");
    expect(sheetAt(640, 844)).toBe("full");
    expect([nextSheet("peek"), nextSheet("half"), nextSheet("full")]).toEqual(["half", "full", "peek"]);
  });
});
