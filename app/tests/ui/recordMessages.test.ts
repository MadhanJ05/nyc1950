// Example tests for the record and notice texts of lib/ui/messages.ts (experience spec task 3.7).
// Validates: Requirements 8.2, 8.4, 8.6, 8.7, 8.13, 8.14, 8.15, 8.16, 8.18, 8.19, 10.7, 10.8, 10.9, 16.1, 16.5, 28.1.
import { describe, expect, it } from "vitest";
import {
  EVIDENCE_TEXT,
  NOTICE_TEXT,
  RECORD_TEXT,
  VANISHED_ADDRESS_LABEL,
  callbackSheetsLabel,
  foundUnconfirmedText,
  headerFallbackText,
  noPersonLinesText,
  withheldLinesText,
} from "../../src/lib/ui/messages";

describe("record texts", () => {
  it("has the fixed strings of the requirements", () => {
    expect(RECORD_TEXT.enumeratorCaption).toBe("The enumerator signed the sheet:");
    expect(RECORD_TEXT.unitNotWritten).toBe("unit not written");
    expect(RECORD_TEXT.dittoNote).toBe("surname from the ditto mark above");
    expect(RECORD_TEXT.unclearNote).toBe("uncertain reading, spelling as written");
    expect(RECORD_TEXT.callbackNote).toBe("The enumerator came back for part of this address on a later sheet");
    expect(RECORD_TEXT.reportLink).toBe("Report an error or request removal");
    expect(RECORD_TEXT.lowConfidenceNote).toBe("address read with low confidence");
    expect(VANISHED_ADDRESS_LABEL).toBe("not on today's map");
  });

  it("writes the found_unconfirmed statement with the house number", () => {
    expect(foundUnconfirmedText("74")).toBe(
      "We found house number 74 on these pages, but we couldn't confirm the street. Check the handwriting below.",
    );
  });

  it("writes the withheld-lines statement in singular and plural", () => {
    expect(withheldLinesText(1)).toBe("1 line withheld on request");
    expect(withheldLinesText(3)).toBe("3 lines withheld on request");
  });

  it("writes the No_Person_Lines statement", () => {
    expect(noPersonLinesText([5])).toBe("No person recorded on line 5");
    expect(noPersonLinesText([4, 6])).toBe("No person recorded on lines 4 and 6");
    expect(noPersonLinesText([4, 5, 6, 8, 9, 12])).toBe("No person recorded on lines 4\u20136, 8, 9 and 12");
    expect(noPersonLinesText([11, 13, 14])).toBe("No person recorded on lines 11, 13 and 14");
    expect(noPersonLinesText([])).toBe("");
  });

  it("writes the sheet numbers of the Callback_Note as written", () => {
    expect(callbackSheetsLabel([])).toBe("");
    expect(callbackSheetsLabel(["71"])).toBe("Sheet 71");
    expect(callbackSheetsLabel(["71", "72"])).toBe("Sheets 71 and 72");
    expect(callbackSheetsLabel(["72", "74", "75"])).toBe("Sheets 72, 74 and 75");
  });

  it("shows the ED and image index in place of a missing header", () => {
    expect(headerFallbackText("31-533", 9)).toBe("District 31-533 \u00b7 image 9");
  });
});

describe("evidence and notice texts", () => {
  it("has the fixed strings of the requirements", () => {
    expect(EVIDENCE_TEXT.withheldNote).toBe("This page is withheld at the request of a person on it.");
    expect(EVIDENCE_TEXT.imageUnavailable).toBe("The page image couldn't be loaded right now");
    expect(NOTICE_TEXT.budget_exhausted).toBe("Today's reading budget is used up");
    expect(NOTICE_TEXT.reader_unavailable).toBe("The page reader is resting right now");
  });

  it("has a text for every reader notice", () => {
    expect(Object.keys(NOTICE_TEXT).sort()).toEqual(["budget_exhausted", "cap_calls", "cap_pages", "header_failed", "reader_unavailable"]);
    for (const t of Object.values(NOTICE_TEXT)) expect(t.length).toBeGreaterThan(10);
  });
});
