// @vitest-environment jsdom
// The Year_Switch (nyc-map Req 22 as amended 30 Nov 2026, task 22): two native radios, 1924 and 1951, on the one map.
// The Today view and the Compare_Slider are gone: no slider, no "Today" control, no second map.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaseSwitch } from "@/components/map/BaseSwitch";
import { createMapController } from "@/lib/map/controller";
import { coverageFilter } from "@/lib/map/layers";
import { RASTER_SOURCE_ID } from "@/lib/map/style";
import { tileTemplate } from "@/lib/map/tileUrl";
import { attachYear } from "@/lib/map/year";

afterEach(cleanup);
const CAM = { lon: -73.98, lat: 40.75, zoom: 15 };
const TV = "0123abcd";

describe("Year_Switch", () => {
  it("is two native radios in a fieldset, 1951 by default, storing nothing, with no Today and no slider", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const c = createMapController({ camera: CAM });
    render(<BaseSwitch controller={c} />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["1924", "1951"]);
    expect((screen.getByRole("radio", { name: "1951" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "1924" }));
    expect(c.getState().then).toBe("1924");
    fireEvent.click(screen.getByRole("radio", { name: "1951" }));
    expect(c.getState().then).toBe("1951");
    expect(screen.queryByRole("radio", { name: /today/i })).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });

  it("treats anything but 1924 as 1951 (an old caller's \"today\" never reaches the map)", () => {
    const c = createMapController({ camera: CAM, then: "today" as never });
    expect(c.getState().then).toBe("1951");
    c.setThen("1924");
    c.setThen("today" as never);
    expect(c.getState().then).toBe("1951");
  });
});

describe("attachYear", () => {
  it("swaps the aerial source's tiles and the shell's data-year when the year changes", () => {
    const shell = document.createElement("div");
    shell.dataset.mapShell = "";
    const container = document.createElement("div");
    shell.appendChild(container);
    document.body.appendChild(shell);
    const src = { tiles: [tileTemplate("1951", TV)], setTiles: vi.fn((t: string[]) => void (src.tiles = t)) };
    const handlers = new Map<string, () => void>();
    const filters = new Map<string, unknown>();
    const map = {
      getContainer: () => container,
      getSource: (id: string) => (id === RASTER_SOURCE_ID ? src : undefined),
      getLayer: (id: string) => (id.startsWith("coverage-") ? { id } : undefined),
      setFilter: (id: string, f: unknown) => void filters.set(id, f),
      isStyleLoaded: () => true,
      on: (t: string, f: () => void) => void handlers.set(t, f),
      off: (t: string) => void handlers.delete(t),
    };
    const c = createMapController({ camera: CAM });
    const off = attachYear(map as never, c, { toneVersion: TV });
    expect(shell.dataset.year).toBe("1951");
    expect(src.setTiles).not.toHaveBeenCalled();
    expect(filters.get("coverage-outside")).toEqual(coverageFilter("outside", "1951"));
    c.setThen("1924");
    expect(shell.dataset.year).toBe("1924");
    expect(src.tiles).toEqual([tileTemplate("1924", TV)]);
    // The City_Coverage follows the year (nyc-map task 25): the whole city for 1951, Manhattan for 1924.
    expect(filters.get("coverage-outside")).toEqual(coverageFilter("outside", "1924"));
    expect(filters.get("coverage-edge")).toEqual(coverageFilter("edge", "1924"));
    c.setThen("1951");
    expect(src.tiles).toEqual([tileTemplate("1951", TV)]);
    off();
    expect(shell.dataset.year).toBeUndefined();
    expect(handlers.has("style.load")).toBe(false);
    shell.remove();
  });
});
