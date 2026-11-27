// @vitest-environment jsdom
// Property 24, card half (nyc-map task 7.13; Requirements 49.6, 50.2): every text the Landmark_Card renders is a field
// value of the tapped feature (with its fixed lead-in, "Today: " or "Built ") or one of the card's fixed strings.
// Generated Landmark_Set features; the card fetches its set once per module, so each run loads a fresh module.
import { act, cleanup, render, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const QUICK = process.env.PROPERTY_QUICK === "1";
const text = fc.string({ minLength: 1, maxLength: 30 }).map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s.length > 0);
const opt = fc.option(text, { nil: null });
const feature = fc.record({
  name: text,
  today: opt,
  status_1950: fc.constantFrom("operating", "standing", "under_construction", null),
  fate: opt,
  built: opt,
  note: opt,
  confidence: fc.constantFrom("high", "medium"),
  from_route: fc.boolean(),
  sources: fc.array(text, { minLength: 1, maxLength: 3 }),
  point: fc.boolean(),
});

describe("Property 24 (card half): the Landmark_Card shows only feature values and fixed strings", () => {
  it("holds for generated features", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(feature, { minLength: 1, maxLength: 4 }), async (feats) => {
        vi.resetModules();
        const set = {
          features: feats.map((f, i) => ({
            properties: {
              id: `lm-${i}`, name: f.name, title: f.name, today: f.today, kind: "building", status_1950: f.status_1950, fate: f.fate,
              built: f.built, note: f.note, confidence: f.confidence, from_route: f.from_route, min_zoom: 14,
              sources: JSON.stringify(f.sources.map((title, j) => ({ title, url: `https://example.org/${i}/${j}` }))),
            },
            geometry: f.point ? { type: "Point", coordinates: [-73.98, 40.75] } : { type: "MultiLineString", coordinates: [[[-73.98, 40.75], [-73.97, 40.76]]] },
          })),
        };
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(set), { status: 200 })));
        const { LandmarkCard, LANDMARK_TEXT, LANDMARK_STATUS } = await import("@/components/map/LandmarkCard");
        const { SHARE_TEXT } = await import("@/components/map/ShareButton");
        const { getMapController } = await import("@/lib/map/controller");
        const controller = getMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
        const { container, unmount } = render(<LandmarkCard />);
        try {
          for (const [i, f] of feats.entries()) {
            act(() => controller.openCard({ kind: "landmark", id: `lm-${i}`, openedBy: "tap" }));
            await waitFor(() => expect(container.querySelector("#landmark-heading")?.textContent).toBe(f.name));
            const allowed = new Set<string>([
              f.name, "1950 landmark", ...Object.values(LANDMARK_TEXT), ...Object.values(LANDMARK_STATUS), ...Object.values(SHARE_TEXT),
              ...f.sources,
              ...[f.fate, f.note].filter((x): x is string => x !== null),
              ...(f.today !== null ? [`Today: ${f.today}`] : []),
              ...(f.built !== null ? [`Built ${f.built}`] : []),
            ]);
            const leaves = [...container.querySelectorAll("[data-landmark-card] *")].filter((el) => el.children.length === 0 && el.tagName !== "path");
            for (const el of leaves) {
              const t = (el.textContent ?? "").trim();
              if (t !== "") expect(allowed, t).toContain(t);
            }
          }
        } finally {
          act(() => controller.closeCard());
          unmount();
        }
      }),
      { numRuns: QUICK ? 15 : 40, seed: QUICK ? 20261126 : undefined },
    );
  }, 60_000);
});
