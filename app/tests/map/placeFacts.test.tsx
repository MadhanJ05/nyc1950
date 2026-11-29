// @vitest-environment jsdom
// nyc-map task 21.7 (Req 61.6): the Place_Facts of a Search, shown at once from the Here_Route, before and independent
// of the census reading.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FACTS_TEXT, hereQueryOf, PlaceFacts, streetKeyOf } from "@/components/map/PlaceFacts";
import type { ResolveResponse } from "@/lib/resolver/types";

const resolveAt = (map_position: ResolveResponse["map_position"]): ResolveResponse =>
  ({ status: "confident", city: "manhattan", candidates: [], map_position, message: "" }) as unknown as ResolveResponse;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Place_Facts (Req 61.6)", () => {
  it("asks the Here_Route at the Search's position, rounded to 5 places, and nothing without one", () => {
    expect(hereQueryOf(resolveAt({ kind: "point", lat: 40.7272956, lon: -73.9866377 }))).toBe("lat=40.72730&lon=-73.98664");
    expect(hereQueryOf(resolveAt({ kind: "segment", a: [40.70, -73.99], b: [40.72, -73.97] }))).toBe("lat=40.71000&lon=-73.98000");
    expect(hereQueryOf(resolveAt(null))).toBeNull();
  });

  it("folds a street for comparison: house number, case, direction and type words", () => {
    expect(streetKeyOf("105 E 24th St")).toBe(streetKeyOf("105 EAST 24 STREET"));
    expect(streetKeyOf("105 E 24th St")).not.toBe(streetKeyOf("323 S Park Ave"));
  });

  it("shows the address at once and the lot's facts when the Here_Route answers, naming a corner lot's other street", async () => {
    const answer = {
      lot: { bbl: "1008800001", address: "323 S Park Ave", search_address: "323 S Park Ave, Manhattan", year: 2013, approximate: false, conflict: false, lat: 40.7408, lon: -73.9857, name_1950: "4th Ave", range_lowest: null },
      districts: [{ ed: "31-52", sides: ["E. 28th", "Lexington Ave", "E. 24th", "4th Ave"] }],
      neighbourhood: { name: "Gramercy Park", name_today: null },
      landmark: null,
      vanished: null,
    };
    const fetchStub = vi.fn(async () => ({ ok: true, json: async () => answer }));
    vi.stubGlobal("fetch", fetchStub);
    render(<PlaceFacts resolve={resolveAt({ kind: "point", lat: 40.74085, lon: -73.98572 })} address="105 E 24th St" />);
    expect(screen.getByRole("heading", { name: "105 East 24th Street" })).toBeTruthy();
    expect(screen.getByText(FACTS_TEXT.census)).toBeTruthy();
    await waitFor(() => expect(screen.getByText("In 1950: district 31-52")).toBeTruthy());
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(String((fetchStub.mock.calls[0] as unknown[])[0])).toBe("/api/here?lat=40.74085&lon=-73.98572");
    expect(screen.getByText("In 1950 Park Avenue South was 4th Ave.")).toBeTruthy();
    expect(screen.queryByText(/this street was/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\b(race|color|colour)\b/i);
  });

  it("keeps the address and the census heading when the Here_Route fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    render(<PlaceFacts resolve={resolveAt({ kind: "point", lat: 40.7273, lon: -73.98664 })} address="74 E 7th St" />);
    expect(screen.getByRole("heading", { name: "74 East 7th Street" })).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-place-facts]")).not.toBeNull());
    expect(screen.getByText(FACTS_TEXT.census)).toBeTruthy();
  });
});
