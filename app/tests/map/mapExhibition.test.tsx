// @vitest-environment jsdom
// The Map_Exhibition (nyc-map tasks 15.1, 15.3, 15.4; Requirements 24.1 to 24.3, 24.7, 24.9, 24.10).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapExhibition } from "@/components/map/MapExhibition";
import { PLACE_TEXT, PlaceCard, placeActionTarget } from "@/components/map/PlaceCard";
import { backLabel } from "@/lib/map/backLabel";
import { DIVIDER_START, getMapController } from "@/lib/map/controller";
import { openPlaceAt } from "@/lib/map/place";
import type { HereResponse } from "@/lib/here/here";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);
const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });

const LOT: HereResponse = {
  lot: { bbl: "1011560001", address: "200 W 63rd St", search_address: "200 W 63rd St, Manhattan", year: 1962, approximate: false, conflict: false, lat: 40.7735, lon: -73.9875, name_1950: null, range_lowest: null } as HereResponse["lot"],
  districts: [{ ed: "31-330", sides: ["W. 63rd", "Amsterdam Ave", "W. 62nd", "West End Ave"] }],
  neighbourhood: null,
  landmark: null,
  vanished: null,
};
const answer = (a: HereResponse) => vi.fn(async () => new Response(JSON.stringify(a), { status: 200 })) as unknown as typeof fetch;

const RING: [number, number][] = [
  [-73.99, 40.77],
  [-73.98, 40.77],
  [-73.98, 40.775],
  [-73.99, 40.77],
];

describe("MapExhibition", () => {
  it("draws the Showcase_EDs, sets the Divider to 50 and jumps (no Flight) to the Frame_Box", async () => {
    const heard = vi.fn();
    const off = controller.onFlyRequest(heard);
    render(<MapExhibition districts={[{ ed: "31-330", sides: ["W. 63rd"], geometry: { type: "Polygon", coordinates: [RING] } }]} />);
    await waitFor(() => expect(heard).toHaveBeenCalled());
    off();
    expect(heard.mock.calls[0][0].options.reducedMotion).toBe(true);
    expect(controller.getState().divider).toBe(DIVIDER_START.exhibition);
    expect(controller.getState().overlay.districts.map((d) => d.ed)).toEqual(["31-330"]);
    expect(controller.getState().overlay.pin).toBeNull();
    // Nothing from a person: the overlay holds districts only.
    expect(JSON.stringify(controller.getState().overlay)).not.toMatch(/name|household|race/i);
  });
});

describe("cards on the Map_Exhibition", () => {
  it("offer 'Back to San Juan Hill', which closes the card; other worlds have no back link", async () => {
    render(<PlaceCard world="exhibition" segments={["erased", "san-juan-hill"]} />);
    await act(async () => openPlaceAt(controller, { lat: 40.7735, lon: -73.9875 }, { fetch: answer(LOT) }));
    const back = screen.getByRole("button", { name: PLACE_TEXT.back });
    fireEvent.click(back);
    expect(controller.getState().card.kind).toBe("none");
    cleanup();
    render(<PlaceCard />);
    await act(async () => openPlaceAt(controller, { lat: 40.7735, lon: -73.9875 }, { fetch: answer(LOT) }));
    expect(screen.queryByRole("button", { name: PLACE_TEXT.back })).toBeNull();
  });

  it("send the Place_Action to the Map_Record off Map_Home, where no search field listens", async () => {
    expect(placeActionTarget("home", "74 E 7th St, Manhattan")).toEqual({ kind: "search" });
    expect(placeActionTarget("exhibition", "200 W 63rd St, Manhattan")).toEqual({ kind: "record", href: "/record/manhattan/200-W-63rd-St" });
    expect(placeActionTarget("record", "74 E 7th St")).toEqual({ kind: "record", href: "/record/manhattan/74-E-7th-St" });
    render(<PlaceCard world="exhibition" />);
    await act(async () => openPlaceAt(controller, { lat: 40.7735, lon: -73.9875 }, { fetch: answer(LOT) }));
    const link = screen.getByRole("link", { name: /See who lived here/ });
    expect(link.getAttribute("href")).toBe("/record/manhattan/200-W-63rd-St");
  });
});

describe("routes", () => {
  const root = join(__dirname, "..", "..", "src", "app");
  it("serves San Juan Hill in the (map) group and keeps only the West End on erased/[hood]", () => {
    const page = readFileSync(join(root, "(map)", "erased", "san-juan-hill", "page.tsx"), "utf8");
    expect(page).toMatch(/revalidate = 3600/);
    expect(page).toMatch(/ExhibitionView/);
    expect(page).toMatch(/loadStreetIndex/);
    expect(page).not.toMatch(/anthropic|fetch\(/i);
    const old = readFileSync(join(root, "erased", "[hood]", "page.tsx"), "utf8");
    expect(old).toMatch(/hood !== "san-juan-hill"/);
  });

  it("links no Map_App screen to the Boston West End page (Req 25.2)", () => {
    const dirs = [join(__dirname, "..", "..", "src", "components", "map"), join(root, "(map)")];
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name)) files.push(p);
      }
    };
    dirs.forEach(walk);
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/erased\/west-end/);
  });
});

describe("backLabel (Req 24.9, 18.14)", () => {
  it("goes back to San Juan Hill, to the record's address, or nowhere on Map_Home", () => {
    expect(backLabel(["erased", "san-juan-hill"])).toBe("Back to San Juan Hill");
    expect(backLabel(["record", "manhattan", "74-E-7th-St"])).toBe("Back to 74 East 7th Street");
    expect(backLabel([])).toBeUndefined();
  });
});
