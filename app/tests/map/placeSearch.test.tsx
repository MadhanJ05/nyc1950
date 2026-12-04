// @vitest-environment jsdom
// Place search (nyc-map task 31; Req 68): the Map_Search_Field finds Landmarks, Neighbourhoods and places by name, from
// the map's own Map_Data (the committed files under public/, read here as the browser would fetch them).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeItems, placeOptionName } from "@/components/Combobox/Combobox";
import { BlockWalk, retryThumbPath, type WalkLot } from "@/components/map/BlockWalk";
import { goToPlace } from "@/components/map/MapSearch";
import { MAP_SEARCH_TEXT, MapSearchField } from "@/components/map/MapSearchField";
import manifest from "@/lib/map/dataManifest.json";
import { resetPlaceIndex } from "@/lib/ui/placeLoad";
import { buildPlaceIndex, foldPlace, placeForEnter, queryPlaces, type PlaceHit, type PlaceIndex } from "@/lib/ui/placeSuggest";
import { MANHATTAN_MISREAD, query, type Suggestion } from "@/lib/ui/suggest";
import type { SuggestIndex } from "@/lib/ui/suggestIndex";

const PUBLIC = resolve(__dirname, "..", "..", "public");
const read = (rel: string): unknown => JSON.parse(readFileSync(join(PUBLIC, rel), "utf8"));
const m = manifest as unknown as Record<string, string>;
const mapData = (k: string) => read(join("map-data", m[k])) as never;

let INDEX: PlaceIndex;
const index = (): PlaceIndex => (INDEX ??= buildPlaceIndex(mapData("landmarks"), mapData("names"), mapData("places")));
const names = (text: string) => queryPlaces(index(), text).map((h) => h.name);

/** The browser's fetch of the app's own files: /suggest/* and /map-data/*, from public/. */
function serveOwnFiles() {
  const f = vi.fn(async (url: string) => {
    const path = String(url).split("?")[0].replace(/^\//, "");
    try {
      return new Response(readFileSync(join(PUBLIC, path), "utf8"), { status: 200 });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => resetPlaceIndex());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the Place_Index (Req 68.1, 68.2)", () => {
  it("finds Landmarks, Neighbourhoods, the Erased_Neighbourhood and places by the start of a word", () => {
    expect(names("Hotel Astor")[0]).toBe("Hotel Astor");
    // A word inside the name ranks after names that start with the text ("astor" -> Astoria, Astor Place first).
    expect(names("Battery Tunnel")[0]).toBe("Brooklyn–Battery Tunnel (under construction)");
    expect(names("astor").slice(0, 2)).toEqual(["Astoria", "Astor Place"]);
    expect(names("Ebbets")[0]).toBe("Ebbets Field");
    expect(names("Harlem")[0]).toBe("Harlem");
    expect(names("Apollo")).toContain("Apollo Theater");
    // What New Yorkers call it, and a Landmark's other name in brackets.
    expect(names("Penn Station")[0]).toBe("Pennsylvania Station");
    expect(names("Grand Central")[0]).toBe("Grand Central Terminal");
    expect(names("Hotel Pennsylvania")[0]).toBe("Hotel Statler (built as the Hotel Pennsylvania)");
  });

  it("says what each place is", () => {
    const astor = queryPlaces(index(), "Hotel Astor")[0];
    expect(astor).toMatchObject({ kind: "landmark", detail: "1950 landmark · Hotel", landmarkId: "hotel-astor" });
    expect(queryPlaces(index(), "Ebbets")[0].detail).toBe("Ballpark");
    expect(queryPlaces(index(), "LaGuardia")[0].detail).toBe("Airfield");
    // A building lands where a tapped lot opens; a large site a little further out; an island whole.
    expect(queryPlaces(index(), "Hotel Astor")[0].zoom).toBe(17);
    expect(queryPlaces(index(), "Polo Grounds")[0].zoom).toBe(16);
    expect(queryPlaces(index(), "Welfare Island")[0].zoom).toBe(14);
    // San Juan Hill comes first (its clearance was the Lincoln Square renewal); the 1950 square is listed too.
    expect(queryPlaces(index(), "Lincoln Square").map((h) => `${h.name} · ${h.detail}`)).toEqual(["San Juan Hill · Erased for Lincoln Center", "Lincoln Square · Square"]);
    expect(queryPlaces(index(), "Ellis")[0].detail).toBe("Island");
    expect(queryPlaces(index(), "Rockefeller Center")[0].detail).toBe("1950 landmark · Building");
    expect(queryPlaces(index(), "Harlem")[0]).toMatchObject({ kind: "neighbourhood", detail: "1950 neighbourhood", landmarkId: "harlem" });
  });

  it("finds San Juan Hill by its own name and by what replaced it, and opens its page", () => {
    for (const q of ["San Juan", "Lincoln Center"]) {
      const hit = queryPlaces(index(), q)[0];
      expect(hit).toMatchObject({ name: "San Juan Hill", kind: "erased", href: "/erased/san-juan-hill", detail: "Erased for Lincoln Center" });
    }
  });

  it("finds a 1950 Neighbourhood by its present-day name and says so", () => {
    const soho = queryPlaces(index(), "SoHo")[0];
    expect(soho.name).toMatch(/^Hell's Hundred Acres/);
    expect(soho.also).toBe("today: SoHo");
    expect(queryPlaces(index(), "Tribeca")[0]).toMatchObject({ name: "Washington Market (Lower West Side)", also: "today: Tribeca" });
    // Found by its own name, no "today" line.
    expect(queryPlaces(index(), "Hell's Hundred")[0].also).toBe("");
  });

  it("suggests no place for an address, under two letters, or a station under three", () => {
    expect(queryPlaces(index(), "74 E 7th St")).toEqual([]);
    expect(queryPlaces(index(), "1515 Broadway")).toEqual([]);
    expect(queryPlaces(index(), "h")).toEqual([]);
    expect(queryPlaces(index(), "ti").some((h) => h.kind === "station")).toBe(false);
    expect(queryPlaces(index(), "Times Sq").filter((h) => h.kind === "station")).toHaveLength(1);
    expect(queryPlaces(index(), "hotel")).toHaveLength(4);
    expect(foldPlace("Hell’s Kitchen & Co.")).toBe("hells kitchen and co");
  });

  it("goes to a place on Enter only for a whole name, never a station or a street-named place", () => {
    expect(placeForEnter(index(), "Hotel Astor")?.landmarkId).toBe("hotel-astor");
    expect(placeForEnter(index(), "hotel astor ")?.landmarkId).toBe("hotel-astor");
    expect(placeForEnter(index(), "Lincoln Center")?.href).toBe("/erased/san-juan-hill");
    expect(placeForEnter(index(), "Central Park")?.kind).toBe("park");
    expect(placeForEnter(index(), "Hotel Ast")).toBeNull();
    expect(placeForEnter(index(), "Broadway")).toBeNull();
    expect(placeForEnter(index(), "74 E 7th St")).toBeNull();
    expect(placeForEnter(null, "Hotel Astor")).toBeNull();
  });
});

describe("the street Suggestions (found on the live site 3 Dec 2026)", () => {
  it("leaves out misread district descriptions in Manhattan, and keeps Boston's N. and S. streets", () => {
    const ptr = read("suggest/current.json") as { file: string };
    const idx = read(join("suggest", ptr.file)) as SuggestIndex;
    expect(query(idx, "350 W. 137", "manhattan").some((s) => s.street.includes("Lenox"))).toBe(false);
    expect(query(idx, "350 5th Ave", "manhattan").map((s) => s.street)).not.toContain("W. 137th 5th Ave. W. 136th Lenox Ave");
    expect(MANHATTAN_MISREAD.test("W. 137th 5th Ave. W. 136th Lenox Ave")).toBe(true);
    expect(MANHATTAN_MISREAD.test("Franklin D. Roosevelt Dr")).toBe(false);
    expect(query(idx, "N. Russell", "boston").some((s) => s.street === "N. Russell")).toBe(true);
  });
});

describe("the suggestion list (Req 68.3)", () => {
  const street = (name: string): Suggestion => ({ house: "", street: name, city: "manhattan", cityLabel: "Manhattan", vanished: false, also: "" });
  const place = (name: string, kind: PlaceHit["kind"]): PlaceHit => ({ name, kind, detail: kind, also: "", lon: 0, lat: 0, zoom: 15 });
  it("puts whole areas and Landmarks before the streets, stations and other places after, eight at most", () => {
    const items = mergeItems([street("Broadway"), street("E Broadway")], [place("Broadway Theatre", "place"), place("Harlem", "neighbourhood")]);
    expect(items.map((i) => (i.type === "street" ? i.s.street : i.p.name))).toEqual(["Harlem", "Broadway", "E Broadway", "Broadway Theatre"]);
    expect(mergeItems(Array.from({ length: 8 }, (_, i) => street(`S${i}`)), [place("A", "landmark")])).toHaveLength(8);
    expect(placeOptionName({ ...place("Hell's Hundred Acres", "neighbourhood"), detail: "1950 neighbourhood", also: "today: SoHo" })).toBe(
      "Hell's Hundred Acres, 1950 neighbourhood, today: SoHo",
    );
  });
});

describe("MapSearchField with places", () => {
  async function typeIn(text: string) {
    const input = screen.getByLabelText(MAP_SEARCH_TEXT.label);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: text } });
    return input;
  }

  it("suggests a Landmark, and choosing it goes there without a Search", async () => {
    serveOwnFiles();
    const onSubmit = vi.fn();
    const onPlace = vi.fn();
    render(<MapSearchField onSubmit={onSubmit} onPlace={onPlace} />);
    const input = await typeIn("Hotel Ast");
    const option = await screen.findByRole("option", { name: "Hotel Astor, 1950 landmark · Hotel" });
    expect(option.getAttribute("data-place-kind")).toBe("landmark");
    fireEvent.click(option);
    expect(onPlace).toHaveBeenCalledTimes(1);
    expect(onPlace.mock.calls[0][0]).toMatchObject({ name: "Hotel Astor", landmarkId: "hotel-astor" });
    expect((input as HTMLInputElement).value).toBe("Hotel Astor");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("sends a whole place name with Enter to the place, and an address to the Search", async () => {
    serveOwnFiles();
    const onSubmit = vi.fn();
    const onPlace = vi.fn();
    render(<MapSearchField onSubmit={onSubmit} onPlace={onPlace} />);
    await typeIn("Harlem");
    await screen.findByRole("option", { name: "Harlem, 1950 neighbourhood" });
    fireEvent.submit(screen.getByRole("form"));
    expect(onPlace.mock.calls[0][0]).toMatchObject({ name: "Harlem", landmarkId: "harlem" });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(MAP_SEARCH_TEXT.label), { target: { value: "74 E 7th St" } });
    fireEvent.submit(screen.getByRole("form"));
    expect(onSubmit).toHaveBeenLastCalledWith({ address: "74 E 7th St", city: "Manhattan" });
    expect(onPlace).toHaveBeenCalledTimes(1);
  });

  it("suggests streets only when the field has no place handler", async () => {
    const f = serveOwnFiles();
    render(<MapSearchField onSubmit={() => undefined} />);
    await typeIn("Broadway");
    await screen.findByRole("option", { name: /^Broadway, Manhattan/ });
    expect(document.querySelector("[data-place-kind]")).toBeNull();
    expect(f.mock.calls.some(([u]) => String(u).startsWith("/map-data/"))).toBe(false);
  });
});

describe("goToPlace (Req 68.5)", () => {
  it("opens an Erased_Neighbourhood's page", () => {
    const assign = vi.fn();
    const orig = window.location;
    Object.defineProperty(window, "location", { value: { ...orig, assign }, writable: true });
    goToPlace({ name: "San Juan Hill", kind: "erased", detail: "", also: "", lon: 0, lat: 0, zoom: 15, href: "/erased/san-juan-hill" });
    expect(assign).toHaveBeenCalledWith("/erased/san-juan-hill");
    Object.defineProperty(window, "location", { value: orig, writable: true });
  });

  it("flies to a Landmark and tells the Panel to open its card", async () => {
    const cards: unknown[] = [];
    const on = (e: Event) => cards.push((e as CustomEvent).detail);
    window.addEventListener("po:card", on);
    goToPlace({ name: "Hotel Astor", kind: "landmark", detail: "", also: "", lon: -73.9864, lat: 40.7577, zoom: 16, landmarkId: "hotel-astor" });
    await waitFor(() => expect(cards).toHaveLength(1));
    window.removeEventListener("po:card", on);
    expect(cards[0]).toMatchObject({ kind: "landmark", id: "hotel-astor" });
    const ctl = await import("@/lib/map/controller");
    const fly = ctl.getMapController({ camera: { lon: 0, lat: 0, zoom: 10 } }).lastFly();
    expect(fly?.camera).toEqual({ lon: -73.9864, lat: 40.7577, zoom: 16 });
    expect(fly?.options.announce).toBe("Map moved to Hotel Astor");
  });
});

describe("the Block_Walk filmstrip (Req 67.4)", () => {
  it("asks once more for a thumbnail that failed", async () => {
    const lot = (n: number): WalkLot => ({
      bbl: `101016${String(n).padStart(4, "0")}`,
      lot: n,
      title: null,
      t: "0123456789abcdef",
      thumb: `/api/photo/thumb?io=IO_00000000-0000-0000-0000-${String(n).padStart(12, "0")}&t=fedcba9876543210`,
    });
    const lots = [lot(1), lot(36)];
    vi.stubGlobal("fetch", vi.fn(async (_url: string) => new Response(JSON.stringify({ boro: 1, block: 1016, lots }), { status: 200 })));
    render(<BlockWalk bbl="1010160036" token={null} place="Hotel Astor" onClose={() => undefined} />);
    await waitFor(() => expect(document.querySelector("[data-block-walk]")?.getAttribute("data-block-walk")).toBe("ready"));
    const first = () => document.querySelector("[data-walk-index='0'] img") as HTMLImageElement;
    expect(first().getAttribute("src")).toBe(lots[0].thumb);
    vi.useFakeTimers();
    act(() => {
      fireEvent.error(first());
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(first().getAttribute("src")).toBe(retryThumbPath(lots[0].thumb));
    expect(first().getAttribute("src")).toMatch(/&r=1$/);
    // Once only: a second failure leaves it.
    act(() => {
      fireEvent.error(first());
      vi.advanceTimersByTime(5000);
    });
    expect(first().getAttribute("src")).toMatch(/&r=1$/);
  });
});
