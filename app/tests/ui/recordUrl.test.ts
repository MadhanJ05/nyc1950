// Example tests for the Record_URL slug (experience spec task 3.7).
// Validates: Requirements 5.9, 17.1, 28.1.
import { describe, expect, it } from "vitest";
import { decodeSlug, encodeSlug, normalizeAddress, recordUrl } from "../../src/lib/ui/recordUrl";

describe("encodeSlug", () => {
  it.each([
    ["74 E 7th St", "74-E-7th-St"],
    ["  74   E   7th St  ", "74-E-7th-St"],
    ["1 1/2 Avenue A", "1-1%2F2-Avenue-A"],
    ["200 Bremen St", "200-Bremen-St"],
    ["12 Mt Vernon-Hill St", "12-Mt-Vernon--Hill-St"],
    ["5 Rue d'Été", "5-Rue-d'%C3%89t%C3%A9"],
    ["100% Main St", "100_p-Main-St"],
    ["a - b", "a-_h-b"],
    ["snake_case St", "snake__case-St"],
  ])("%j gives %j", (address, slug) => {
    expect(encodeSlug(address)).toBe(slug);
  });

  it("keeps the case as typed", () => {
    expect(encodeSlug("74 e 7th st")).toBe("74-e-7th-st");
    expect(encodeSlug("74 E 7TH ST")).toBe("74-E-7TH-ST");
  });

  it("writes a hyphen that touches a space as _h, so that the two readings of 'a---b' stay apart", () => {
    expect(encodeSlug("a -b")).toBe("a-_hb");
    expect(encodeSlug("a- b")).toBe("a_h-b");
    expect(encodeSlug("a -b")).not.toBe(encodeSlug("a- b"));
  });

  it("does not throw on a lone surrogate", () => {
    expect(() => encodeSlug("7\uD800 St")).not.toThrow();
  });
});

// Next.js 16.4.6 gives the page the URL segment as written and generateMetadata the segment decoded once. Both forms
// must read back as the address.
const asWritten = (segment: string): string => segment;
const decodedOnce = (segment: string): string => decodeURIComponent(segment);
const roundTrip = (address: string): string => decodeSlug(decodedOnce(encodeSlug(address)));
const roundTripAsWritten = (address: string): string => decodeSlug(asWritten(encodeSlug(address)));

describe("decodeSlug", () => {
  it.each([
    "74 E 7th St",
    "1 1/2 Avenue A",
    "12 Mt Vernon-Hill St",
    "5 Rue d'Été",
    "100% Main St",
    "a -b",
    "a- b",
    "-lead",
    "trail-",
    "a - b",
    "a -- b",
    "a --- b",
    "x--y",
    "x---y",
    "%2D",
    "%252D",
    "a %2D b",
    "a-%2D-b",
    "%",
    "-",
    "- -",
    "1/2",
    "\u{1F3E0} 12 \u00C9t\u00E9 St",
    "snake_case_ St",
    "_h",
    "_p",
    "__",
    "a_ -_b",
  ])("round trips %j, as written in the URL and decoded once", (address) => {
    expect(roundTrip(address)).toBe(address);
    expect(roundTripAsWritten(address)).toBe(address);
  });

  it("round trips every string over {a, 1, space, -, /, %, _} up to length 6 (whitespace collapsed)", () => {
    const alphabet = ["a", "1", " ", "-", "/", "%", "_"];
    let checked = 0;
    const walk = (prefix: string, left: number): void => {
      const expected = normalizeAddress(prefix);
      const slug = encodeSlug(prefix);
      if (roundTrip(prefix) !== expected) expect(roundTrip(prefix), `decoded once: ${JSON.stringify(prefix)} -> ${slug}`).toBe(expected);
      if (roundTripAsWritten(prefix) !== expected) expect(roundTripAsWritten(prefix), `as written: ${JSON.stringify(prefix)} -> ${slug}`).toBe(expected);
      // The slug is a legal path segment: no raw "/", "?", "#", space or lone "%".
      if (!/^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-F]{2})*$/.test(slug)) expect(slug).toMatch(/^$/);
      checked++;
      if (left === 0) return;
      for (const ch of alphabet) walk(prefix + ch, left - 1);
    };
    walk("", 6);
    expect(checked).toBe([0, 1, 2, 3, 4, 5, 6].reduce((n, k) => n + 7 ** k, 0));
  });

  it("keeps the slugs of different addresses apart (encodeSlug is injective on normalized addresses)", () => {
    const alphabet = ["a", " ", "-", "%", "_"];
    const seen = new Map<string, string>();
    const walk = (prefix: string, left: number): void => {
      const norm = normalizeAddress(prefix);
      const slug = encodeSlug(prefix);
      const other = seen.get(slug);
      if (other !== undefined && other !== norm) expect.fail(`${JSON.stringify(norm)} and ${JSON.stringify(other)} share ${slug}`);
      seen.set(slug, norm);
      if (left === 0) return;
      for (const ch of alphabet) walk(prefix + ch, left - 1);
    };
    walk("", 6);
  });

  it("returns the address with whitespace collapsed and trimmed", () => {
    expect(decodeSlug(encodeSlug("  74   E\t7th St "))).toBe("74 E 7th St");
  });

  it("reads '--' as a hyphen and '-' as a space", () => {
    expect(decodeSlug("12-Mt-Vernon--Hill-St")).toBe("12 Mt Vernon-Hill St");
  });

  it("reads the escapes _h (hyphen), _p (percent sign) and __ (underscore); an unknown _x is kept", () => {
    expect(decodeSlug("a-_h-b")).toBe("a - b");
    expect(decodeSlug("100_p-Main-St")).toBe("100% Main St");
    expect(decodeSlug("snake__case")).toBe("snake_case");
    expect(decodeSlug("a_xb_")).toBe("a_xb_");
  });

  it("does not take a word such as 'constructor' for an escape", () => {
    expect(decodeSlug("constructor-toString")).toBe("constructor toString");
  });

  it("reads a percent-encoded character whether or not it was decoded already", () => {
    expect(decodeSlug("1-1%2F2-Avenue-A")).toBe("1 1/2 Avenue A");
    expect(decodeSlug("1-1/2-Avenue-A")).toBe("1 1/2 Avenue A");
    expect(decodeSlug("5-Rue-d'%C3%89t%C3%A9")).toBe("5 Rue d'Été");
    expect(decodeSlug("5-Rue-d'Été")).toBe("5 Rue d'Été");
  });

  it("keeps a malformed percent escape as written", () => {
    expect(decodeSlug("74-E-%ZZ")).toBe("74 E %ZZ");
  });

  it("gives the empty address for the empty slug", () => {
    expect(decodeSlug("")).toBe("");
    expect(encodeSlug("   ")).toBe("");
  });
});

describe("recordUrl", () => {
  it("is /record/<city>/<slug>", () => {
    expect(recordUrl("manhattan", "74 E 7th St")).toBe("/record/manhattan/74-E-7th-St");
    expect(recordUrl("boston", "200 Bremen St")).toBe("/record/boston/200-Bremen-St");
  });

  it("carries only the city and the address", () => {
    expect(recordUrl("manhattan", "74 E 7th St").split("/").filter(Boolean)).toEqual(["record", "manhattan", "74-E-7th-St"]);
  });
});
