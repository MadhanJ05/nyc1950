// @vitest-environment jsdom
// The Block_Walk (nyc-map task 30.4, 30.6; Req 67.4): every 1939–41 photo of a block in lot order, stepped with Previous /
// Next, ← →, or the filmstrip; wrapping round the block; the thumbnail first; the no-photos and failure lines; Escape
// closing the walk only, and focus back on "Walk the block".
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockWalk, blockPath, positionLine, startIndex, walkHeading, wrap, type WalkLot } from "@/components/map/BlockWalk";
import { LotPhoto } from "@/components/map/LotPhoto";
import { PHOTO_TEXT, WALK_TEXT, photoAlt } from "@/lib/photos/archive";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const lot = (n: number, title: string | null): WalkLot => ({
  bbl: `101016${String(n).padStart(4, "0")}`,
  lot: n,
  title,
  t: "0123456789abcdef",
  thumb: `/api/photo/thumb?io=IO_00000000-0000-0000-0000-${String(n).padStart(12, "0")}&t=fedcba9876543210`,
});
const LOTS = [lot(1, "1501 Broadway"), lot(36, "1515 Broadway"), lot(44, "200 West 44 Street"), lot(51, null)];

function answer(status: number, body: unknown) {
  const f = vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", f);
  return f;
}

const heading = () => document.querySelector("[data-walk-heading]")?.textContent;
const position = () => document.querySelector("[data-walk-position]")?.textContent;
const dialog = () => document.querySelector("[data-block-walk]") as HTMLDialogElement;

async function openAt(bbl: string, lots: WalkLot[] = LOTS) {
  const f = answer(200, { boro: 1, block: 1016, lots });
  const onClose = vi.fn();
  render(<BlockWalk bbl={bbl} token={null} place="Hotel Astor" onClose={onClose} />);
  await waitFor(() => expect(dialog().dataset.blockWalk).toBe("ready"));
  return { f, onClose };
}

describe("the Block_Walk's words and steps", () => {
  it("names the lot by its 1940 address, else its block and lot, and says where it is on the block", () => {
    expect(walkHeading(lot(44, "200 West 44 Street"))).toBe("200 West 44th Street");
    expect(walkHeading(lot(51, null))).toBe("Block 1016, Lot 51");
    expect(positionLine(lot(36, "x"), 1, 4)).toBe("Lot 36 · 2 of 4 on block 1016");
    expect(blockPath("1010160036", null)).toBe("/api/block?bbl=1010160036");
    expect(blockPath("3012020041", "0123456789abcdef")).toBe("/api/block?bbl=3012020041&t=0123456789abcdef");
  });

  it("starts at the card's lot, else the nearest lot number, and wraps round the block", () => {
    expect(startIndex(LOTS, "1010160044")).toBe(2);
    expect(startIndex(LOTS, "1010160040")).toBe(1);
    expect(startIndex(LOTS, "1010169999")).toBe(3);
    expect(wrap(4, 4)).toBe(0);
    expect(wrap(-1, 4)).toBe(3);
  });
});

describe("BlockWalk", () => {
  it("asks the Block_Route for the card's block and opens on the card's lot, with the credit", async () => {
    const { f } = await openAt("1010160036");
    expect(f.mock.calls[0][0]).toBe("/api/block?bbl=1010160036");
    expect(heading()).toBe("1515 Broadway");
    expect(position()).toBe("Lot 36 · 2 of 4 on block 1016");
    expect(dialog().getAttribute("aria-label")).toBe("Walk the block: Hotel Astor");
    expect(dialog().textContent).toContain(PHOTO_TEXT.caption);
    expect(dialog().textContent).toContain("Block 1016, Lot 36, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York");
    // The card's own lot reuses the card's URL (the HTTP cache has it); the filmstrip shows every lot, this one current.
    const full = document.querySelector("[data-walk-full]") as HTMLImageElement;
    expect(full.getAttribute("src")).toBe("/api/photo?bbl=1010160036&v=2");
    const thumbs = document.querySelectorAll("[data-walk-index]");
    expect(thumbs).toHaveLength(4);
    expect(thumbs[1].getAttribute("aria-current")).toBe("true");
    expect((thumbs[2].querySelector("img") as HTMLImageElement).alt).toBe("200 West 44th Street");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(WALK_TEXT.next);
  });

  it("steps with Next, Previous and the arrow keys, wraps from the last lot to the first, and announces each step", async () => {
    await openAt("1010160036");
    fireEvent.click(screen.getByRole("button", { name: WALK_TEXT.next }));
    expect(heading()).toBe("200 West 44th Street");
    expect(document.querySelector("[data-walk-said]")?.textContent).toBe("200 West 44th Street, 3 of 4");
    // Another lot's photo carries that lot's Photo_Token.
    expect((document.querySelector("[data-walk-full]") as HTMLImageElement).getAttribute("src")).toBe("/api/photo?bbl=1010160044&v=2&t=0123456789abcdef");
    fireEvent.keyDown(dialog(), { key: "ArrowRight" });
    expect(heading()).toBe("Block 1016, Lot 51");
    fireEvent.keyDown(dialog(), { key: "ArrowRight" });
    expect(heading()).toBe("1501 Broadway");
    fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
    expect(heading()).toBe("Block 1016, Lot 51");
    fireEvent.click(screen.getByRole("button", { name: WALK_TEXT.prev }));
    expect(position()).toBe("Lot 44 · 3 of 4 on block 1016");
  });

  it("jumps to a lot from the filmstrip", async () => {
    await openAt("1010160036");
    fireEvent.click(screen.getByRole("button", { name: "1501 Broadway" }));
    expect(heading()).toBe("1501 Broadway");
    expect(document.querySelectorAll("[data-walk-index]")[0].getAttribute("aria-current")).toBe("true");
  });

  it("shows the thumbnail at once and keeps it, with a note, when the full photo can't be had", async () => {
    await openAt("1010160036");
    fireEvent.click(screen.getByRole("button", { name: WALK_TEXT.next }));
    const thumb = document.querySelector("[aria-hidden='true'][src^='/api/photo/thumb']") as HTMLImageElement;
    expect(thumb.getAttribute("src")).toBe(LOTS[2].thumb);
    const full = document.querySelector("[data-walk-full]") as HTMLImageElement;
    expect(full.dataset.walkFull).toBe("loading");
    act(() => {
      fireEvent.error(full);
    });
    expect(document.querySelector("[data-walk-full]")).toBeNull();
    expect(dialog().textContent).toContain(WALK_TEXT.thumbOnly);
    // The small copy is now the photo: shown plain and named.
    const only = document.querySelector("[data-walk-thumb='only']") as HTMLImageElement;
    expect(only.getAttribute("src")).toBe(LOTS[2].thumb);
    expect(only.hasAttribute("aria-hidden")).toBe(false);
    expect(only.alt).toBe(photoAlt("200 West 44th Street"));
    // The next step starts with the full photo again.
    fireEvent.click(screen.getByRole("button", { name: WALK_TEXT.next }));
    expect(dialog().textContent).not.toContain(WALK_TEXT.thumbOnly);
  });

  it("says there are no other photos for a block of one lot or a 404, and that they couldn't load on a failure", async () => {
    answer(200, { boro: 1, block: 1016, lots: [lot(36, "1515 Broadway")] });
    render(<BlockWalk bbl="1010160036" token={null} place="Hotel Astor" onClose={() => undefined} />);
    await waitFor(() => expect(dialog().dataset.blockWalk).toBe("none"));
    expect(dialog().textContent).toContain(WALK_TEXT.none);
    const next = screen.getByRole("button", { name: WALK_TEXT.next });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    expect(dialog().dataset.blockWalk).toBe("none");
    cleanup();
    answer(404, { error: "not_found" });
    render(<BlockWalk bbl="1010160036" token={null} place="Hotel Astor" onClose={() => undefined} />);
    await waitFor(() => expect(dialog().dataset.blockWalk).toBe("none"));
    cleanup();
    answer(502, { error: "unavailable" });
    render(<BlockWalk bbl="1010160036" token={null} place="Hotel Astor" onClose={() => undefined} />);
    await waitFor(() => expect(dialog().dataset.blockWalk).toBe("error"));
    expect(dialog().textContent).toContain(WALK_TEXT.error);
  });

  it("closes on Escape without reaching the card under it", async () => {
    const { onClose } = await openAt("1010160036");
    const onWindow = vi.fn();
    window.addEventListener("keydown", onWindow);
    fireEvent.keyDown(dialog(), { key: "Escape" });
    window.removeEventListener("keydown", onWindow);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onWindow).not.toHaveBeenCalled();
  });
});

describe("Walk the block on the Lot_Photo", () => {
  it("opens the walk from under the photo and gives focus back to the button when it closes", async () => {
    answer(200, { boro: 1, block: 1016, lots: LOTS });
    render(<LotPhoto bbl="1010160036" place="Hotel Astor" />);
    const open = screen.getByRole("button", { name: WALK_TEXT.open });
    expect(open.hasAttribute("data-walk-open")).toBe(true);
    await act(async () => {
      fireEvent.click(open);
    });
    await waitFor(() => expect(dialog().dataset.blockWalk).toBe("ready"));
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(document.querySelector("[data-block-walk]")).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it("offers the walk under the no-photo line too: a lot with no photo can stand on a photographed block", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"no_photo"}', { status: 404 })));
    render(<LotPhoto bbl="1011340001" place="60 Columbus Avenue" />);
    await act(async () => {
      fireEvent.error(document.querySelector("[data-lot-photo] img") as HTMLImageElement);
    });
    expect(document.querySelector("[data-lot-photo]")?.textContent).toBe(PHOTO_TEXT.none);
    expect(screen.getByRole("button", { name: WALK_TEXT.open })).toBeTruthy();
  });
});
