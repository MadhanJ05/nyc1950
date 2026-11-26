// @vitest-environment jsdom
// The Compare_Slider and the Year_Switch (nyc-map tasks 13.3, 13.5, 13.7; Requirements 21.3, 21.4, 21.6, 22.1 to 22.5).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaseSwitch, CompareSlider } from "@/components/map/BaseSwitch";
import { createMapController } from "@/lib/map/controller";

afterEach(cleanup);
const CAM = { lon: -73.98, lat: 40.75, zoom: 15 };
const fakeMap = () =>
  ({
    getPadding: () => ({ top: 0, right: 0, bottom: 0, left: 424 }),
    getContainer: () => ({ clientWidth: 1440 }),
    on: vi.fn(),
    off: vi.fn(),
  }) as never;

describe("CompareSlider", () => {
  it("is a named slider at 78 on Map_Home, stepped by the keys, with Layer_Tags to 100 and 0", () => {
    const c = createMapController({ camera: CAM });
    render(<CompareSlider controller={c} map={fakeMap()} />);
    const s = screen.getByRole("slider", { name: "Then and now" });
    expect(s.getAttribute("aria-valuenow")).toBe("78");
    fireEvent.keyDown(s, { key: "ArrowRight" });
    expect(c.getState().divider).toBe(80);
    fireEvent.keyDown(s, { key: "Home" });
    expect(c.getState().divider).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "1951" }));
    expect(c.getState().divider).toBe(100);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(c.getState().divider).toBe(0);
  });

  it("is hidden while the Year_Switch is on Today", () => {
    const c = createMapController({ camera: CAM });
    render(<CompareSlider controller={c} map={fakeMap()} />);
    act(() => c.setYearView("today"));
    expect(screen.queryByRole("slider")).toBeNull();
  });
});

describe("Year_Switch", () => {
  it("is three native radios in a fieldset, 1951 by default, storing nothing", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const c = createMapController({ camera: CAM });
    render(<BaseSwitch controller={c} />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["1924", "1951", "today"]);
    expect((screen.getByRole("radio", { name: "1951" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "1924" }));
    expect(c.getState().yearView).toBe("1924");
    fireEvent.click(screen.getByRole("radio", { name: "Today" }));
    expect(c.getState().yearView).toBe("today");
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });
});
