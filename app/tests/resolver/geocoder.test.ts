import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { flipFilter, requestedDirection } from "../../src/lib/resolver/geocoder";

// Matches reduced to what the filter reads, plus an id to check order and identity.
const m = (id: string, pre: string) => ({ id, pre });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("requestedDirection", () => {
  it("reads a leading or trailing direction from the street part", () => {
    expect(requestedDirection("E 7th St")).toBe("e");
    expect(requestedDirection("W. 103rd Street")).toBe("w");
    expect(requestedDirection("East 7th St")).toBe("e");
    expect(requestedDirection("Huntington Ave S")).toBe("s");
  });

  it("returns an empty direction when the street has none or is invalid", () => {
    expect(requestedDirection("Broadway")).toBe("");
    expect(requestedDirection("West St")).toBe(""); // direction word is the core name
    expect(requestedDirection("")).toBe("");
    expect(requestedDirection("!!!")).toBe("");
  });
});

describe("flipFilter (11.2, 11.3)", () => {
  const list = [m("a", "w"), m("b", "e"), m("c", ""), m("d", "e"), m("e", "w")];

  it("requested E: keeps E and empty pre-direction, drops W, in the order given", () => {
    expect(ids(flipFilter(list, "e"))).toEqual(["b", "c", "d"]);
  });

  it("requested W: keeps W and empty pre-direction, drops E, in the order given", () => {
    expect(ids(flipFilter(list, "w"))).toEqual(["a", "c", "e"]);
  });

  it("is case-insensitive on both the requested and the match direction", () => {
    expect(ids(flipFilter([m("a", "E"), m("b", "W")], "E"))).toEqual(["a"]);
  });

  it.each(["", "n", "s", "ne", "sw"])("requested %j: keeps matches of every pre-direction", (dir) => {
    expect(ids(flipFilter(list, dir))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("returns an empty list when every match is a flip", () => {
    expect(flipFilter([m("a", "w"), m("b", "w")], "e")).toEqual([]);
  });

  it("returns an empty list for no matches", () => {
    expect(flipFilter([], "e")).toEqual([]);
    expect(flipFilter([], "")).toEqual([]);
  });

  it("keeps matches whose pre-direction is another non-empty value only when the request has no E/W", () => {
    const mixed = [m("a", "n"), m("b", "e")];
    expect(ids(flipFilter(mixed, "e"))).toEqual(["b"]);
    expect(ids(flipFilter(mixed, ""))).toEqual(["a", "b"]);
  });

  it("does not modify its input and always returns a new array", () => {
    const input = [m("a", "w"), m("b", "e")];
    const copy = structuredClone(input);
    const out = flipFilter(input, "e");
    expect(input).toEqual(copy);
    expect(flipFilter(input, "")).not.toBe(input);
    expect(out[0]).toBe(input[1]); // same match objects, not copies
  });

  it("gives the same list when applied twice", () => {
    const once = flipFilter(list, "e");
    expect(flipFilter(once, "e")).toEqual(once);
  });
});

describe("Property 20: Direction-flip filter", () => {
  // Feature: district-resolver, Property 20: Direction-flip filter
  // **Validates: Requirements 11.2, 11.3, 11.8**
  const preArb = fc.constantFrom("", "e", "w", "n", "s", "ne", "nw", "se", "sw", "E", "W", "N");
  const reqArb = fc.constantFrom("", "e", "w", "n", "s", "ne", "nw", "se", "sw", "E", "W");
  // The id is the index, so order and identity can be checked.
  const listArb = fc
    .array(preArb, { maxLength: 30 })
    .map((pres) => pres.map((pre, i) => ({ id: String(i), pre })));

  const keeps = (pre: string, req: string): boolean => {
    const want = req.toLowerCase();
    if (want !== "e" && want !== "w") return true;
    const p = pre.toLowerCase();
    return p === "" || p === want;
  };

  it("keeps exactly the matches the rule allows, as an in-order subsequence of the input", () => {
    fc.assert(
      fc.property(listArb, reqArb, (list, req) => {
        const out = flipFilter(list, req);
        // Same as the reference subsequence: order and identity are kept.
        const expected = list.filter((x) => keeps(x.pre, req));
        expect(out.length).toBe(expected.length);
        out.forEach((x, i) => expect(x).toBe(expected[i]));
      }),
      { numRuns: 200 },
    );
  });

  it("requested E or W: no match of the opposite direction survives", () => {
    fc.assert(
      fc.property(listArb, fc.constantFrom("e", "w", "E", "W"), (list, req) => {
        const want = req.toLowerCase();
        const flip = want === "e" ? "w" : "e";
        for (const x of flipFilter(list, req)) {
          expect(x.pre.toLowerCase()).not.toBe(flip);
          expect(["", want]).toContain(x.pre.toLowerCase());
        }
      }),
      { numRuns: 200 },
    );
  });

  it("requested direction empty (or not E/W): keeps the whole list, in order", () => {
    fc.assert(
      fc.property(listArb, fc.constantFrom("", "n", "s", "ne", "nw", "se", "sw"), (list, req) => {
        const out = flipFilter(list, req);
        expect(out).toEqual(list);
        expect(out).not.toBe(list);
      }),
      { numRuns: 200 },
    );
  });

  it("is idempotent: filter(filter(x)) equals filter(x)", () => {
    fc.assert(
      fc.property(listArb, reqArb, (list, req) => {
        const once = flipFilter(list, req);
        expect(flipFilter(once, req)).toEqual(once);
      }),
      { numRuns: 200 },
    );
  });
});
