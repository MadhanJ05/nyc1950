// The Summary_Heading and Address_Phrase (nyc-map tasks 10.1 to 10.3; Requirement 18.2, 18.3). Property 15 and examples.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { addressPhrase, countWord, summaryHeading } from "@/lib/ui/summary";

describe("summaryHeading (examples)", () => {
  it("reads as the requirement's examples", () => {
    expect(summaryHeading(10, "74 E 7th St")).toBe("Ten people lived at 74 East 7th Street.");
    expect(summaryHeading(1, "74 E 7th St")).toBe("One person lived at 74 East 7th Street.");
    expect(summaryHeading(21, "74 E 7th St")).toBe("21 people lived at 74 East 7th Street.");
    expect(summaryHeading(3, "74 E 8th St", { unconfirmed: "74" })).toBe("Three people were recorded at number 74.");
  });
  it("leaves unlisted tokens unchanged and never corrects a name", () => {
    expect(addressPhrase("200 W 63rd St")).toBe("200 West 63rd Street");
    expect(addressPhrase("331 E 6th St")).toBe("331 East 6th Street");
    expect(addressPhrase("15 Kenwood St")).toBe("15 Kenwood Street");
    expect(addressPhrase("1 Avenue A")).toBe("1 Avenue A");
    expect(addressPhrase("10 Stuyvesant Oval")).toBe("10 Stuyvesant Oval");
    expect(addressPhrase("E Broadway")).toBe("East Broadway");
  });
});

// Property 15: the Summary_Heading and Address_Phrase follow their rules.
describe("Property 15: the Summary_Heading and Address_Phrase follow their rules", () => {
  it("writes the count as a word from two to twenty and as digits above, singular only for one", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 200 }), fc.constantFrom("74 E 7th St", "200 W 63rd St", "15 Kenwood St"), (n, a) => {
        const h = summaryHeading(n, a);
        expect(h.endsWith(".")).toBe(true);
        if (n === 1) expect(h.startsWith("One person lived at ")).toBe(true);
        else if (n <= 20) expect(h.startsWith(`${countWord(n)} people lived at `)).toBe(true);
        else expect(h.startsWith(`${n} people lived at `)).toBe(true);
        expect(h).not.toMatch(/\b(?:E|W|St)\b/);
      }),
      { numRuns: 200 },
    );
  });
  it("keeps every token of the address in order, changing only the direction and the type", () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[A-Za-z0-9]{1,8}$/), { minLength: 1, maxLength: 5 }), (tokens) => {
        const out = addressPhrase(tokens.join(" ")).split(" ");
        expect(out).toHaveLength(tokens.length);
        out.forEach((t, i) => {
          if (t !== tokens[i]) expect(i === 0 || i === 1 || i === tokens.length - 1).toBe(true);
        });
      }),
      { numRuns: 200 },
    );
  });
});
