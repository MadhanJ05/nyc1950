// @vitest-environment jsdom
// The Bottom_Sheet handle (nyc-map task 14.3; Requirements 26.2 to 26.6, 26.10).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetHandle } from "@/components/map/SheetHandle";
import { sheetScroll } from "@/lib/map/sheet";

let mobile = true;
let reduced = false;
const scrollTo = vi.fn((o: ScrollToOptions) => {
  Object.defineProperty(window, "scrollY", { value: o.top ?? 0, configurable: true });
  window.dispatchEvent(new Event("scroll"));
});

beforeEach(() => {
  mobile = true;
  reduced = false;
  scrollTo.mockClear();
  Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  window.matchMedia = ((q: string) => ({ matches: q.includes("max-width") ? mobile : q.includes("reduce") ? reduced : false })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

describe("SheetHandle", () => {
  it("is named Show more, steps peek -> half -> full -> peek, and is expanded only in full", () => {
    render(<SheetHandle />);
    const h = screen.getByRole("button", { name: "Show more" });
    expect(h.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(h);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: sheetScroll("half", 844), behavior: "smooth" });
    expect(h.getAttribute("data-sheet")).toBe("half");
    fireEvent.click(h);
    expect(h.getAttribute("data-sheet")).toBe("full");
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(h);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });
    expect(h.getAttribute("data-sheet")).toBe("peek");
  });

  it("moves at once under reduced motion", () => {
    reduced = true;
    render(<SheetHandle />);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: sheetScroll("half", 844), behavior: "auto" });
  });

  it("goes to half from peek when a Search starts or a card opens, not when a card closes or above 900 px", () => {
    render(<SheetHandle />);
    act(() => void window.dispatchEvent(new CustomEvent("po:card", { detail: { kind: "none" } })));
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => void window.dispatchEvent(new CustomEvent("po:card", { detail: { kind: "place" } })));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: sheetScroll("half", 844), behavior: "smooth" });
    act(() => void window.scrollTo({ top: 0 }));
    scrollTo.mockClear();
    act(() => void window.dispatchEvent(new Event("po:search-start")));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    mobile = false;
    act(() => void window.scrollTo({ top: 0 }));
    scrollTo.mockClear();
    act(() => void window.dispatchEvent(new CustomEvent("po:card", { detail: { kind: "landmark" } })));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
