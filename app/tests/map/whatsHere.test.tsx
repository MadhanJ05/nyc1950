// @vitest-environment jsdom
// The What_Is_Here_Control (nyc-map tasks 9.9, 9.10; Requirements 34.8, 45.1 to 45.3, 27.9).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visibleCentre, WhatsHere } from "@/components/map/BaseSwitch";
import { createMapController } from "@/lib/map/controller";

afterEach(cleanup);
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null }), { status: 200 })));
});

function fakeMap() {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  document.body.append(canvas);
  return {
    canvas,
    unprojected: [] as [number, number][],
    getCanvas: () => canvas,
    unproject(p: [number, number]) {
      this.unprojected.push(p);
      return { lng: -73.99 + p[0] / 1e5, lat: 40.75 - p[1] / 1e5 };
    },
  };
}

describe("visibleCentre", () => {
  it("is right of the Panel at 1440 x 900 and above the sheet at 390 x 844", () => {
    expect(visibleCentre({ width: 1440, height: 900 }, 0)).toEqual({ x: 424 + (1440 - 424) / 2, y: 450 });
    // peek: the map runs from the 72 px search band to 844 - 132.
    expect(visibleCentre({ width: 390, height: 844 }, 0)).toEqual({ x: 195, y: (72 + 712) / 2 });
    // half: to 844 / 2.
    expect(visibleCentre({ width: 390, height: 844 }, 290)).toEqual({ x: 195, y: (72 + 422) / 2 });
  });
});

describe("WhatsHere", () => {
  it("is a 'What's here?' button that opens the Place_Card of the visible centre, as Enter on the canvas does", async () => {
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
    const map = fakeMap();
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
    render(<WhatsHere controller={controller} map={map as never} />);
    const b = screen.getByRole("button", { name: "What’s here?" });
    await act(async () => fireEvent.click(b));
    expect(map.unprojected.at(-1)).toEqual([932, 450]);
    expect(controller.getState().card).toMatchObject({ kind: "place", openedBy: "whats_here" });
    controller.closeCard();
    await act(async () => fireEvent.keyDown(map.canvas, { key: "Enter" }));
    expect(controller.getState().card).toMatchObject({ kind: "place", openedBy: "whats_here" });
  });

  it("shows the crosshair, hidden from assistive technology, only while the button or the canvas has focus", () => {
    const map = fakeMap();
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
    render(<WhatsHere controller={controller} map={map as never} />);
    expect(document.querySelector("[data-crosshair]")).toBeNull();
    act(() => void fireEvent.focus(map.canvas));
    const x = document.querySelector("[data-crosshair]");
    expect(x?.getAttribute("aria-hidden")).toBe("true");
    act(() => void fireEvent.blur(map.canvas));
    expect(document.querySelector("[data-crosshair]")).toBeNull();
    act(() => void fireEvent.focus(screen.getByRole("button", { name: "What’s here?" })));
    expect(document.querySelector("[data-crosshair]")).not.toBeNull();
  });
});
