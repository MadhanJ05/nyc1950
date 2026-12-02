// @vitest-environment jsdom
// The Lot_Photo on the Place_Card (nyc-map task 23.2; Req 62.3 to 62.6): frame, credit, the whole photo in a dialog,
// the no-photo and failure lines, and Escape closing only the photo.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LotPhoto } from "@/components/map/LotPhoto";
import { RecordPanel } from "@/components/map/RecordPanel";
import { fetchLotYear } from "@/lib/lot/lotClient";
import { foundResult, VERSIONS } from "../ui/recordFixture";
import { PlaceCard } from "@/components/map/PlaceCard";
import type { HereResponse } from "@/lib/here/here";
import { getMapController } from "@/lib/map/controller";
import { openPlaceAt } from "@/lib/map/place";
import { PHOTO_TEXT } from "@/lib/photos/archive";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LOT: HereResponse = {
  lot: { bbl: "1004480021", address: "74 E 7th St", search_address: "74 E 7th St, Manhattan", year: 1897, approximate: false, conflict: false, lat: 40.72728, lon: -73.98664, name_1950: null, range_lowest: null },
  districts: [{ ed: "31-533", sides: ["E. 7th", "1st Ave", "E. 6th"] }],
  neighbourhood: null,
  landmark: null,
  vanished: null,
};

const frame = () => document.querySelector("[data-lot-photo]") as HTMLElement;
const img = () => document.querySelector("[data-lot-photo] img") as HTMLImageElement;

describe("LotPhoto", () => {
  it("shows the lot's photo in a fixed frame with the credit, then the whole photo with the full credit", () => {
    render(<LotPhoto bbl="1004480021" place="74 East 7th Street" />);
    expect(frame().dataset.lotPhoto).toBe("loading");
    expect(img().getAttribute("src")).toBe("/api/photo?bbl=1004480021&v=2");
    expect(img().alt).toBe("74 East 7th Street, photographed by the city tax department, 1939–41");
    expect(img().getAttribute("width")).toBe("900");
    expect(document.body.textContent).toContain(PHOTO_TEXT.caption);
    fireEvent.load(img());
    expect(frame().dataset.lotPhoto).toBe("loaded");
    const open = screen.getByRole("button", { name: /See the full 1940 photo/ });
    fireEvent.click(open);
    const dialog = document.querySelector("[data-lot-photo-dialog]") as HTMLDialogElement;
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.textContent).toContain("Block 448, Lot 21, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York");
    const link = screen.getByRole("link", { name: PHOTO_TEXT.archiveLink });
    expect(link.getAttribute("href")).toBe("https://nycrecords.access.preservica.com/?s=nynyma_rec0040_1_00448_0021%2A");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(document.querySelector("[data-lot-photo-dialog]")).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it("says there is no 1940 photo when the route answers 404, and that it couldn't load on a failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"no_photo"}', { status: 404 })));
    render(<LotPhoto bbl="1004127501" place="180 Orchard Street" />);
    await act(async () => {
      fireEvent.error(img());
    });
    expect(frame().dataset.lotPhoto).toBe("none");
    expect(frame().textContent).toBe(PHOTO_TEXT.none);
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"unavailable"}', { status: 502 })));
    render(<LotPhoto bbl="1004480040" place="331 East 6th Street" />);
    await act(async () => {
      fireEvent.error(img());
    });
    expect(frame().textContent).toBe(PHOTO_TEXT.error);
  });
});

describe("the Place_Card's photo", () => {
  const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
  const answer = (a: HereResponse) => vi.fn(async () => new Response(JSON.stringify(a), { status: 200 })) as unknown as typeof fetch;

  it("keeps the frame while looking up, shows the lot's photo with the heading, and none without a lot", async () => {
    render(<PlaceCard />);
    let settle: (r: Response) => void = () => undefined;
    const slow = vi.fn(() => new Promise<Response>((r) => (settle = r))) as unknown as typeof fetch;
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = openPlaceAt(controller, { lat: 40.72728, lon: -73.98664 }, { fetch: slow });
    });
    expect(frame().dataset.lotPhoto).toBe("pending");
    await act(async () => {
      settle(new Response(JSON.stringify(LOT), { status: 200 }));
      await done;
    });
    expect(img().getAttribute("src")).toBe("/api/photo?bbl=1004480021&v=2");
    const card = document.querySelector("[data-place-card]") as HTMLElement;
    // After the heading in the DOM (the Bottom_Sheet shows the name first); CSS order puts it above from 900 px.
    const order = [...card.querySelectorAll("[data-lot-photo], h2")].map((e) => e.tagName);
    expect(order).toEqual(["H2", "FIGURE"]);
    await act(async () => openPlaceAt(controller, { lat: 40.7, lon: -74.0 }, { fetch: answer({ ...LOT, lot: null }) }));
    expect(frame()).toBeNull();
  });

  it("closes the photo, not the card, on Escape", async () => {
    render(<PlaceCard />);
    await act(async () => openPlaceAt(controller, { lat: 40.72728, lon: -73.98664 }, { fetch: answer(LOT) }));
    fireEvent.load(img());
    fireEvent.click(screen.getByRole("button", { name: /See the full 1940 photo/ }));
    const dialog = document.querySelector("[data-lot-photo-dialog]") as HTMLDialogElement;
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(document.querySelector("[data-lot-photo-dialog]")).toBeNull();
    expect(controller.getState().card.kind).toBe("place");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(controller.getState().card.kind).toBe("none");
  });
});

describe("the Record_Panel's photo (Req 62.4)", () => {
  const props = { address: "74 E 7th St", city: "manhattan" as const, result: foundResult(), resolve: null, notices: [], service: null, versions: VERSIONS };

  it("renders the lot's photo in the server markup, under the heading, when the server read the Lot_Match", () => {
    const html = renderToStaticMarkup(<RecordPanel {...props} rendering="server" lot={{ year: 1897, approximate: false, conflict: false, bbl: "1004480021" }} />);
    expect(html).toContain('src="/api/photo?bbl=1004480021&amp;v=2"');
    expect(html.indexOf("data-lot-photo")).toBeGreaterThan(html.indexOf("record-heading"));
  });

  it("shows no photo without a BBL, and none for Boston", () => {
    expect(renderToStaticMarkup(<RecordPanel {...props} rendering="server" lot={{ year: 1897, approximate: false, conflict: false }} />)).not.toContain("data-lot-photo");
    expect(renderToStaticMarkup(<RecordPanel {...props} city="boston" rendering="server" lot={{ year: 1897, approximate: false, conflict: false, bbl: "1004480021" }} />)).not.toContain("data-lot-photo");
  });

  it("takes the BBL from the Lot_Route after a client Search", async () => {
    const body = { year: 1897, approximate: false, conflict: false, bbl: "1004480021" };
    const f = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchLotYear("74 E 7th St", { fetch: f })).toEqual(body);
    const bad = vi.fn(async () => new Response(JSON.stringify({ ...body, bbl: "x" }), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchLotYear("74 E 7th St", { fetch: bad })).toEqual({ year: 1897, approximate: false, conflict: false });
  });
});
