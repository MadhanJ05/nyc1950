// Example tests for the suggestion query rules of lib/ui/suggest.ts (experience spec task 2.5).
// Most cases run against the committed Suggestion_Index (app/public/suggest/current.json and the hashed file it
// names). Where a rule needs a controlled case (rank order, ties across cities, the cap), a tiny hand-built index
// is used instead; those tests say so.
//
// Validates: Requirements 4.2, 4.3, 4.4, 4.5, 4.13, 28.1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { query, type SuggestCity, type SuggestEntry, type SuggestIndex } from "../../src/lib/ui/suggest";

const suggestDir = fileURLToPath(new URL("../../public/suggest/", import.meta.url));
const pointer = JSON.parse(readFileSync(`${suggestDir}current.json`, "utf8")) as { file: string };
const real = JSON.parse(readFileSync(`${suggestDir}${pointer.file}`, "utf8")) as SuggestIndex;

/** A tiny index with the two Covered_Cities; either list may be empty. */
function tiny(manhattan: SuggestEntry[], boston: SuggestEntry[] = []): SuggestIndex {
  return {
    v: 1,
    cities: {
      manhattan: { label: "Manhattan", streets: manhattan },
      boston: { label: "Boston", streets: boston },
    },
  };
}

const names = (r: ReturnType<typeof query>) => r.map((s) => s.street);
const pairs = (r: ReturnType<typeof query>) => r.map((s) => `${s.city}:${s.street}`);

describe("committed index sanity", () => {
  it("holds the streets these tests rely on", () => {
    const has = (city: SuggestCity, display: string) => real.cities[city].streets.some((e) => e[0] === display);
    // The committed Manhattan list has no "W 7th St" (there is none; the Req 4.4 example is covered with a
    // hand-built index below). It has E/W 17th St for the same rule, and Boston has 7th St, E 7th St and W 7th St.
    for (const d of ["E 7th St", "E 70th St", "E 17th St", "W 17th St"]) expect(has("manhattan", d)).toBe(true);
    for (const d of ["7th St", "E 7th St", "W 7th St", "Mount Vernon St"]) expect(has("boston", d)).toBe(true);
  });
});

describe("4.4 ordinal and plain numbers are equal (7th = 7)", () => {
  it("returns the same suggestions for 7th and 7, in the committed index", () => {
    const a = query(real, "74 e 7th st", "manhattan");
    const b = query(real, "74 e 7 st", "manhattan");
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
    expect(a[0]).toMatchObject({ street: "E 7th St", city: "manhattan" });
  });

  it("treats the other ordinal suffixes the same way (2nd, 3rd, 21st)", () => {
    const m = tiny([
      ["E 2nd St", "e|2|st", 0, ""],
      ["E 3rd St", "e|3|st", 0, ""],
      ["E 21st St", "e|21|st", 0, ""],
    ]);
    expect(names(query(m, "e 2nd st"))[0]).toBe("E 2nd St");
    expect(query(m, "e 3rd st")).toEqual(query(m, "e 3 st"));
    expect(names(query(m, "e 21 st"))[0]).toBe("E 21st St");
  });
});

describe("4.4 street types and abbreviations are equal (St = Street)", () => {
  it("returns the same suggestions for St and Street, in the committed index", () => {
    const a = query(real, "7th st", "manhattan");
    const b = query(real, "7th street", "manhattan");
    expect(a.length).toBeGreaterThan(0);
    expect(b).toEqual(a);
  });

  it("applies to other types (Ave/Avenue, Pl/Place), hand-built index", () => {
    const m = tiny([
      ["Madison Ave", "|madison|ave", 0, ""],
      ["Gramercy Pl", "|gramercy|pl", 0, ""],
    ]);
    expect(query(m, "madison avenue")).toEqual(query(m, "madison ave"));
    expect(names(query(m, "madison avenue"))).toEqual(["Madison Ave"]);
    expect(names(query(m, "gramercy place"))).toEqual(["Gramercy Pl"]);
  });
});

describe("4.4 Mt = Mount", () => {
  it("returns the same suggestions for Mt and Mount, in the committed index", () => {
    const a = query(real, "mt vernon");
    const b = query(real, "mount vernon");
    expect(b.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
    expect(names(a)).toContain("Mount Vernon St");
    expect(a.every((s) => s.city === "boston")).toBe(true);
  });

  it("matches a street stored as Mt in the 1950 spelling by either word", () => {
    // The committed index stores "Mt Ash Rd" with the key "|mount ash|rd".
    expect(pairs(query(real, "mt ash rd"))).toContain("boston:Mt Ash Rd");
    expect(pairs(query(real, "mount ash rd"))).toContain("boston:Mt Ash Rd");
  });
});

describe("4.4 a query with no direction matches every direction", () => {
  it("`7th St` returns E 7th St and W 7th St; hand-built Manhattan index", () => {
    // The committed Manhattan list has no W 7th St, so the Req 4.4 example needs a controlled index.
    const m = tiny([
      ["E 7th St", "e|7|st", 0, ""],
      ["W 7th St", "w|7|st", 0, ""],
      ["7th Ave", "|7|ave", 0, ""],
    ]);
    expect(names(query(m, "7th St", "manhattan"))).toEqual(["E 7th St", "W 7th St"]);
  });

  it("`7th St` returns the E and W streets of Boston, and `17th St` those of Manhattan, in the committed index", () => {
    const b = query(real, "7th St", "boston").filter((s) => s.city === "boston");
    expect(names(b).slice(0, 3)).toEqual(["7th St", "E 7th St", "W 7th St"]);
    const m = query(real, "17th St", "manhattan").filter((s) => s.city === "manhattan");
    expect(names(m).slice(0, 2)).toEqual(["E 17th St", "W 17th St"]);
    // 7th Ave and 7th Ave S have another type and are not suggested for a St query.
    expect(names(query(real, "7th St", "manhattan"))).not.toContain("7th Ave");
  });

  it("a query with a direction excludes the other direction", () => {
    expect(names(query(real, "e 7th st", "manhattan"))).not.toContain("W 7th St");
    expect(names(query(real, "w 7th st", "manhattan"))).not.toContain("E 7th St");
  });
});

describe("4.5 ranking: exact key, then prefix, then the rest", () => {
  it("an exact key ranks before a longer name that starts with the query, in the committed index", () => {
    const r = names(query(real, "e 7th st", "manhattan"));
    expect(r[0]).toBe("E 7th St");
    // E 70th St matches "e 7" as a prefix of the key core, so it comes after the exact key.
    expect(r).toContain("E 70th St");
    expect(r.indexOf("E 70th St")).toBeGreaterThan(r.indexOf("E 7th St"));
  });

  it("exact (0), then prefix (1), then contains (2), even when alphabetical order says otherwise; hand-built index", () => {
    // Zebra Ave is the Current_Street of the old name "Alpha Ave" (an alias row), so its key is |alpha|ave.
    // Alphabetically it would come last; by rank it comes first.
    const m = tiny([
      ["Aardvark Alpha Ave", "|aardvark alpha|ave", 0, ""],
      ["Alphabet Ave", "|alphabet|ave", 0, ""],
      ["Zebra Ave", "|alpha|ave", 0, "also: Alpha Ave"],
    ]);
    expect(names(query(m, "alpha ave"))).toEqual(["Zebra Ave", "Alphabet Ave", "Aardvark Alpha Ave"]);
  });

  it("an alias pair returns the Current_Street once, with the other name as also text; hand-built index", () => {
    const m = tiny([
      ["Park Ave S", "s|park|ave", 0, "also: 4th Ave"],
      ["4th Ave", "|4|ave", 0, "also: Park Ave S"],
    ]);
    const r = query(m, "4th ave");
    expect(r[0]).toMatchObject({ street: "4th Ave", also: "also: Park Ave S" });
    expect(names(r).filter((s) => s === "4th Ave")).toHaveLength(1);
  });
});

describe("4.5 ties: the city hint first, then alphabetical", () => {
  it("the hinted city wins ties, then display name, in the committed index", () => {
    // Exact matches of the key core 7, type st: Boston 7th St, E 7th St, W 7th St and Manhattan E 7th St.
    expect(pairs(query(real, "7th st", "boston")).slice(0, 4)).toEqual([
      "boston:7th St",
      "boston:E 7th St",
      "boston:W 7th St",
      "manhattan:E 7th St",
    ]);
    // A hint never lifts a prefix match (Manhattan E 70th St) above an exact one (the Boston streets).
    expect(pairs(query(real, "7th st", "manhattan")).slice(0, 4)).toEqual([
      "manhattan:E 7th St",
      "boston:7th St",
      "boston:E 7th St",
      "boston:W 7th St",
    ]);
  });

  it("without a hint, Manhattan wins ties, then display name", () => {
    expect(pairs(query(real, "7th st")).slice(0, 4)).toEqual([
      "manhattan:E 7th St",
      "boston:7th St",
      "boston:E 7th St",
      "boston:W 7th St",
    ]);
    // Same as an explicit Manhattan hint, and an explicit Boston hint still overrides.
    expect(query(real, "7th st")).toEqual(query(real, "7th st", "manhattan"));
    expect(pairs(query(real, "7th st", "boston"))[0]).toBe("boston:7th St");
  });

  it("without a hint, Manhattan beats Boston for the same street; hand-built index", () => {
    const m = tiny([["Bremen St", "|bremen|st", 0, ""]], [["Bremen St", "|bremen|st", 0, ""]]);
    expect(pairs(query(m, "bremen st"))).toEqual(["manhattan:Bremen St", "boston:Bremen St"]);
    // The tie rule never lifts a lower score: Boston's exact "Aaa St" stays above Manhattan's prefix-only match.
    const n = tiny([["Bremen Hts St", "|bremen hts|st", 0, ""]], [["Bremen St", "|bremen|st", 0, ""]]);
    expect(pairs(query(n, "bremen st"))).toEqual(["boston:Bremen St", "manhattan:Bremen Hts St"]);
  });

  it("the city hint does not lift a lower score above a higher one; hand-built index", () => {
    const m = tiny([["Bremen St", "|bremen|st", 0, ""]], [["Bremen Ter", "|bremen|ter", 0, ""], ["Bremen St", "|bremen|st", 0, ""]]);
    // "bremen st": Manhattan and Boston Bremen St are exact; Boston "Bremen Ter" does not match (type differs).
    expect(pairs(query(m, "bremen st", "boston"))).toEqual(["boston:Bremen St", "manhattan:Bremen St"]);
    // "bremen": all three are prefix matches of a type-less query; the hint orders them, alphabetical inside a city.
    expect(pairs(query(m, "bremen", "boston"))).toEqual(["boston:Bremen St", "boston:Bremen Ter", "manhattan:Bremen St"]);
  });

  // CONFLICT WITH THE SPEC TEXT, left as the code has it (the orchestrator will ask the user).
  // Req 4.5 says nothing about ties. The design (section 3) and tasks.md 2.4 say "ties go by city hint, then
  // alphabetically". suggest.ts compares digit runs as numbers (a natural sort) for that last step. With plain
  // alphabetical order "E 70th St" ("e 70") would come before "E 7th St" ("e 7t") for the query "74 e 7", because
  // '0' sorts before 't'. These tests assert what the code does today: 7th before 70th, 14th before 100th.
  it("orders digit runs numerically within a tie (natural sort), not strictly alphabetically", () => {
    const r = query(real, "74 e 7", "manhattan");
    const streets = names(r);
    expect(r.every((s) => s.house === "74" && s.city === "manhattan")).toBe(true);
    expect(streets[0]).toBe("E 7th St");
    expect(streets[1]).toBe("E 70th St");
    expect(streets.indexOf("E 7th St")).toBeLessThan(streets.indexOf("E 70th St"));
  });

  it("natural order on a hand-built index: 7th < 14th < 100th, where plain alphabetical gives 100th < 14th < 7th", () => {
    const m = tiny([
      ["E 100th St", "e|100|st", 0, ""],
      ["E 14th St", "e|14|st", 0, ""],
      ["E 7th St", "e|7|st", 0, ""],
    ]);
    // "e 1" is a prefix of the cores 14 and 100 (E 7th St does not match).
    expect(names(query(m, "e 1"))).toEqual(["E 14th St", "E 100th St"]);
    expect(names(query(m, "e 7"))).toEqual(["E 7th St"]);
  });
});

describe("4.3 the house number is shown exactly as typed", () => {
  const show = (text: string) => query(real, text, "manhattan").map((s) => s.house);

  it("plain number", () => {
    const h = show("74 e 7");
    expect(h.length).toBeGreaterThan(0);
    expect(new Set(h)).toEqual(new Set(["74"]));
  });

  it("number with 1/2, with the spacing as typed", () => {
    expect(new Set(show("74 1/2 e 7th st"))).toEqual(new Set(["74 1/2"]));
    expect(new Set(show("74  1/2 e 7th st"))).toEqual(new Set(["74  1/2"]));
    expect(query(real, "74 1/2 e 7th st", "manhattan")[0].street).toBe("E 7th St");
  });

  it("number with one letter, in the case typed", () => {
    expect(new Set(show("74A e 7th st"))).toEqual(new Set(["74A"]));
    expect(new Set(show("74a e 7th st"))).toEqual(new Set(["74a"]));
  });

  it("is on every suggestion, not just the first", () => {
    const r = query(real, "123 7th st", "manhattan");
    expect(r.length).toBeGreaterThan(1);
    expect(r.every((s) => s.house === "123")).toBe(true);
  });

  it("is empty when the text has no house number (including a street that starts with an ordinal)", () => {
    expect(show("e 7th st").every((h) => h === "")).toBe(true);
    expect(show("7th st").every((h) => h === "")).toBe(true);
  });

  it("the suggestion states no more than the typed number: the same street with other numbers differs only in house", () => {
    const a = query(real, "1 e 7th st", "manhattan");
    const b = query(real, "99999 e 7th st", "manhattan");
    expect(b.map((s) => ({ ...s, house: "" }))).toEqual(a.map((s) => ({ ...s, house: "" })));
    expect(b[0].house).toBe("99999");
  });
});

describe("4.2 / 4.13 limits and empty input", () => {
  it("returns at most 8 suggestions", () => {
    const many = tiny(Array.from({ length: 20 }, (_, i): SuggestEntry => [`Elm ${i} St`, `|elm ${i}|st`, 0, ""]));
    expect(query(many, "elm")).toHaveLength(8);
    expect(query(real, "e").length).toBeLessThanOrEqual(8);
    expect(query(real, "mount").length).toBeLessThanOrEqual(8);
  });

  it("returns nothing for empty text, a house number alone, or text that matches no street", () => {
    expect(query(real, "")).toEqual([]);
    expect(query(real, "   ")).toEqual([]);
    expect(query(real, "74 ")).toEqual([]);
    expect(query(real, "zzzzqx")).toEqual([]);
  });

  it("carries the vanished flag of the entry; hand-built index", () => {
    const m = tiny([], [["Chambers St", "|chambers|st", 1, ""], ["Charles St", "|charles|st", 0, ""]]);
    const r = query(m, "ch");
    expect(r.map((s) => [s.street, s.vanished])).toEqual([["Chambers St", true], ["Charles St", false]]);
  });
});
