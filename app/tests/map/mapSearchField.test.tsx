// @vitest-environment jsdom
// The Map_Search_Field (nyc-map tasks 8.1, 8.2; Requirements 16.1 to 16.6).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAP_SEARCH_TEXT, MAP_TRY, MapSearchField, splitSearchText } from "@/components/map/MapSearchField";

afterEach(cleanup);

describe("splitSearchText (Req 16.3)", () => {
  it("splits on the last comma and defaults to Manhattan", () => {
    expect(splitSearchText("74 E 7th St")).toEqual({ address: "74 E 7th St", place: "Manhattan" });
    expect(splitSearchText("74 E 7th St, Manhattan")).toEqual({ address: "74 E 7th St", place: "Manhattan" });
    expect(splitSearchText("1 Main St, Apt 2, 10003")).toEqual({ address: "1 Main St, Apt 2", place: "10003" });
    expect(splitSearchText("  , ")).toEqual({ address: "", place: "Manhattan" });
  });
});

describe("MapSearchField", () => {
  it("has one labelled field and the button 'Search 1950' (Req 16.6), and no city field", () => {
    render(<MapSearchField onSubmit={() => {}} />);
    expect(screen.getByLabelText(MAP_SEARCH_TEXT.label)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Search 1950/ })).toBeTruthy();
    expect(document.querySelectorAll("input").length).toBe(1);
  });

  it("starts nothing and shows an inline error for an empty address (Req 16.5)", () => {
    const onSubmit = vi.fn();
    render(<MapSearchField onSubmit={onSubmit} />);
    fireEvent.submit(screen.getByRole("form"));
    expect(onSubmit).not.toHaveBeenCalled();
    const input = screen.getByLabelText(MAP_SEARCH_TEXT.label);
    const err = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(err?.textContent).toBe(MAP_SEARCH_TEXT.empty);
  });

  it("submits the Try_Chip address with Manhattan, and a ZIP as a ZIP", () => {
    const onSubmit = vi.fn();
    render(<MapSearchField onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: MAP_TRY }));
    fireEvent.submit(screen.getByRole("form"));
    expect(onSubmit).toHaveBeenLastCalledWith({ address: "74 E 7th St", city: "Manhattan" });
    fireEvent.change(screen.getByLabelText(MAP_SEARCH_TEXT.label), { target: { value: "331 E 6th St, 10003" } });
    fireEvent.submit(screen.getByRole("form"));
    expect(onSubmit).toHaveBeenLastCalledWith({ address: "331 E 6th St", zip: "10003" });
  });

  it("sends a Boston address to the Boston Record_URL (Req 16.4)", () => {
    const assign = vi.fn();
    const orig = window.location;
    Object.defineProperty(window, "location", { value: { ...orig, assign }, writable: true });
    const onSubmit = vi.fn();
    render(<MapSearchField onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(MAP_SEARCH_TEXT.label), { target: { value: "200 Bremen St, East Boston" } });
    fireEvent.submit(screen.getByRole("form"));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(assign.mock.calls[0][0]).toMatch(/^\/record\/boston\//);
    Object.defineProperty(window, "location", { value: orig, writable: true });
  });
});
