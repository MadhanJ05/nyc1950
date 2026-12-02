// @vitest-environment jsdom
// The Landmark_Card (nyc-map task 7.18; Requirements 50.1, 50.3, 31.8, 31.9): every line in order, the medium-confidence
// line, the route line, the sources as links named by title, and close (button and Escape) with focus back on the map.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const PENN = {
  id: "penn", name: "Pennsylvania Station", title: "Pennsylvania Station", today: "Madison Square Garden", kind: "station",
  status_1950: "operating", fate: "Demolished 1963–66", built: "1910", note: "The great hall of the Pennsylvania Railroad.",
  confidence: "medium", min_zoom: 14,
  sources: JSON.stringify([{ title: "Pennsylvania Station — Wikipedia", url: "https://en.wikipedia.org/wiki/Pennsylvania_Station_(1910%E2%80%931963)" }, { title: "NYC LPC", url: "https://www.nyc.gov/lpc" }]),
};
const ASTOR = { ...PENN, id: "astor", name: "Hotel Astor", title: "Hotel Astor", kind: "hotel", confidence: "high", photo: "1010160036", sources: JSON.stringify([{ title: "Astor", url: "https://example.org/astor" }]) };
const EL = { ...PENN, id: "el", name: "Third Avenue El", title: "Third Avenue El", today: null, status_1950: "standing", built: null, note: null, confidence: "high", from_route: true, fate: "Closed 1955", sources: JSON.stringify([{ title: "El", url: "https://example.org/el" }]) };

let mod: typeof import("@/components/map/LandmarkCard");
let ctl: typeof import("@/lib/map/controller");
beforeEach(async () => {
  vi.resetModules();
  const fc = {
    features: [
      { properties: PENN, geometry: { type: "Point", coordinates: [-73.9931, 40.7503] } },
      { properties: EL, geometry: { type: "MultiLineString", coordinates: [[[-73.99, 40.72], [-73.98, 40.73]]] } },
      { properties: ASTOR, geometry: { type: "Point", coordinates: [-73.98639, 40.75778] } },
    ],
  };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fc), { status: 200 })));
  mod = await import("@/components/map/LandmarkCard");
  ctl = await import("@/lib/map/controller");
});

async function open(id: string) {
  const controller = ctl.getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
  const canvas = document.createElement("div");
  canvas.setAttribute("data-map-island", "");
  const c = document.createElement("canvas");
  c.tabIndex = 0;
  canvas.appendChild(c);
  document.body.appendChild(canvas);
  const view = render(<mod.LandmarkCard />);
  act(() => controller.openCard({ kind: "landmark", id, openedBy: "tap" }));
  await waitFor(() => expect(screen.getByRole("heading", { level: 2 }).textContent).not.toBe(mod.LANDMARK_TEXT.loading));
  return { controller, canvas: c, view };
}

describe("the Landmark_Card", () => {
  it("shows, top to bottom, the name, Today, the April 1950 state, Built, the fate, the note, the medium line and the sources (no Compare since 30 Nov 2026)", async () => {
    await open("penn");
    const card = document.querySelector("[data-landmark-card]")!;
    const lines = [...card.querySelectorAll("h2, p:not(.label), li a, button[data-compare-action]")].map((el) => el.textContent).filter((t) => t !== "");
    expect(lines).toEqual([
      "Pennsylvania Station",
      "Today: Madison Square Garden",
      "Operating in April 1950",
      "Built 1910",
      "Demolished 1963–66",
      "The great hall of the Pennsylvania Railroad.",
      mod.LANDMARK_TEXT.medium,
      "Pennsylvania Station — Wikipedia",
      "NYC LPC",
    ]);
    expect(card.querySelector("[data-compare-action]")).toBeNull();
    const links = screen.getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Pennsylvania Station — Wikipedia", "https://en.wikipedia.org/wiki/Pennsylvania_Station_(1910%E2%80%931963)"],
      ["NYC LPC", "https://www.nyc.gov/lpc"],
    ]);
  });

  it("shows a Landmark's own 1939–41 photo under its name when the Landmark_Photo_Table lists one, and none otherwise (task 28)", async () => {
    const { view } = await open("astor");
    const card = document.querySelector("[data-landmark-card]")!;
    const heading = card.querySelector("h2")!;
    const slot = heading.nextElementSibling!;
    const img = slot.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/api/photo?bbl=1010160036&v=2");
    expect(img.getAttribute("alt")).toBe("Hotel Astor, photographed by the city tax department, 1939–41");
    expect(slot.textContent).toContain("Photographed 1939–41 · Courtesy of the Municipal Archives, City of New York");
    view.unmount();
    await open("penn");
    expect(document.querySelector("[data-landmark-card] [data-lot-photo]")).toBeNull();
  });

  it("gives a route Landmark the route line, and no Today, Built, note or medium line it does not hold", async () => {
    await open("el");
    const text = document.querySelector("[data-landmark-card]")!.textContent!;
    expect(text).toContain(mod.LANDMARK_TEXT.route);
    expect(text).toContain("Standing in April 1950");
    expect(text).not.toMatch(/Today:|Built |less certain/);
  });

  it("closes with its button or Escape and returns focus to the map", async () => {
    const { controller, canvas } = await open("penn");
    fireEvent.click(screen.getByRole("button", { name: mod.LANDMARK_TEXT.close }));
    expect(controller.getState().card.kind).toBe("none");
    expect(document.activeElement).toBe(canvas);
    act(() => controller.openCard({ kind: "landmark", id: "penn", openedBy: "tap" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Pennsylvania Station"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(controller.getState().card.kind).toBe("none");
  });
});
