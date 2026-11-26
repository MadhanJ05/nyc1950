// Property 27: Nearest neighbourhood and nearest landmark are the nearest within their radius, or none (nyc-map task
// 9.4; Validates: Requirements 46.6, 43.1, 44.1). Compared with an independent linear scan.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { landmarkNear, neighbourhoodAt } from "@/lib/here/here";

const RUNS = process.env.PROPERTY_QUICK ? 80 : 300;
const lon = fc.double({ min: -74.03, max: -73.9, noNaN: true });
const lat = fc.double({ min: 40.69, max: 40.89, noNaN: true });
const m = (la: number, lo: number, la2: number, lo2: number): number =>
  Math.hypot((lo2 - lo) * 111320 * Math.cos((la * Math.PI) / 180), (la2 - la) * 110540);

describe("Property 27", () => {
  it("names the Neighbourhood a linear scan finds nearest within 1,500 m (lowest id on a tie), with today's name only when it differs", () => {
    const nb = fc.record({ id: fc.stringMatching(/^[a-z]{1,6}$/), name_1950: fc.constantFrom("Chelsea", "Yorkville", "Gas House District"), name_today: fc.constantFrom(null, "Chelsea", "Kips Bay"), point: fc.tuple(lon, lat) });
    fc.assert(
      fc.property(fc.array(nb, { maxLength: 12 }), lat, lon, (ns, la, lo) => {
        const got = neighbourhoodAt({ vanished: [], renames: [], neighbourhoods: ns as never }, la, lo);
        const inRange = ns.map((n) => ({ n, d: m(la, lo, n.point[1], n.point[0]) })).filter((x) => x.d <= 1500);
        if (inRange.length === 0) {
          expect(got).toBeNull();
          return;
        }
        const best = inRange.reduce((a, b) => (b.d < a.d || (b.d === a.d && b.n.id < a.n.id) ? b : a));
        expect(got).toEqual({ name: best.n.name_1950, name_today: best.n.name_today && best.n.name_today !== best.n.name_1950 ? best.n.name_today : null });
      }),
      { numRuns: RUNS },
    );
  });

  it("names the Point Landmark a linear scan finds nearest within 300 m, its distance rounded to 10 m; lines never count", () => {
    const lm = fc.record({
      id: fc.stringMatching(/^[a-z]{1,6}$/),
      name: fc.constantFrom("Roxy Theatre", "Pennsylvania Station"),
      line: fc.boolean(),
      at: fc.tuple(lon, lat),
    });
    fc.assert(
      fc.property(fc.array(lm, { maxLength: 12 }), lat, lon, (ls, la, lo) => {
        const set = ls.map((l) => ({ id: l.id, name: l.name, geometry: l.line ? { type: "LineString", coordinates: [l.at, l.at] } : { type: "Point", coordinates: l.at } }));
        const got = landmarkNear({ vanished: [], renames: [], landmarks: set }, la, lo);
        const inRange = ls.filter((l) => !l.line).map((l) => ({ l, d: m(la, lo, l.at[1], l.at[0]) })).filter((x) => x.d <= 300);
        if (inRange.length === 0) {
          expect(got).toBeNull();
          return;
        }
        const best = inRange.reduce((a, b) => (b.d < a.d || (b.d === a.d && b.l.id < a.l.id) ? b : a));
        expect(got).toEqual({ id: best.l.id, name: best.l.name, distance_m: Math.round(best.d / 10) * 10 });
      }),
      { numRuns: RUNS },
    );
  });

  it("finds something near the generated points (the property is not vacuous)", () => {
    expect(landmarkNear({ vanished: [], renames: [], landmarks: [{ id: "a", name: "A", geometry: { type: "Point", coordinates: [-73.99, 40.75] } }] }, 40.75, -73.99)).toEqual({ id: "a", name: "A", distance_m: 0 });
  });
});
