// @vitest-environment jsdom
// The Record_Panel's Person_Disclosure and crop captions (nyc-map tasks 10.2, 10.3; Requirements 18.5, 18.6, 18.12).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { cropCategoryCaption } from "@/components/MatchSection/MatchSection";
import { DISCLOSURE_AFTER, disclosureText, RecordPanel } from "@/components/map/RecordPanel";
import { foundResult, VERSIONS } from "../ui/recordFixture";

afterEach(cleanup);
const props = { address: "74 E 7th St", city: "manhattan" as const, result: foundResult(), resolve: null, notices: [], service: null, versions: VERSIONS, lot: null };

describe("Person_Disclosure", () => {
  it("names the hidden rows and their sheets", () => {
    expect(disclosureText(6, 1)).toBe("Show the other 6 on this sheet");
    expect(disclosureText(2, 2)).toBe("Show the other 2 on these sheets");
  });

  it("renders every Person_Row in the server markup, the rows after the fourth hidden", () => {
    const html = renderToStaticMarkup(<RecordPanel {...props} rendering="server" />);
    const rows = html.match(/<article[^>]*data-person=""[^>]*>/g) ?? [];
    expect(rows.length).toBeGreaterThan(DISCLOSURE_AFTER);
    expect(rows.slice(0, DISCLOSURE_AFTER).every((r) => !/\shidden=""/.test(r))).toBe(true);
    expect(rows.slice(DISCLOSURE_AFTER).every((r) => /\shidden=""/.test(r))).toBe(true);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*data-person-disclosure=""[^>]*>Show the other \d+ on (this sheet|these sheets)<\/button>/);
  });

  it("shows the rest in place, moves focus to the first of them and sets aria-expanded", () => {
    render(<RecordPanel {...props} />);
    const rows = () => [...document.querySelectorAll<HTMLElement>("[data-person]")];
    const total = rows().length;
    expect(rows().filter((r) => r.hidden)).toHaveLength(total - DISCLOSURE_AFTER);
    const button = screen.getByRole("button", { name: disclosureText(total - DISCLOSURE_AFTER, 1) });
    act(() => void fireEvent.click(button));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(rows().filter((r) => r.hidden)).toHaveLength(0);
    expect(document.activeElement).toBe(rows()[DISCLOSURE_AFTER]);
  });
});

describe("crop captions (Req 18.12)", () => {
  it("name the line and its Line_Accounting category", () => {
    expect(cropCategoryCaption(11, "not read")).toBe("Line 11 · not read");
    expect(cropCategoryCaption(13, "no person recorded")).toBe("Line 13 · no person recorded");
  });
});

describe("Panel_Eyebrow", () => {
  it("says sheet or sheets, district or districts, and IMAGE when a sheet number is not read", async () => {
    const { panelEyebrow } = await import("@/components/map/RecordPanel");
    expect(panelEyebrow([{ ed: "31-533", header: { sheet_number: "7" }, image_index: 6 }])).toBe("SHEET 7 · DISTRICT 31-533 · APRIL 1950");
    expect(
      panelEyebrow([
        { ed: "31-549", header: { sheet_number: "3" }, image_index: 2 },
        { ed: "31-551", header: { sheet_number: 12 }, image_index: 11 },
      ]),
    ).toBe("SHEETS 3, 12 · DISTRICTS 31-549, 31-551 · APRIL 1950");
    expect(panelEyebrow([{ ed: "31-533", header: null, image_index: 6 }])).toBe("IMAGE 7 · DISTRICT 31-533 · APRIL 1950");
  });
});
