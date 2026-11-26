// @vitest-environment jsdom
// The Landmarks_In_View (nyc-map tasks 7.14, 7.15; Requirements 51.1 to 51.5).
import fc from "fast-check";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IN_VIEW_TEXT, LandmarksInView } from "@/components/map/LandmarksInView";
import { IN_VIEW_EVENT, IN_VIEW_MAX, landmarksInView, nearestScreenPoint, OPEN_LANDMARK_EVENT } from "@/lib/map/landmarksInView";

afterEach(cleanup);
const C = { x: 500, y: 400 };

describe("landmarksInView", () => {
  it("lists at most 12, nearest the centre first, each once, and counts the rest", () => {
    const feats = Array.from({ length: 15 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, fate: null, x: C.x + (15 - i) * 10, y: C.y }));
    const v = landmarksInView([...feats, { ...feats[0], x: C.x, y: C.y }], C, true);
    expect(v.kind).toBe("list");
    if (v.kind !== "list") return;
    expect(v.items).toHaveLength(IN_VIEW_MAX);
    expect(v.items[0].id).toBe("l0"); // its second, nearer rendering counts
    expect(v.items[1].id).toBe("l14");
    expect(v.more).toBe(3);
  });

  it("says none, or off", () => {
    expect(landmarksInView([], C, true)).toEqual({ kind: "none" });
    expect(landmarksInView([{ id: "a", name: "A", fate: null, x: 0, y: 0 }], C, false)).toEqual({ kind: "off" });
  });

  it("Property 31: Landmarks_In_View lists at most 12, nearest first (a linear scan), and counts the rest", () => {
    const f = fc.record({ id: fc.stringMatching(/^[a-e]$/), name: fc.constant("N"), fate: fc.constant(null), x: fc.integer({ min: 0, max: 1000 }), y: fc.integer({ min: 0, max: 800 }) });
    fc.assert(
      fc.property(fc.array(f, { maxLength: 30 }), (fs) => {
        const v = landmarksInView(fs, C, true);
        const best = new Map<string, number>();
        for (const x of fs) best.set(x.id, Math.min(best.get(x.id) ?? Infinity, Math.hypot(x.x - C.x, x.y - C.y)));
        const want = [...best.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
        if (want.length === 0) expect(v).toEqual({ kind: "none" });
        else expect(v.kind === "list" && v.items.map((i) => i.id)).toEqual(want.slice(0, IN_VIEW_MAX));
      }),
      { numRuns: 100 },
    );
  });

  it("takes a line's vertex nearest the centre", () => {
    const p = nearestScreenPoint({ type: "MultiLineString", coordinates: [[[0, 0], [10, 0]], [[4, 0]]] }, ([x, y]) => ({ x: x * 100, y: y * 100 }), { x: 390, y: 0 });
    expect(p).toEqual({ x: 400, y: 0 });
  });
});

describe("LandmarksInView", () => {
  it("shows nothing before the live map has sent a list", () => {
    render(<LandmarksInView />);
    expect(document.querySelector("[data-landmarks-in-view]")).toBeNull();
  });

  it("renders the heading, links named '{name}, 1950 landmark' with their fate, the rest, none and off, with no live region", () => {
    render(<LandmarksInView />);
    const send = (detail: unknown) => act(() => void window.dispatchEvent(new CustomEvent(IN_VIEW_EVENT, { detail })));
    send({ kind: "list", items: [{ id: "roxy", name: "Roxy Theatre", fate: "Demolished 1961" }], more: 4 });
    expect(screen.getByRole("heading", { name: IN_VIEW_TEXT.heading })).toBeTruthy();
    const link = screen.getByRole("link", { name: "Roxy Theatre, 1950 landmark" });
    expect(link.textContent).toBe("Roxy Theatre");
    expect(document.body.textContent).toContain("Demolished 1961");
    expect(document.body.textContent).toContain("and 4 more; zoom in to see them");
    expect(document.querySelector("[aria-live], [role=status]")).toBeNull();
    const opened = vi.fn();
    window.addEventListener(OPEN_LANDMARK_EVENT, (e) => opened((e as CustomEvent).detail));
    fireEvent.click(link);
    expect(opened).toHaveBeenCalledWith({ id: "roxy" });
    send({ kind: "none" });
    expect(document.body.textContent).toContain(IN_VIEW_TEXT.none);
    send({ kind: "off" });
    expect(document.body.textContent).toContain(IN_VIEW_TEXT.off);
  });
});
