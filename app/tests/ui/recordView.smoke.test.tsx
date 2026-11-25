// @vitest-environment jsdom
// Render smoke test of the Record_Page in jsdom for the `found` fixture result (experience task 3.13).
// The persons come from the committed Household_Fixture (lines 1 to 10 of ED 31-533 sheet 7), the header from the
// Header_Fixture. The full property and component suites are tasks 3.14 and 3.15.
//
// Validates: Requirements 8.1, 8.2, 8.4, 8.5, 8.6, 8.10, 8.14, 8.15, 8.18, 10.1, 10.2, 10.3, 10.6, 10.7, 10.9, 16.5, 25.5.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordView } from "../../src/components/RecordView/RecordView";
import type { LookupResult, Notice } from "../../src/lib/reader/types";
import { bannerNotices, effectiveService, isIncomplete } from "../../src/lib/ui/notices";
import { foundResult, foundSegment, headerFx, VERSIONS } from "./recordFixture";

function view(result: LookupResult | null, props: { notices?: Notice[]; service?: Parameters<typeof RecordView>[0]["service"] } = {}) {
  return render(
    <RecordView
      address="74 E 7th St"
      city="manhattan"
      result={result}
      resolve={null}
      notices={props.notices ?? []}
      service={props.service ?? null}
      versions={VERSIONS}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Record_Page smoke: the found fixture", () => {
  it("renders the heading, facts, header, households and report links", () => {
    view(foundResult());
    expect(screen.getByRole("heading", { level: 1, name: "74 E 7th St" })).toBeTruthy();
    const facts = document.querySelector("[data-facts]")!.textContent!;
    expect(facts).toContain("31-533");
    expect(facts).toContain("7, lines 1\u201314");
    expect(facts).toContain("April 27");
    expect(screen.getByText(/The enumerator signed the sheet:/).textContent).toContain("Sidney Kluger");
    expect(document.querySelectorAll("[data-household]")).toHaveLength(6);
    expect(screen.getByText("1F")).toBeTruthy();
    // 10 people, each with a report link, plus the page link
    expect(document.querySelectorAll("[data-person]")).toHaveLength(10);
    expect(document.querySelectorAll("[data-report-link]")).toHaveLength(11);
    const page = screen.getByText("Report an error or request removal") as HTMLAnchorElement;
    expect(page.getAttribute("href")).toBe(
      "/report?url=%2Frecord%2Fmanhattan%2F74-E-7th-St&ed=31-533&file=43290879-New_York-009353-0008.jpg&line=1",
    );
  });

  it("sets each name as written and gives each row its accessible text, source and a fixed-size line crop", () => {
    view(foundResult());
    const rows = [...document.querySelectorAll<HTMLElement>("[data-person]")];
    const sylvia = rows[1]!;
    expect(within(sylvia).getByRole("heading", { level: 3 }).textContent).toBe("Prostak, Sylvia");
    expect(sylvia.textContent).toContain("surname from the ditto mark above");
    const label = document.getElementById(sylvia.getAttribute("aria-labelledby")!)!;
    expect(label.textContent).toBe("Prostak, Sylvia, Wife, age 50. Sheet 7, line 2, district 31-533.");
    expect(label.className).toContain("visually-hidden");
    const img = within(sylvia).getByRole("img", { hidden: true }) as HTMLImageElement;
    expect(img.getAttribute("width")).toBe("800");
    expect(img.getAttribute("height")).toBe("60");
    expect(img.getAttribute("src")).toContain("/api/reader/line/31-533/");
    expect(within(sylvia).getByRole("button", { name: "Open sheet 7, line 2 on the page" })).toBeTruthy();
    expect(sylvia.textContent).toContain("SHEET 7 \u00b7 LINE 2");
  });

  it("shows exactly the five fields and never the sex field or any race text", () => {
    view(foundResult());
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Zq-not-shown");
    expect(text.toLowerCase()).not.toMatch(/\brace\b|\bwhite\b|\bnegro\b/);
    const first = document.querySelector("[data-person]")!;
    expect(first.textContent).toContain("Head");
    expect(first.textContent).toContain("45");
    expect(first.textContent).toContain("Poland");
    expect(first.textContent).toContain("General helper");
    expect(first.textContent).toContain("restaurant");
  });

  it("states the withheld line and lists the No_Person_Lines with their crops on a detected page", () => {
    view(foundResult());
    expect(screen.getByText("1 line withheld on request")).toBeTruthy();
    const empty = document.querySelector("[data-no-person-lines]")!;
    expect(empty.textContent).toContain("No person recorded on lines 11, 13\u201314");
    expect(within(empty as HTMLElement).getAllByRole("img", { hidden: true })).toHaveLength(3);
  });

  it("does not render a person that lacks an ED, file or line", () => {
    const seg = foundSegment();
    seg.persons[0]!.evidence = { ...seg.persons[0]!.evidence, ed: "" };
    seg.persons[1]!.evidence = { ...seg.persons[1]!.evidence, line: 0 };
    view(foundResult(seg));
    expect(document.querySelectorAll("[data-person]")).toHaveLength(8);
    expect(document.body.textContent).not.toContain("Prostak, John");
  });

  it("shows no Callback_Note at sheet 7 and one at sheet 71", () => {
    view(foundResult());
    expect(document.querySelector("[data-callback-note]")).toBeNull();
    cleanup();
    view(foundResult(foundSegment({ header: { ...headerFx.header, sheet_number: "71" } })));
    expect(document.querySelector("[data-callback-note]")!.textContent).toContain("Sheet 71");
  });

  it("shows the ED and image index when the header is null", () => {
    view(foundResult(foundSegment({ header: null })));
    expect(document.querySelector("[data-header]")).toBeNull();
    expect(screen.getByText("District 31-533 \u00b7 image 9")).toBeTruthy();
  });

  it("shows the found_unconfirmed statement", () => {
    view(foundResult(foundSegment(), {}, "found_unconfirmed"));
    expect(screen.getByText(/We found house number 74 on these pages, but we couldn't confirm the street/)).toBeTruthy();
  });

  it("shows `illegible` and no guessed name for an illegible reading", () => {
    const seg = foundSegment();
    seg.persons[0]!.person = { ...seg.persons[0]!.person, legibility: "illegible", surname: "Guessed", given_name: "Name" };
    view(foundResult(seg));
    const row = document.querySelector("[data-person]")!;
    expect(within(row as HTMLElement).getByRole("heading", { level: 3 }).textContent).toBe("illegible");
    expect(row.textContent).not.toContain("Guessed");
  });
});

describe("Record_Page smoke: evidence states", () => {
  it("shows the thumbnail once per sheet and text references with a See-it button for calibrated evidence", () => {
    const seg = foundSegment({ geometry_source: "calibrated", suppressed_lines: [] });
    for (const p of seg.persons) p.evidence = { ...p.evidence, geometry_source: "calibrated" };
    view(foundResult(seg));
    const thumb = document.querySelector("[data-sheet-thumbnail]") as HTMLElement;
    const img = within(thumb).getByRole("img", { hidden: true }) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(
      "/api/reader/page/31-533/43290879-New_York-009353-0008.jpg?size=thumb&g=geo-test&s=abcd1234",
    );
    expect(img.getAttribute("width")).toBe("144");
    expect(img.getAttribute("height")).toBe("360");
    expect(thumb.textContent).toContain("Sheet 7 \u00b7 lines 1\u201314 (line numbers are printed in the left margin)");
    const first = document.querySelector("[data-person]") as HTMLElement;
    expect(first.querySelector("img")).toBeNull();
    expect(first.textContent).toContain("Sheet 7 \u00b7 line 1");
    expect(within(first).getByRole("button", { name: "See it on the page: sheet 7, line 1" })).toBeTruthy();
    // calibrated geometry: no Line_Crops for the No_Person_Lines
    expect(document.querySelector("[data-no-person-lines] img")).toBeNull();
  });

  it("shows the Withheld_Note once for the sheet and no <img> on its rows", () => {
    view(foundResult(foundSegment({ geometry_source: "calibrated", suppressed_lines: [6] })));
    const first = document.querySelector("[data-person]") as HTMLElement;
    expect(document.querySelectorAll("[data-withheld-sheet]")).toHaveLength(1);
    expect(first.textContent).not.toContain("This page is withheld");
    expect(first.querySelector("img")).toBeNull();
    expect(first.textContent).toContain("SHEET 7 \u00b7 LINE 1 \u00b7 DISTRICT 31-533");
  });

  it("shows no Header_Crop on a Withheld_Page, and keeps it on a detected page with a suppressed line", () => {
    view(foundResult(foundSegment({ geometry_source: "calibrated", suppressed_lines: [6] })));
    expect(document.querySelector("[data-header]")).toBeNull();
    expect(document.body.innerHTML).not.toContain("/api/reader/header/");
    // the header text stays: the enumerator's signature is an official's, not a person on the page (Req 8.3b)
    expect(document.querySelector("[data-header-text]")!.textContent).toContain(headerFx.header.enumerator_name as string);
    cleanup();
    view(foundResult(foundSegment({ geometry_source: "detected", suppressed_lines: [6] })));
    expect(document.querySelector("[data-header] img")).not.toBeNull();
  });

  it("tells a 502 from a 410 with one HEAD request after an image error", async () => {
    const user = userEvent.setup();
    const head = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", head);
    view(foundResult());
    const rows = [...document.querySelectorAll<HTMLElement>("[data-person]")];
    const img = within(rows[0]!).getByRole("img", { hidden: true });
    await act(async () => {
      img.dispatchEvent(new Event("error"));
    });
    await waitFor(() => expect(within(rows[0]!).getByText("The page image couldn't be loaded right now")).toBeTruthy());
    expect(head).toHaveBeenCalledTimes(1);
    expect(head.mock.calls[0]![1]).toMatchObject({ method: "HEAD" });
    expect(rows[0]!.textContent).toContain("SHEET 7 \u00b7 LINE 1 \u00b7 DISTRICT 31-533");
    await user.click(within(rows[0]!).getByRole("button", { name: "Try again" }));
    expect(within(rows[0]!).getByRole("img", { hidden: true })).toBeTruthy();

    head.mockImplementation(async () => new Response(null, { status: 410 }));
    await act(async () => {
      within(rows[1]!).getByRole("img", { hidden: true }).dispatchEvent(new Event("error"));
    });
    await waitFor(() => expect(rows[1]!.textContent).toContain("This page is withheld at the request of a person on it."));
    expect(rows[1]!.querySelector("img")).toBeNull();
  });
});

describe("Notices on a record (the reader_unavailable notice of a model-less reader)", () => {
  it("does not say the reader is resting next to a complete, cached found record", () => {
    const result = foundResult();
    expect(isIncomplete(result)).toBe(false);
    expect(bannerNotices(result, ["reader_unavailable"])).toEqual([]);
    expect(effectiveService({ phase: "done", service: "reader_unavailable", result })).toBeNull();
    view(result, { notices: ["reader_unavailable"], service: effectiveService({ phase: "done", service: "reader_unavailable", result }) });
    expect(document.body.textContent).not.toContain("resting");
  });

  it("says it when the result is incomplete, and keeps the people already found", () => {
    const result: LookupResult = { ...foundResult(), outcome: "incomplete", unchecked_pages: [{ ed: "31-533", file: "x.jpg", status: "unscanned" }] };
    expect(isIncomplete(result)).toBe(true);
    view(result, { notices: ["reader_unavailable"], service: effectiveService({ phase: "done", service: "reader_unavailable", result }) });
    expect(screen.getAllByText("The page reader is resting right now").length).toBeGreaterThan(0);
    expect(screen.getByText("District 31-533: 1 page not checked")).toBeTruthy();
    expect(document.querySelectorAll("[data-person]")).toHaveLength(10);
  });

  it("keeps a failed Search's Service_State and every other notice", () => {
    expect(effectiveService({ phase: "failed", service: "reader_unavailable", result: null })).toBe("reader_unavailable");
    expect(bannerNotices(foundResult(), ["budget_exhausted", "header_failed"])).toEqual(["budget_exhausted", "header_failed"]);
  });
});

describe("Record_Page smoke: pending", () => {
  it("shows the heading and the reserved area with the pending content, no households", () => {
    view(null);
    expect(screen.getByRole("heading", { level: 1, name: "74 E 7th St" })).toBeTruthy();
    expect(document.querySelectorAll("[data-person]")).toHaveLength(0);
  });
});
