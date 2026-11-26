// Property 14: year-built text shows "after the census" if and only if the building is after 1950 (nyc-map task 9.2;
// Requirements 20.3 to 20.6, 20.10).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { factsYearLine, isPost1950, placeYearText } from "@/lib/lot/postNotice";

const lot = fc.record({ year: fc.integer({ min: -5, max: 2030 }), approximate: fc.boolean(), conflict: fc.boolean() });

describe("Property 14: the after-1950 rule", () => {
  it("shows the after-the-census sentence exactly for a year after 1950 with no conflict, always with the exact year", () => {
    fc.assert(
      fc.property(lot, (m) => {
        const t = placeYearText(m);
        const post = m.year > 1950 && !m.conflict;
        expect(isPost1950(m)).toBe(post);
        expect(t.includes("after the census")).toBe(post);
        if (post) expect(t).toBe(`This building went up in ${m.year}, after the census.`);
        if (m.conflict || m.year < 1) expect(t).toBe("");
        if (!post && !m.conflict && m.year >= 1) expect(t).toBe(m.approximate ? `Built about ${m.year} (NYC PLUTO)` : `Built ${m.year} (NYC PLUTO)`);
        // The facts line never speaks of a building after 1950 (Req 20.6).
        if (post) expect(factsYearLine(m)).toBe("");
      }),
      { numRuns: 500 },
    );
  });

  it("holds at the boundary years", () => {
    expect(placeYearText({ year: 1950, approximate: false, conflict: false })).toBe("Built 1950 (NYC PLUTO)");
    expect(placeYearText({ year: 1951, approximate: true, conflict: false })).toBe("This building went up in 1951, after the census.");
    expect(placeYearText({ year: 2012, approximate: false, conflict: true })).toBe("");
    expect(placeYearText(null)).toBe("");
  });
});
