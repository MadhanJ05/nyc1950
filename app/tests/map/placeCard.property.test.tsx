// @vitest-environment jsdom
// Property 29: a Place_Card offers exactly one action, and that action is the typed Search (nyc-map task 9.7;
// Validates: Requirements 17.14, 44.2, 44.3, 44.5, 44.7, 30.11). Generated Here_Route answers (any number of districts,
// a lot or none): exactly one Place_Action with a lot and none without; no control names a district; the only request
// before the action is the Here_Route's; the action's Search request equals the typed Search of the same address.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapSearchField, splitSearchText } from "@/components/map/MapSearchField";
import { PlaceCard } from "@/components/map/PlaceCard";
import { getMapController } from "@/lib/map/controller";
import { openPlaceAt, SEARCH_EVENT } from "@/lib/map/place";
import type { HereResponse } from "@/lib/here/here";
import { nameOf } from "./choiceControls";

afterEach(cleanup);
const QUICK = process.env.PROPERTY_QUICK === "1";
const ED = /\b\d{1,2}-\d{1,4}\b/;

const street = fc.constantFrom("E 7th St", "W 63rd St", "Avenue A", "Broadway", "W End Ave");
const here: fc.Arbitrary<HereResponse> = fc.record({
  lot: fc.option(
    fc.tuple(fc.integer({ min: 1, max: 2999 }), street, fc.option(fc.integer({ min: 1700, max: 2024 }), { nil: null })).map(([h, s, year]) => ({
      bbl: "1004490033", address: `${h} ${s}`, search_address: `${h} ${s}, Manhattan`, year, approximate: false, conflict: false,
      lat: 40.727, lon: -73.986, name_1950: null, range_lowest: null,
    }) as HereResponse["lot"]),
    { nil: null },
  ),
  districts: fc.uniqueArray(fc.tuple(fc.integer({ min: 1, max: 35 }), fc.integer({ min: 1, max: 1999 })).map(([a, b]) => ({ ed: `${a}-${b}`, sides: ["E. 7th", "1st Ave"] })), { maxLength: 6, selector: (d) => d.ed }),
  neighbourhood: fc.constant(null),
  landmark: fc.constant(null),
  vanished: fc.constant(null),
});

describe("Property 29: one Place_Action, and it is the typed Search", () => {
  it("holds for generated Here_Route answers", async () => {
    await fc.assert(
      fc.asyncProperty(here, async (answer) => {
        const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 16 } });
        const urls: string[] = [];
        const fetchSpy = vi.fn(async (u: RequestInfo | URL) => {
          urls.push(String(u));
          return new Response(JSON.stringify(answer), { status: 200 });
        });
        const heard: unknown[] = [];
        const onSearch = (e: Event): void => void heard.push((e as CustomEvent).detail);
        window.addEventListener(SEARCH_EVENT, onSearch);
        const { unmount } = render(<PlaceCard />);
        try {
          await act(async () => openPlaceAt(controller, { lat: 40.727, lon: -73.986 }, { fetch: fetchSpy as never }));
          const card = document.querySelector("[data-place-card]")!;
          const actions = screen.queryAllByRole("button", { name: /See who lived here/ });
          expect(actions).toHaveLength(answer.lot ? 1 : 0);
          // No control per district, and the districts appear as text only.
          for (const el of card.querySelectorAll("button, a[href], input, select, [role=radio], [role=option]")) expect(nameOf(el)).not.toMatch(ED);
          if (answer.lot === null) expect(card.querySelector("a[href*='archives']")).toBeNull();
          // Before the action: the Here_Route only, no resolve, lookup, scan or read.
          expect(urls.every((u) => u.includes("/api/here"))).toBe(true);
          expect(heard).toEqual([]);
          if (answer.lot) {
            fireEvent.click(actions[0]);
            expect(heard).toEqual([{ address: answer.lot.search_address }]);
            // MapSearch turns the event into the same request the field submits for that typed text.
            const { address, place } = splitSearchText(answer.lot.search_address);
            const typed = vi.fn();
            const field = render(<MapSearchField onSubmit={typed} />);
            const input = field.container.querySelector<HTMLInputElement>('input[name="address"]')!;
            fireEvent.change(input, { target: { value: answer.lot.search_address } });
            fireEvent.submit(input.form!);
            expect(typed).toHaveBeenCalledWith({ address, city: place });
            expect({ address, city: place }).toEqual({ address: answer.lot.address, city: "Manhattan" });
            field.unmount();
          }
        } finally {
          window.removeEventListener(SEARCH_EVENT, onSearch);
          act(() => controller.closeCard());
          unmount();
        }
      }),
      { numRuns: QUICK ? 25 : 100, seed: QUICK ? 20261126 : undefined },
    );
  }, 60_000);
});
