// @vitest-environment jsdom
// Record_Page rules that need a dedicated test (experience task 3.15): the notes of a Person_Row, the withheld-lines
// statement, No_Person_Lines with and without detected geometry, the Callback_Note, the Evidence choice per row, the
// found_unconfirmed banner, and the lines of persons that are not shown. recordView.smoke.test.tsx already covers the
// found fixture end to end; this file adds the cases around it. Hand-made results: no network, no model call.
//
// Validates: Requirements 8.4, 8.6, 8.7, 8.8, 8.10, 8.13, 8.14, 8.15, 8.16, 10.1, 10.2, 10.9, 28.1.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RecordView } from "../../src/components/RecordView/RecordView";
import type { LookupResult, MatchOut, PersonOut, SegmentOut } from "../../src/lib/reader/types";
import { VERSIONS } from "./recordFixture";
import { header, personOut, segment } from "./recordHelpers";

const FILE_B = "43290879-New_York-009353-0009.jpg";

function resultOf(segments: SegmentOut[], over: Partial<MatchOut> = {}, outcome: LookupResult["outcome"] = "found"): LookupResult {
  const match: MatchOut = {
    ed: "31-533",
    match_strength: "exact",
    low_confidence: false,
    house_number: "74",
    written_streets: ["E 7th St"],
    street_basis: "written",
    street_snapped_to: "",
    segments,
    ...over,
  };
  return { outcome, message: "Found.", candidate_eds: ["31-533"], matches: [match], unchecked_pages: [] };
}

function view(result: LookupResult) {
  return render(
    <RecordView address="74 E 7th St" city="manhattan" result={result} resolve={null} notices={[]} service={null} versions={VERSIONS} />,
  );
}

const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("[data-person]")];
const emptyBlock = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-no-person-lines]");
const body = (): string => document.body.textContent ?? "";

afterEach(cleanup);

describe("Person_Row notes (Req 8.6, 8.7, 8.8)", () => {
  it("shows the ditto note on the ditto person only", () => {
    const seg = segment({ persons: [personOut(1), personOut(2, { person: { surname_from_ditto: true } })] });
    view(resultOf([seg]));
    const [first, second] = rows();
    expect(first!.textContent).not.toContain("surname from the ditto mark above");
    expect(second!.textContent).toContain("surname from the ditto mark above");
    expect(within(second!).getAllByText("surname from the ditto mark above")).toHaveLength(1);
  });

  it("shows the unclear note with the spelling as written, and does not correct it", () => {
    const seg = segment({
      persons: [personOut(1, { person: { surname: "Ameila", given_name: "Kowalcz", legibility: "unclear" } }), personOut(2)],
    });
    view(resultOf([seg]));
    const [unclear, clear] = rows();
    expect(within(unclear!).getByRole("heading", { level: 3 }).textContent).toBe("Ameila, Kowalcz");
    expect(within(unclear!).getAllByText("uncertain reading, spelling as written")).toHaveLength(1);
    expect(clear!.textContent).not.toContain("uncertain reading, spelling as written");
    expect(unclear!.querySelector("[data-legibility]")!.getAttribute("data-legibility")).toBe("unclear");
  });

  it("shows `illegible` for an illegible reading: no stored name in the heading, hidden label, alt text or notes", () => {
    const seg = segment({
      persons: [personOut(1, { person: { surname: "Guessed", given_name: "Person", legibility: "illegible", surname_from_ditto: false } })],
    });
    view(resultOf([seg]));
    const row = rows()[0]!;
    expect(within(row).getByRole("heading", { level: 3 }).textContent).toBe("illegible");
    const label = document.getElementById(row.getAttribute("aria-labelledby")!)!.textContent!;
    expect(label.startsWith("illegible, Head, age 45.")).toBe(true);
    expect(row.querySelector("img")!.getAttribute("alt")).toMatch(/^Line 1: illegible, Head/);
    expect(row.innerHTML).not.toMatch(/Guessed|Person,/);
    // an illegible reading is not described as an uncertain spelling
    expect(row.textContent).not.toContain("uncertain reading, spelling as written");
  });
});

describe("Household labels (Req 8.4)", () => {
  it("labels each group with its unit exactly as written and the first group `unit not written`", () => {
    const seg = segment({
      first_line: 1,
      last_line: 4,
      persons: [1, 2, 3, 4].map((n) => personOut(n)),
      units: [
        { line: 3, unit: "Rear" },
        { line: 4, unit: "1/2 B" },
      ],
    });
    view(resultOf([seg]));
    const groups = [...document.querySelectorAll<HTMLElement>("[data-household]")];
    expect(groups).toHaveLength(3);
    expect(groups[0]!.textContent).toContain("unit not written");
    expect(within(groups[1]!).getByText("Rear")).toBeTruthy();
    expect(within(groups[2]!).getByText("1/2 B")).toBeTruthy();
    expect(groups.map((g) => within(g).queryAllByText("Unit as written").length)).toEqual([0, 1, 1]);
    expect(groups.map((g) => g.querySelectorAll("[data-person]").length)).toEqual([2, 1, 1]);
    // the unit is a written value, not a claim that it is an apartment
    expect(body()).not.toMatch(/apartment/i);
  });
});

describe("Withheld-lines statement (Req 8.14)", () => {
  it("says `1 line withheld on request` for one line and `N lines withheld on request` for more", () => {
    view(resultOf([segment({ first_line: 1, last_line: 6, persons: [personOut(1)], suppressed_lines: [4] })]));
    expect(screen.getByText("1 line withheld on request")).toBeTruthy();
    cleanup();
    view(resultOf([segment({ first_line: 1, last_line: 6, persons: [personOut(1)], suppressed_lines: [4, 5] })]));
    expect(screen.getByText("2 lines withheld on request")).toBeTruthy();
  });

  it("shows nothing else about the withheld lines: no line number, no crop, no `no person` claim", () => {
    view(resultOf([segment({ first_line: 1, last_line: 6, persons: [personOut(1)], suppressed_lines: [4, 5] })]));
    const statement = document.querySelector("[data-withheld-lines]")!;
    expect(statement.textContent).toBe("2 lines withheld on request");
    expect(emptyBlock()!.textContent).toContain("No person recorded on lines 2\u20133, 6");
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src") ?? "");
    expect(srcs.some((s) => /\/(4|5)\?/.test(s))).toBe(false);
    expect(srcs.filter((s) => s.includes("/api/reader/line/"))).toHaveLength(4); // line 1 and lines 2, 3, 6
  });

  it("shows no statement when no line is withheld", () => {
    view(resultOf([segment({ first_line: 1, last_line: 2, persons: [personOut(1), personOut(2)], suppressed_lines: [] })]));
    expect(document.querySelector("[data-withheld-lines]")).toBeNull();
    expect(body()).not.toContain("withheld on request");
  });
});

describe("No_Person_Lines (Req 8.15)", () => {
  const seg = (over: Partial<SegmentOut> = {}) => segment({ first_line: 1, last_line: 5, persons: [personOut(1), personOut(2), personOut(5)], ...over });

  it("lists the lines and shows their Line_Crops when the Page has detected geometry", () => {
    view(resultOf([seg({ geometry_source: "detected" })]));
    const block = emptyBlock()!;
    expect(block.textContent).toContain("No person recorded on lines 3\u20134");
    const imgs = [...block.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([
      "/api/reader/line/31-533/43290879-New_York-009353-0008.jpg/3?g=geo-test",
      "/api/reader/line/31-533/43290879-New_York-009353-0008.jpg/4?g=geo-test",
    ]);
    expect(imgs.map((i) => i.getAttribute("alt"))).toEqual(["Handwritten line 3, no person recorded", "Handwritten line 4, no person recorded"]);
    expect(imgs.every((i) => i.getAttribute("width") === "800" && i.getAttribute("height") === "60")).toBe(true);
  });

  it.each(["calibrated", null] as const)("lists the lines and requests no crop when the geometry source is %s", (source) => {
    view(resultOf([seg({ geometry_source: source })]));
    const block = emptyBlock()!;
    expect(block.textContent).toContain("No person recorded on lines 3\u20134");
    expect(block.querySelector("img")).toBeNull();
    expect(block.querySelector("figure")).toBeNull();
  });

  it("uses the singular for one line", () => {
    view(resultOf([seg({ persons: [personOut(1), personOut(2), personOut(3), personOut(5)] })]));
    expect(emptyBlock()!.textContent).toContain("No person recorded on line 4");
    expect(emptyBlock()!.textContent).not.toContain("lines 4");
  });

  it("shows nothing when every line has a person or is withheld", () => {
    view(resultOf([seg({ persons: [1, 2, 3, 4].map((n) => personOut(n)), last_line: 5, suppressed_lines: [5] })]));
    expect(emptyBlock()).toBeNull();
  });

  it.each(["not_read", "read_failed", "pending"] as const)("claims nothing about the lines of a %s segment", (status) => {
    view(resultOf([seg({ status, persons: [] })]));
    expect(emptyBlock()).toBeNull();
    expect(body()).not.toContain("No person recorded");
    expect(body()).toContain("Lines 1\u20135 of sheet 7 were not read.");
  });
});

describe("Persons that are not shown (Req 8.10 with 8.15)", () => {
  const seg = (persons: PersonOut[]) => segment({ first_line: 1, last_line: 6, persons });

  it("does not list the line of a dropped person as `no person recorded`, nor as a person", () => {
    const dropped = personOut(3, { person: { surname: "Hidden", given_name: "Name" }, evidence: { ed: "" } });
    view(resultOf([seg([personOut(1), personOut(2), dropped, personOut(4)])]));
    expect(rows()).toHaveLength(3);
    expect(body()).not.toContain("Hidden");
    // lines 5 and 6 really have no person; line 3 is neither listed as a person nor claimed empty
    expect(emptyBlock()!.textContent).toContain("No person recorded on lines 5\u20136");
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src") ?? "");
    expect(srcs.some((s) => /\/3\?/.test(s))).toBe(false);
    expect(document.querySelector('[data-line="3"]')).toBeNull();
  });

  it("counts only the shown persons in the summary", () => {
    const dropped = personOut(2, { evidence: { file: " " } });
    view(resultOf([seg([personOut(1), dropped])]));
    expect(document.querySelector("p[class*=summary]")!.textContent).toMatch(/\b1 person\b/);
  });

  it("claims no empty line at all when a dropped person has no line to tell", () => {
    const noLine = { person: { ...personOut(3).person, line: Number.NaN }, evidence: null } as unknown as PersonOut;
    view(resultOf([seg([personOut(1), noLine])]));
    expect(rows()).toHaveLength(1);
    expect(body()).not.toContain("No person recorded");
  });

  it("falls back to the evidence line of a dropped person whose record has none", () => {
    const odd = { person: { ...personOut(3).person, line: "x" }, evidence: { ...personOut(3).evidence, line: 3, ed: "" } } as unknown as PersonOut;
    view(resultOf([seg([personOut(1), odd])]));
    expect(emptyBlock()!.textContent).toContain("No person recorded on lines 2, 4\u20136");
  });

  it("states no empty line when the only person is dropped, but still shows the honest `nothing to show` text", () => {
    const dropped = personOut(1, { evidence: { ed: "" } });
    view(resultOf([segment({ first_line: 1, last_line: 1, persons: [dropped] })]));
    expect(rows()).toHaveLength(0);
    expect(body()).not.toContain("No person recorded");
    expect(body()).toContain("No person can be shown for this address with the line they were read from.");
  });
});

describe("Callback_Note (Req 8.16)", () => {
  const withSheet = (sheet: string | null, over: Partial<SegmentOut> = {}) =>
    segment({ header: sheet === null ? null : header(sheet), persons: [personOut(1)], ...over });
  const note = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-callback-note]");

  it("is absent at sheet 70 and present at sheet 71, with the exact sentence and the sheet as written", () => {
    view(resultOf([withSheet("70")]));
    expect(note()).toBeNull();
    expect(body()).not.toContain("came back");
    cleanup();
    view(resultOf([withSheet("71")]));
    expect(note()!.textContent).toBe("The enumerator came back for part of this address on a later sheet.Sheet 71");
    expect(within(note()!).getByText("The enumerator came back for part of this address on a later sheet.")).toBeTruthy();
  });

  it.each(["7", "69", "70", "71a", "7l", "", " 71", "seventy-one"])("is absent for the sheet number %j", (sheet) => {
    view(resultOf([withSheet(sheet)]));
    expect(note()).toBeNull();
  });

  it("is absent when the header is null, even though the page is shown by image index", () => {
    view(resultOf([withSheet(null)]));
    expect(note()).toBeNull();
    expect(screen.getByText("District 31-533 \u00b7 image 9")).toBeTruthy();
  });

  it("names each callback Page once, and ignores a normal sheet of the same match", () => {
    const a = withSheet("7");
    const b = withSheet("71", { file: FILE_B, persons: [personOut(1, { evidence: { file: FILE_B } })] });
    const c = withSheet("72", { file: "x-0010.jpg", persons: [personOut(1, { evidence: { file: "x-0010.jpg" } })] });
    const d = withSheet("72", { file: "x-0010.jpg", first_line: 20, last_line: 22, persons: [personOut(21, { evidence: { file: "x-0010.jpg" } })] });
    view(resultOf([a, b, c, d]));
    expect(within(note()!).getByText("Sheets 71 and 72")).toBeTruthy();
    expect(document.querySelectorAll("[data-callback-note]")).toHaveLength(1);
  });
});

describe("Evidence choice per person (Req 10.1, 10.2, 10.9)", () => {
  it("shows the Line_Crop with `SHEET S · LINE N` for detected evidence", () => {
    view(resultOf([segment({ persons: [personOut(4)] })]));
    const row = rows()[0]!;
    const img = within(row).getByRole("img", { hidden: true }) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/reader/line/31-533/43290879-New_York-009353-0008.jpg/4?g=1");
    expect(row.querySelector("figcaption")!.textContent).toContain("SHEET 7 \u00b7 LINE 4");
    expect(row.querySelector("[data-evidence]")!.getAttribute("data-evidence")).toBe("line_crop");
  });

  it("decides per person: a calibrated person gets a text reference and a See-it button, a detected one beside it keeps its crop", () => {
    const seg = segment({ persons: [personOut(1), personOut(2, { evidence: { geometry_source: "calibrated" } })] });
    view(resultOf([seg]));
    const [detected, calibrated] = rows();
    expect(detected!.querySelector("[data-evidence]")!.getAttribute("data-evidence")).toBe("line_crop");
    expect(calibrated!.querySelector("[data-evidence]")!.getAttribute("data-evidence")).toBe("calibrated");
    expect(calibrated!.querySelector("img")).toBeNull();
    expect(calibrated!.innerHTML).not.toContain("/api/reader/");
    expect(calibrated!.textContent).toContain("Sheet 7 \u00b7 line 2");
    expect(calibrated!.textContent).not.toContain("line numbers are printed");
    expect(within(calibrated!).getByRole("button", { name: "See it on the page: sheet 7, line 2" }).textContent).toBe("See it on the page");
  });

  it("shows the Name_Side_Thumbnail once per calibrated sheet, above the people, with the sheet and line range", () => {
    const cal = (n: number) => personOut(n, { evidence: { geometry_source: "calibrated" } });
    view(resultOf([segment({ geometry_source: "calibrated", first_line: 1, last_line: 14, persons: [cal(1), cal(2), cal(3)] })]));
    const thumbs = document.querySelectorAll("[data-sheet-thumbnail]");
    expect(thumbs).toHaveLength(1);
    const img = thumbs[0]!.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/api/reader/page/31-533/43290879-New_York-009353-0008.jpg?size=thumb&g=geo-test&s=abcd1234");
    expect(img.getAttribute("width")).toBe("144");
    expect(img.getAttribute("height")).toBe("360");
    expect(thumbs[0]!.textContent).toContain("Sheet 7 \u00b7 lines 1\u201314 (line numbers are printed in the left margin)");
    expect(document.querySelectorAll("[data-person] img")).toHaveLength(0);
    // the thumbnail comes before the first person in the document
    expect(thumbs[0]!.compareDocumentPosition(rows()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("names the page `image I` in the sheet caption and the button names when the sheet number is null", () => {
    const seg = segment({ header: null, geometry_source: "calibrated", first_line: 1, last_line: 3, persons: [personOut(3, { evidence: { geometry_source: "calibrated", image_index: 12 } })] });
    view(resultOf([seg]));
    const row = rows()[0]!;
    expect(row.textContent).toContain("Sheet image 12 \u00b7 line 3");
    expect(within(row).getByRole("button", { name: "See it on the page: sheet image 12, line 3" })).toBeTruthy();
    expect(document.querySelector("[data-sheet-thumbnail]")!.textContent).toContain("Sheet image 12 \u00b7 lines 1\u20133 (line numbers");
  });

  it("says `address read with low confidence` once per Match_Section, beside the sheet, and on no figure", () => {
    const seg = segment({ persons: [personOut(1), personOut(2), personOut(3)] });
    view(resultOf([seg], { low_confidence: true }));
    const notes = [...document.querySelectorAll("[data-low-confidence]")];
    expect(notes).toHaveLength(1);
    expect(notes[0]!.textContent).toBe("SHEET 7 \u00b7 address read with low confidence");
    expect((body().match(/address read with low confidence/g) ?? []).length).toBe(1);
    expect(document.querySelector("figure")!.textContent).not.toContain("low confidence");
  });

  it("shows the Withheld_Note once per withheld sheet, and on its rows only the text reference, with no image and no button", () => {
    for (const geometry_source of ["calibrated", null] as const) {
      const seg = segment({ geometry_source, suppressed_lines: [5], first_line: 1, last_line: 6, persons: [personOut(1), personOut(2)] });
      view(resultOf([seg]));
      const notes = [...document.querySelectorAll("[data-withheld-sheet]")];
      expect(notes).toHaveLength(1);
      expect(notes[0]!.textContent).toContain("Sheet 7 \u00b7 lines 1\u20136");
      expect((body().match(/This page is withheld at the request of a person on it\./g) ?? []).length).toBe(1);
      for (const [i, row] of rows().entries()) {
        expect(row.textContent).not.toContain("This page is withheld");
        expect(row.querySelector("img")).toBeNull();
        expect(row.querySelector("[data-evidence]")!.getAttribute("data-evidence")).toBe("withheld");
        expect(row.textContent).toContain(`SHEET 7 \u00b7 LINE ${i + 1} \u00b7 DISTRICT 31-533`);
        expect(within(row as HTMLElement).queryByRole("button", { name: /See it on the page|Open sheet/ })).toBeNull();
      }
      // no Line_Crop, thumbnail or No_Person_Lines crop of the page is requested (the Header_Crop is a separate
      // block of Req 8.2, not part of the Evidence_Figure)
      const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src") ?? "");
      expect(srcs.filter((s) => s.includes("/api/reader/line/") || s.includes("/api/reader/page/"))).toEqual([]);
      cleanup();
    }
  });

  it("does not withhold a detected page that has a suppressed line: the other lines keep their crops", () => {
    view(resultOf([segment({ geometry_source: "detected", suppressed_lines: [5], first_line: 1, last_line: 6, persons: [personOut(1)] })]));
    expect(rows()[0]!.querySelector("img")).not.toBeNull();
    expect(body()).not.toContain("This page is withheld");
  });
});

describe("found_unconfirmed banner (Req 8.13)", () => {
  const STATEMENT = "We found house number 74 on these pages, but we couldn't confirm the street. Check the handwriting below.";

  it("shows the exact statement with the house number, above the households, and still shows the people", () => {
    view(resultOf([segment({ persons: [personOut(1)] })], {}, "found_unconfirmed"));
    const statement = screen.getByText(STATEMENT);
    expect(statement.closest("[data-status-banner]")).not.toBeNull();
    const group = document.querySelector("[data-household]")!;
    expect(statement.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rows()).toHaveLength(1);
  });

  it("uses the house number of the match as searched", () => {
    view(resultOf([segment({ persons: [personOut(1)] })], { house_number: "74A" }, "found_unconfirmed"));
    expect(screen.getByText("We found house number 74A on these pages, but we couldn't confirm the street. Check the handwriting below.")).toBeTruthy();
  });

  it("is not shown for a confirmed `found` result", () => {
    view(resultOf([segment({ persons: [personOut(1)] })]));
    expect(body()).not.toContain("couldn't confirm the street");
  });
});
