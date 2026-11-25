// @vitest-environment jsdom
// The openers of the Page_Viewer (experience Req 10.3, 10.4, 27.6): a click hands the viewer the evidence, the sheet,
// the opener and the image that travels; hover (mouse only) and focus ask for a preload. Offline.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvidenceFigure } from "../../src/components/EvidenceFigure/EvidenceFigure";
import { SheetThumbnail } from "../../src/components/SheetThumbnail/SheetThumbnail";
import { calibratedSheets } from "../../src/lib/ui/evidence";
import { VERSIONS } from "./recordFixture";
import { header, personOut, segment } from "./recordHelpers";

afterEach(cleanup);

describe("Page_Viewer openers", () => {
  it("opens from the detected Line_Crop with the line crop image as the travelling element, and preloads on focus", () => {
    const person = personOut(3);
    const seg = segment({ header: header("9") });
    const onOpen = vi.fn();
    const onPreload = vi.fn();
    render(<EvidenceFigure person={person} segment={seg} versions={VERSIONS} onOpen={onOpen} onPreload={onPreload} />);
    const button = screen.getByRole("button", { name: "Open sheet 9, line 3 on the page" });
    fireEvent.focus(button);
    expect(onPreload).toHaveBeenCalledWith(person.evidence);
    fireEvent.click(button);
    const req = onOpen.mock.calls[0][0];
    expect(req).toMatchObject({ evidence: person.evidence, sheet: "9", opener: button });
    expect(req.source).toBe(button.querySelector("img"));
  });

  it("opens from the calibrated button, which is its own travelling element", () => {
    const person = personOut(4, { evidence: { geometry_source: "calibrated" } });
    const onOpen = vi.fn();
    render(<EvidenceFigure person={person} segment={segment({ header: header("9") })} versions={VERSIONS} onOpen={onOpen} />);
    const button = screen.getByRole("button", { name: "See it on the page: sheet 9, line 4" });
    fireEvent.click(button);
    expect(onOpen.mock.calls[0][0]).toMatchObject({ evidence: person.evidence, sheet: "9", opener: button, source: button });
  });

  it("opens from the sheet thumbnail, and preloads on mouse hover but not on touch hover", () => {
    const person = personOut(4, { evidence: { geometry_source: "calibrated" } });
    const seg = segment({ header: header("9"), persons: [person] });
    const [sheet] = calibratedSheets([seg], VERSIONS);
    const onOpen = vi.fn();
    const onPreload = vi.fn();
    render(<SheetThumbnail sheet={sheet} onOpen={onOpen} onPreload={onPreload} />);
    const button = screen.getByRole("button");
    fireEvent.pointerEnter(button, { pointerType: "touch" });
    expect(onPreload).not.toHaveBeenCalled();
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(onPreload).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    expect(onOpen.mock.calls[0][0]).toMatchObject({ sheet: "9", opener: button, source: button.querySelector("img") });
  });
});
