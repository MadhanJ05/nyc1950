// Example tests for lib/ui/evidence.ts and lib/ui/personLabel.ts (experience spec task 3.7).
// Validates: Requirements 8.5, 8.8, 8.9, 8.10, 10.1, 10.2, 10.3, 10.5, 10.9, 25.5, 28.1.
import { describe, expect, it } from "vitest";
import {
  calibratedCaption,
  calibratedSheetCaption,
  calibratedSheets,
  chooseEvidence,
  detectedCaption,
  evidenceAlt,
  sheetLabel,
  thumbUrl,
  validPerson,
  withheldSheets,
} from "../../src/lib/ui/evidence";
import { displayName, personLabel } from "../../src/lib/ui/personLabel";
import { header, personOut, personRecord, segment } from "./recordHelpers";

describe("validPerson", () => {
  it("accepts a person with ED, file and an integer line from 1 to 30", () => {
    expect(validPerson(personOut(1))).toBe(true);
    expect(validPerson(personOut(30))).toBe(true);
  });

  it("rejects a missing evidence", () => {
    expect(validPerson({ person: personRecord(1) })).toBe(false);
    expect(validPerson({ person: personRecord(1), evidence: null })).toBe(false);
  });

  it("rejects a missing or empty ED", () => {
    expect(validPerson(personOut(1, { evidence: { ed: "" } }))).toBe(false);
    expect(validPerson(personOut(1, { evidence: { ed: undefined } }))).toBe(false);
  });

  it("rejects a missing or empty file", () => {
    expect(validPerson(personOut(1, { evidence: { file: "  " } }))).toBe(false);
    expect(validPerson(personOut(1, { evidence: { file: undefined } }))).toBe(false);
  });

  it.each([0, 31, 2.5, Number.NaN, undefined, "4"])("rejects line %j", (line) => {
    expect(validPerson(personOut(1, { evidence: { line: line as number } }))).toBe(false);
  });

  it("rejects a missing person and non-objects", () => {
    expect(validPerson({ evidence: personOut(1).evidence })).toBe(false);
    expect(validPerson(null)).toBe(false);
    expect(validPerson(undefined)).toBe(false);
    expect(validPerson("x")).toBe(false);
  });
});

describe("sheetLabel and captions", () => {
  it("uses the sheet number as written, else image I", () => {
    expect(sheetLabel("7", 9)).toBe("7");
    expect(sheetLabel("7A", 9)).toBe("7A");
    expect(sheetLabel(null, 9)).toBe("image 9");
    expect(sheetLabel("  ", 9)).toBe("image 9");
  });

  it("writes the detected caption exactly", () => {
    expect(detectedCaption("7", 1)).toBe("SHEET 7 \u00b7 LINE 1");
  });

  it("writes the Calibrated_Caption exactly", () => {
    expect(calibratedCaption("7", 3)).toBe("Sheet 7 \u00b7 line 3 (line numbers are printed in the left margin)");
    expect(calibratedCaption("image 9", 3)).toBe("Sheet image 9 \u00b7 line 3 (line numbers are printed in the left margin)");
  });
});

describe("chooseEvidence", () => {
  const person = personOut(3);
  const versions = { g: "geo1", s: "ab12cd34" };

  it("shows the Line_Crop with the SHEET caption for detected evidence", () => {
    const c = chooseEvidence(person.evidence, segment(), false, versions);
    expect(c).toMatchObject({
      kind: "line_crop",
      src: person.evidence.line_crop_url,
      width: 800,
      height: 60,
      caption: "SHEET 7 \u00b7 LINE 3",
      reference: "SHEET 7 \u00b7 LINE 3 \u00b7 DISTRICT 31-533",
      buttonName: "Open sheet 7, line 3 on the page",
    });
  });

  it("gives calibrated evidence a text reference and a See-it button, and no image URL", () => {
    const ev = personOut(3, { evidence: { geometry_source: "calibrated" } }).evidence;
    const c = chooseEvidence(ev, segment({ geometry_source: "calibrated" }), false, versions);
    expect(c).toMatchObject({
      kind: "calibrated",
      caption: "Sheet 7 \u00b7 line 3",
      buttonName: "See it on the page: sheet 7, line 3",
      reference: "SHEET 7 \u00b7 LINE 3 \u00b7 DISTRICT 31-533",
    });
    expect("src" in c).toBe(false);
    expect(JSON.stringify(c)).not.toContain("/api/");
  });

  it("builds one calibrated sheet per file, with the line range, and none for a withheld or detected page", () => {
    const cal = (n: number) => personOut(n, { evidence: { geometry_source: "calibrated" } });
    const seg = segment({ geometry_source: "calibrated", first_line: 1, last_line: 14, persons: [cal(1), cal(3)] });
    const [sheet, ...rest] = calibratedSheets([seg, { ...seg, first_line: 15, last_line: 20 }], versions);
    expect(rest).toEqual([]);
    expect(sheet).toMatchObject({
      sheet: "7",
      firstLine: 1,
      lastLine: 20,
      src: "/api/reader/page/31-533/43290879-New_York-009353-0008.jpg?size=thumb&g=geo1&s=ab12cd34",
      width: 144,
      height: 360,
      caption: "Sheet 7 \u00b7 lines 1\u201320 (line numbers are printed in the left margin)",
    });
    expect(calibratedSheets([{ ...seg, suppressed_lines: [2] }], versions)).toEqual([]);
    expect(calibratedSheets([segment({ persons: [personOut(1)] })], versions)).toEqual([]);
    expect(calibratedSheetCaption("7", 4, 4)).toBe("Sheet 7 \u00b7 line 4 (line numbers are printed in the left margin)");
  });

  it("leaves the versions out of the thumbnail URL when none are given", () => {
    expect(thumbUrl("31-533", "a b.jpg")).toBe("/api/reader/page/31-533/a%20b.jpg?size=thumb");
  });

  it("is withheld, with the note and no src, when the client has seen a 410", () => {
    const c = chooseEvidence(person.evidence, segment(), true);
    expect(c.kind).toBe("withheld");
    expect(c).toMatchObject({ note: "This page is withheld at the request of a person on it.", reference: "SHEET 7 \u00b7 LINE 3 \u00b7 DISTRICT 31-533" });
    expect("src" in c).toBe(false);
  });

  it.each(["calibrated", null] as const)("is withheld for suppressed lines on a Page whose geometry is %s", (geometry_source) => {
    const ev = personOut(3, { evidence: { geometry_source: "calibrated" } }).evidence;
    const c = chooseEvidence(ev, segment({ geometry_source, suppressed_lines: [5] }), false);
    expect(c.kind).toBe("withheld");
    expect(c).toMatchObject({ note: null }); // the note is said once per sheet, not on the row
    expect("src" in c).toBe(false);
  });

  it("says the Withheld_Note once per withheld sheet, with the merged line range, and never for a detected or calibrated page", () => {
    const withheld = (first_line: number, last_line: number, file = "a.jpg") =>
      segment({ file, first_line, last_line, geometry_source: "calibrated", suppressed_lines: [first_line], persons: [personOut(first_line)] });
    const sheets = withheldSheets([withheld(1, 4), withheld(9, 12), withheld(2, 3, "b.jpg"), segment({ suppressed_lines: [5] }), segment({ geometry_source: "calibrated" })]);
    expect(sheets.map((w) => [w.file, w.caption])).toEqual([
      ["a.jpg", "Sheet 7 \u00b7 lines 1\u201312"],
      ["b.jpg", "Sheet 7 \u00b7 lines 2\u20133"],
    ]);
  });

  it("is not withheld for suppressed lines on a detected Page", () => {
    expect(chooseEvidence(person.evidence, segment({ suppressed_lines: [5] }), false).kind).toBe("line_crop");
  });

  it("is not withheld for a calibrated Page with no suppressed line", () => {
    const ev = personOut(3, { evidence: { geometry_source: "calibrated" } }).evidence;
    expect(chooseEvidence(ev, segment({ geometry_source: "calibrated" }), false).kind).toBe("calibrated");
  });

  it("names the page by image index when the header has no sheet number", () => {
    const c = chooseEvidence(person.evidence, segment({ header: null }), false);
    expect(c.buttonName).toBe("Open sheet image 9, line 3 on the page");
    expect(c.reference).toBe("SHEET image 9 \u00b7 LINE 3 \u00b7 DISTRICT 31-533");
    expect(chooseEvidence(person.evidence, segment({ header: header(null) }), false).buttonName).toBe(c.buttonName);
  });
});

describe("evidenceAlt", () => {
  it("builds the alt text from line, name, relationship, age and birthplace", () => {
    expect(evidenceAlt(personRecord(1))).toBe("Line 1: Prostak, John, Head, age 45, born Poland");
  });

  it("leaves out empty fields", () => {
    expect(evidenceAlt(personRecord(2, { relationship: "", age_as_written: "", birthplace: "" }))).toBe("Line 2: Prostak, John");
  });

  it("keeps uncertain spelling and age as written", () => {
    expect(evidenceAlt(personRecord(4, { surname: "Wronkiewicz?", legibility: "unclear", age_as_written: "3 6/12" }))).toBe(
      "Line 4: Wronkiewicz?, John, Head, age 3 6/12, born Poland",
    );
  });

  it("gives 'illegible' and no name for an illegible reading", () => {
    const alt = evidenceAlt(personRecord(5, { surname: "Smith", given_name: "Jo", legibility: "illegible" }));
    expect(alt).toBe("Line 5: illegible, Head, age 45, born Poland");
    expect(alt).not.toContain("Smith");
  });

  it("uses no field beyond the five, even when the object carries more", () => {
    const rich = { ...personRecord(6), race: "RACE-WORD", sex: "SEX-WORD", occupation: "OCC-WORD", industry: "IND-WORD" };
    const alt = evidenceAlt(rich);
    for (const w of ["RACE-WORD", "SEX-WORD", "OCC-WORD", "IND-WORD"]) expect(alt).not.toContain(w);
  });
});

describe("displayName and personLabel", () => {
  it("writes Surname, Given", () => {
    expect(displayName(personRecord(1))).toBe("Prostak, John");
    expect(displayName(personRecord(1, { given_name: "" }))).toBe("Prostak");
  });

  it("writes 'illegible' for an illegible reading and for no name text", () => {
    expect(displayName(personRecord(1, { legibility: "illegible", surname: "X" }))).toBe("illegible");
    expect(displayName(personRecord(1, { surname: "", given_name: "" }))).toBe("illegible");
  });

  it("builds the accessible text of a row", () => {
    expect(personLabel(personOut(1), "7")).toBe("Prostak, John, Head, age 45. Sheet 7, line 1, district 31-533.");
  });

  it("leaves out an empty relationship and age", () => {
    expect(personLabel(personOut(2, { person: { relationship: "", age_as_written: "" } }), "image 9")).toBe(
      "Prostak, John. Sheet image 9, line 2, district 31-533.",
    );
  });

  it("states no race, sex, occupation or birthplace", () => {
    const rich = { ...personOut(3), person: { ...personRecord(3), race: "RACE-WORD" } };
    const label = personLabel(rich, "7");
    for (const w of ["RACE-WORD", "Poland", "General helper", "restaurant"]) expect(label).not.toContain(w);
  });
});
