// @vitest-environment jsdom
// The Place_Card (nyc-map tasks 9.5 to 9.8; Requirements 44.1 to 44.11).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boroughLotTitle, districtsLine, lotHeading, PLACE_TEXT, PlaceCard } from "@/components/map/PlaceCard";
import { getMapController } from "@/lib/map/controller";
import { openPlaceAt, SEARCH_EVENT } from "@/lib/map/place";
import type { HereResponse } from "@/lib/here/here";

afterEach(cleanup);
const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });

const LOT: HereResponse = {
  lot: { bbl: "1004490033", address: "74 E 7th St", search_address: "74 E 7th St, Manhattan", year: 1897, approximate: false, conflict: false, lat: 40.72728, lon: -73.98664, name_1950: null, range_lowest: null } as HereResponse["lot"],
  districts: [{ ed: "31-533", sides: ["E. 7th", "1st Ave", "E. 6th"] }],
  neighbourhood: null,
  landmark: null,
  vanished: null,
};

const answer = (a: HereResponse) => vi.fn(async () => new Response(JSON.stringify(a), { status: 200 })) as unknown as typeof fetch;

describe("texts", () => {
  it("states districts as text and ranges with an en dash", () => {
    expect(districtsLine(["31-533"])).toBe("In 1950: district 31-533");
    expect(districtsLine(["31-549", "31-551"])).toBe("In 1950: districts 31-549 and 31-551");
    expect(lotHeading("242-248 W 64th St")).toBe("242–248 West 64th Street");
  });
});

describe("PlaceCard", () => {
  it("shows the lot, its year, its district and exactly one Place_Action, which runs the typed Search", async () => {
    render(<PlaceCard />);
    await act(async () => openPlaceAt(controller, { lat: 40.727284, lon: -73.986641 }, { fetch: answer(LOT) }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("74 East 7th Street");
    expect(document.body.textContent).toContain("Built 1897 (NYC PLUTO)");
    expect(document.body.textContent).toContain("In 1950: district 31-533");
    const actions = screen.getAllByRole("button", { name: /See who lived here/ });
    expect(actions).toHaveLength(1);
    const heard = vi.fn();
    window.addEventListener(SEARCH_EVENT, (e) => heard((e as CustomEvent).detail));
    fireEvent.click(actions[0]);
    expect(heard).toHaveBeenCalledWith({ address: "74 E 7th St, Manhattan" });
    expect(controller.getState().card.kind).toBe("none");
  });

  it("has no Place_Action without a lot, and states the no-lot and outside cases", async () => {
    render(<PlaceCard />);
    await act(async () => openPlaceAt(controller, { lat: 40.7, lon: -74.0 }, { fetch: answer({ ...LOT, lot: null }) }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(PLACE_TEXT.noLot);
    expect(screen.queryByRole("button", { name: /See who lived here/ })).toBeNull();
    await act(async () => openPlaceAt(controller, { lat: 40.71, lon: -74.0 }, { fetch: answer({ ...LOT, lot: null, districts: [] }) }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(PLACE_TEXT.outside);
  });

  it("heads a lot in another borough by its 1940 title, shows its photo with the token, and no census action (task 27)", async () => {
    const meta = vi.fn(async (u: string) =>
      String(u).includes("meta=1") ? new Response(JSON.stringify({ title: "58 BROOKLYN AVENUE" }), { status: 200 }) : new Response("", { status: 404 }),
    );
    vi.stubGlobal("fetch", meta);
    try {
      render(<PlaceCard />);
      const away = { borough: "Brooklyn", photo_lot: { bbl: "3012020041", t: "abcdef0123456789" }, lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null };
      await act(async () => openPlaceAt(controller, { lat: 40.6782, lon: -73.9442 }, { fetch: answer(away) }));
      await act(async () => new Promise((r) => setTimeout(r, 0)));
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("58 Brooklyn Avenue");
      expect(document.body.textContent).toContain("Brooklyn");
      expect(document.body.textContent).toContain(PLACE_TEXT.otherBoroughBody);
      expect(document.querySelector("[data-place-card] img")?.getAttribute("src")).toBe("/api/photo?bbl=3012020041&v=2&t=abcdef0123456789");
      expect(screen.queryByRole("button", { name: /See who lived here/ })).toBeNull();
      expect(String(meta.mock.calls[0][0])).toBe("/api/photo?bbl=3012020041&v=2&t=abcdef0123456789&meta=1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to the lot's block and lot, never GeoSearch's label, and says when the lot has no photo (task 27)", async () => {
    expect(boroughLotTitle("3012020041", { title: null })).toBe("Block 1202, Lot 41");
    expect(boroughLotTitle("3012020041", { title: "448-21" })).toBe("Block 1202, Lot 41");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "no_photo" }), { status: 404 })));
    try {
      render(<PlaceCard />);
      const away = { borough: "Queens", photo_lot: { bbl: "4005910020", t: "abcdef0123456789" }, lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null };
      await act(async () => openPlaceAt(controller, { lat: 40.7644, lon: -73.9235 }, { fetch: answer(away) }));
      await act(async () => new Promise((r) => setTimeout(r, 0)));
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Block 591, Lot 20");
      expect(document.querySelector('[data-lot-photo="none"]')?.textContent).toBe("No 1940 photo for this lot");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("names another borough and says the census on the map is Manhattan's; outside the city it says so (task 25)", async () => {
    render(<PlaceCard />);
    const away = { borough: "Brooklyn", lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null };
    await act(async () => openPlaceAt(controller, { lat: 40.672, lon: -73.98 }, { fetch: answer(away) }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Brooklyn");
    expect(document.body.textContent).toContain(PLACE_TEXT.otherBoroughBody);
    expect(screen.queryByRole("button", { name: /See who lived here/ })).toBeNull();
    await act(async () => openPlaceAt(controller, { lat: 40.745, lon: -74.03 }, { fetch: answer({ ...away, borough: null }) }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(PLACE_TEXT.outsideCity);
    expect(document.body.textContent).toContain(PLACE_TEXT.outsideCityBody);
    // A Manhattan spot off the districts (a river) keeps its old words.
    await act(async () => openPlaceAt(controller, { lat: 40.76, lon: -74.0 }, { fetch: answer({ ...away, borough: "Manhattan" }) }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(PLACE_TEXT.outside);
  });

  it("says the spot couldn't be looked up when the Here_Route fails, and closes with Escape", async () => {
    render(<PlaceCard />);
    const fail = vi.fn(async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    await act(async () => openPlaceAt(controller, { lat: 40.72, lon: -73.99 }, { fetch: fail }));
    expect(document.body.textContent).toContain(PLACE_TEXT.error);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(controller.getState().card.kind).toBe("none");
  });
});

describe("neighbourhood and Nearest_Landmark (Req 44.1)", () => {
  it("states the 1950 neighbourhood with today's name when it differs, and opens the Landmark_Card from the nearest landmark", async () => {
    const { neighbourhoodLine, landmarkLine } = await import("@/components/map/PlaceCard");
    expect(neighbourhoodLine({ name: "Lower East Side", name_today: "East Village" })).toBe("Neighbourhood in 1950: Lower East Side (nearest named area)");
    expect(neighbourhoodLine({ name: "Chelsea", name_today: null })).toBe("Neighbourhood in 1950: Chelsea (nearest named area)");
    expect(landmarkLine({ name: "Roxy Theatre", distance_m: 120 })).toBe("Nearest 1950 landmark: Roxy Theatre, 120 m");
    render(<PlaceCard />);
    const withExtras = { ...LOT, neighbourhood: { name: "Lower East Side", name_today: "East Village" }, landmark: { id: "roxy", name: "Roxy Theatre", distance_m: 120 } };
    await act(async () => openPlaceAt(controller, { lat: 40.727284, lon: -73.986641 }, { fetch: answer(withExtras) }));
    expect(document.body.textContent).toContain("Neighbourhood in 1950: Lower East Side (nearest named area)");
    fireEvent.click(screen.getByRole("button", { name: "Nearest 1950 landmark: Roxy Theatre, 120 m" }));
    expect(controller.getState().card).toEqual({ kind: "landmark", id: "roxy", openedBy: "nearest" });
  });
});
