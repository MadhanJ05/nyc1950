// @vitest-environment jsdom
// The Share button (nyc-map tasks 9.15, 9.16; Requirements 34.8, 52.9, 52.10, 33.7).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHARE_TEXT, ShareButton, URL_FLUSH_EVENT } from "@/components/map/ShareButton";
import { URL_FLUSH_EVENT as WRITER_EVENT } from "@/lib/map/urlSync";

const URL_NOW = "/?at=40.72680,-73.98620,17z&place=1004480021";
beforeEach(() => window.history.replaceState(null, "", URL_NOW));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShareButton", () => {
  it("flushes the Camera_URL write, copies the absolute URL and says Link copied", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const flushed = vi.fn();
    window.addEventListener(URL_FLUSH_EVENT, flushed);
    render(<ShareButton />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share" })));
    expect(flushed).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${URL_NOW}`);
    expect(screen.getByRole("status").textContent).toBe(SHARE_TEXT.copied);
    expect(screen.queryByRole("textbox")).toBeNull();
    window.removeEventListener(URL_FLUSH_EVENT, flushed);
  });

  for (const [name, nav] of [
    ["no clipboard API", {}],
    ["a rejected write", { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } }],
  ] as const) {
    it(`with ${name}, shows the same URL in a focused, fully selected read-only field`, async () => {
      vi.stubGlobal("navigator", nav);
      render(<ShareButton />);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share" })));
      const field = screen.getByRole("textbox", { name: SHARE_TEXT.field }) as HTMLInputElement;
      expect(field.value).toBe(`${window.location.origin}${URL_NOW}`);
      expect(field.readOnly).toBe(true);
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
      expect(screen.getByRole("status").textContent).toBe("");
    });
  }

  it("uses the event the Camera_URL writer listens for, and is no choice control", () => {
    expect(URL_FLUSH_EVENT).toBe(WRITER_EVENT);
    render(<ShareButton />);
    const b = screen.getByRole("button", { name: "Share" });
    expect(b.hasAttribute("aria-pressed")).toBe(false);
    expect(b.closest("[data-choice]")).toBeNull();
  });
});
