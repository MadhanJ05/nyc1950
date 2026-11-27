// The entrance of a Search's overlay (nyc-map task 8.3; Req 17.5; owner decision 27 Nov 2026): the overlay layers
// fade from 0 over 500 ms, then the Pin from 0.6 of its opacity over 300 ms, each back to its own style value; nothing
// under reduced motion; a fake map records the paint calls.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fadeInOverlay, OVERLAY_ENTRANCE } from "@/lib/map/overlay";

function fakeMap() {
  const calls: [string, string, unknown][] = [];
  const types: Record<string, string> = { "search-district-fill": "fill", "search-district-line": "line", pin: "circle", "pin-estimated": "symbol" };
  const paint: Record<string, unknown> = { "search-district-fill|fill-opacity": 0.12, "search-district-line|line-opacity": 0.9, "pin|circle-opacity": 1, "pin|circle-stroke-opacity": 1 };
  return {
    calls,
    getLayer: (id: string) => (types[id] ? { type: types[id] } : undefined),
    getPaintProperty: (id: string, p: string) => paint[`${id}|${p}`],
    setPaintProperty: (id: string, p: string, v: unknown) => void calls.push([id, p, v]),
  };
}

describe("fadeInOverlay", () => {
  it("fades the overlay from 0 in 500 ms, then the Pin from 0.6 in 300 ms, back to the style values", () => {
    const map = fakeMap();
    let frame: (() => void) | null = null;
    fadeInOverlay(map as never, false, (f) => (frame = f));
    expect(map.calls).toContainEqual(["search-district-fill", "fill-opacity", 0]);
    expect(map.calls).toContainEqual(["pin", "circle-opacity", 0.6]);
    map.calls.length = 0;
    frame!();
    expect(map.calls).toContainEqual(["search-district-fill", "fill-opacity-transition", { duration: OVERLAY_ENTRANCE.ms, delay: 0 }]);
    expect(map.calls).toContainEqual(["search-district-fill", "fill-opacity", 0.12]);
    expect(map.calls).toContainEqual(["search-district-line", "line-opacity", 0.9]);
    expect(map.calls).toContainEqual(["pin", "circle-opacity-transition", { duration: 300, delay: 500 }]);
    expect(map.calls).toContainEqual(["pin", "circle-opacity", 1]);
    // A layer the style does not have is left alone; a missing opacity goes back to 1.
    expect(map.calls.some(([id]) => id === "search-vanished-line")).toBe(false);
    expect(map.calls).toContainEqual(["pin-estimated", "icon-opacity", 1]);
  });

  it("does nothing under reduced motion", () => {
    const map = fakeMap();
    fadeInOverlay(map as never, true, () => {
      throw new Error("no frame");
    });
    expect(map.calls).toEqual([]);
  });

  it("gives the Pin_Tag the same entrance in CSS, none under reduced motion", () => {
    const css = readFileSync(join(__dirname, "..", "..", "src", "components", "map", "PinTag.module.css"), "utf8");
    expect(css).toMatch(/\.enter \{\s*animation: pin-tag-enter 300ms var\(--ease\) 500ms both;/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.enter \{\s*animation: none;/);
  });
});
