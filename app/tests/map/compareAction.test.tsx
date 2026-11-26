// @vitest-environment jsdom
// The Compare_Action of the Landmark_Card (nyc-map task 13.6; Requirements 21.11, 50.1, 50.4).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LANDMARK_TEXT, LandmarkCard, landmarkTarget } from "@/components/map/LandmarkCard";
import { compareView, mapPadding } from "@/lib/map/camera";
import { getMapController } from "@/lib/map/controller";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("compareView", () => {
  const v = { width: 1440, height: 900 };
  it("centres the Landmark at max(zoom, min_zoom + 1), puts the Divider on it and turns today into 1951", () => {
    const c = compareView([-73.9931, 40.7503], 13, 15, "today", v, mapPadding(v, "half"));
    expect(c.camera).toEqual({ lon: -73.9931, lat: 40.7503, zoom: 16 });
    expect(c.divider).toBeCloseTo(50, 6);
    expect(c.yearView).toBe("1951");
    expect(compareView([-73.9931, 40.7503], 17.5, 15, "1924", v, mapPadding(v, "half"))).toMatchObject({ camera: { zoom: 17.5 }, yearView: "1924" });
  });

  it("takes a Point, or the middle vertex of the longest line", () => {
    expect(landmarkTarget({ type: "Point", coordinates: [1, 2] })).toEqual([1, 2]);
    expect(landmarkTarget({ type: "MultiLineString", coordinates: [[[0, 0], [1, 1]], [[5, 5], [6, 6], [7, 7]]] })).toEqual([6, 6]);
    expect(landmarkTarget(undefined)).toBeNull();
  });
});

describe("Compare with today", () => {
  it("flies to the Landmark, sets the Divider and the year", async () => {
    const fc = {
      features: [
        {
          properties: { id: "penn", name: "Pennsylvania Station", title: "Pennsylvania Station", today: null, kind: "station", status_1950: "operating", fate: "Demolished 1963–66", built: "1910", note: null, confidence: "high", sources: "[]", min_zoom: 14 },
          geometry: { type: "Point", coordinates: [-73.9931, 40.7503] },
        },
      ],
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fc), { status: 200 })));
    const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 13 } });
    controller.setYearView("today");
    const flights = vi.fn();
    const off = controller.onFlyRequest(flights);
    render(<LandmarkCard />);
    act(() => controller.openCard({ kind: "landmark", id: "penn", openedBy: "tap" }));
    const button = await waitFor(() => screen.getByRole("button", { name: LANDMARK_TEXT.compare }));
    fireEvent.click(button);
    off();
    expect(controller.getState().yearView).toBe("1951");
    expect(controller.getState().divider).toBeCloseTo(50, 6);
    expect(flights.mock.calls[0][0].camera).toEqual({ lon: -73.9931, lat: 40.7503, zoom: 15 });
  });
});
