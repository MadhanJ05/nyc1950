// @vitest-environment jsdom
// Property 18: no Map_App state renders a choice control other than the excluded controls (nyc-map task 8.8;
// Validates: Requirements 17.12, 33.4, 33.5, 33.7). The Map_Controls, the open Layers_Control, a generated Place_Card
// (any number of districts, a lot or none, a neighbourhood, a nearest landmark) and a generated Landmarks_In_View list
// render together; every control must be excluded by role and accessible name. The check itself fails on a planted
// district radio group, select, button list or selectable outline.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaseSwitch, CompareSlider, LayersControl } from "@/components/map/BaseSwitch";
import { LandmarksInView } from "@/components/map/LandmarksInView";
import { PlaceCard } from "@/components/map/PlaceCard";
import { SheetHandle } from "@/components/map/SheetHandle";
import { ZoomButtons } from "@/components/map/ZoomButtons";
import { getMapController } from "@/lib/map/controller";
import { openPlaceAt } from "@/lib/map/place";
import type { HereResponse } from "@/lib/here/here";
import { choiceControls } from "./choiceControls";

afterEach(cleanup);
const QUICK = process.env.PROPERTY_QUICK === "1";

function fakeMap() {
  const canvas = document.createElement("canvas");
  return {
    getPadding: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
    getContainer: () => ({ clientWidth: 1440 }),
    getCanvas: () => canvas,
    unproject: () => ({ lat: 40.75, lng: -73.98 }),
    on: () => {},
    off: () => {},
  };
}

const ed = fc.tuple(fc.integer({ min: 1, max: 35 }), fc.integer({ min: 1, max: 1999 })).map(([a, b]) => `${a}-${b}`);
const here: fc.Arbitrary<HereResponse> = fc.record({
  lot: fc.option(
    fc.record({ house: fc.integer({ min: 1, max: 999 }), year: fc.option(fc.integer({ min: 1800, max: 2024 }), { nil: null }) }).map(({ house, year }) => ({
      bbl: "1004490033", address: `${house} E 7th St`, search_address: `${house} E 7th St, Manhattan`, year, approximate: false, conflict: false,
      lat: 40.727, lon: -73.986, name_1950: null, range_lowest: null,
    }) as HereResponse["lot"]),
    { nil: null },
  ),
  districts: fc.array(fc.record({ ed, sides: fc.array(fc.constantFrom("E. 7th", "1st Ave", "Ave. A", "E. 6th"), { maxLength: 4 }) }), { maxLength: 5 }),
  neighbourhood: fc.option(fc.record({ name: fc.constantFrom("Lower East Side", "Hell's Kitchen"), name_today: fc.option(fc.constant("East Village"), { nil: null }) }), { nil: null }),
  landmark: fc.option(fc.record({ id: fc.constant("stuyvesant-town"), name: fc.constant("Stuyvesant Town"), distance_m: fc.integer({ min: 10, max: 300 }) }), { nil: null }),
  vanished: fc.constant(null),
});
const inView = fc.oneof(
  fc.record({ kind: fc.constant("list"), items: fc.array(fc.record({ id: fc.uuid(), name: fc.constantFrom("Roxy Theatre", "Penn Station"), fate: fc.constant("Demolished 1961") }), { minLength: 1, maxLength: 5 }), more: fc.nat(6) }),
  fc.constant({ kind: "none" }),
);

describe("Property 18: no Map_App state renders a choice control", () => {
  it("holds for the Map_Controls with a generated Place_Card and Landmarks_In_View list", async () => {
    await fc.assert(
      fc.asyncProperty(here, inView, fc.boolean(), async (answer, list, photo) => {
        const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 15 } });
        controller.setBase(photo ? "photo" : "map");
        const map = fakeMap() as never;
        const { container, unmount } = render(
          <>
            <BaseSwitch controller={controller} />
            <CompareSlider controller={controller} map={map} />
            <LayersControl controller={controller} map={map} />
            <ZoomButtons onZoomIn={() => {}} onZoomOut={() => {}} />
            <SheetHandle />
            <PlaceCard />
            <LandmarksInView />
          </>,
        );
        try {
          fireEvent.click(screen.getByRole("button", { name: "Layers" }));
          act(() => controller.setHealth("landmarks", "unavailable"));
          await act(async () => openPlaceAt(controller, { lat: 40.727, lon: -73.986 }, { fetch: vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })) as never }));
          act(() => void window.dispatchEvent(new CustomEvent("po:landmarks-in-view", { detail: list })));
          expect(choiceControls(container)).toEqual([]);
        } finally {
          act(() => controller.closeCard());
          unmount();
        }
      }),
      { numRuns: QUICK ? 25 : 100, seed: QUICK ? 20261126 : undefined },
    );
  }, 60_000);

  it("still fails on a planted district radio group, select, button list or selectable outline", () => {
    const planted = [
      '<fieldset><label><input type="radio" name="d" />District 31-533</label><label><input type="radio" name="d" />District 31-534</label></fieldset>',
      "<select><option>31-533</option><option>31-534</option></select>",
      '<ul><li><button type="button">31-533</button></li><li><button type="button">31-534</button></li></ul>',
      '<svg><path tabindex="0" aria-label="District 31-533" /></svg>',
      '<div role="listbox"><div role="option" aria-selected="true">Lower East Side</div></div>',
      "<p>Pick the district you mean.</p>",
    ];
    for (const html of planted) {
      const root = document.createElement("div");
      root.innerHTML = html;
      expect(choiceControls(root), html).not.toEqual([]);
    }
  });
});
