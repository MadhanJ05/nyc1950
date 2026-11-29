// Request validation and the city-alias coverage decision.
// Requirements 10.1 to 10.10, 10.12, 10.13, 10.14, 11.1.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CoverageTableError,
  aliasCity,
  cityZipConflictResponse,
  coverageDecision,
  geocoderCity,
  loadCoverageTable,
  normalizeCity,
  notCoveredResponse,
  parseCoverageTable,
  stripTrailingState,
  zipCity,
} from "../../src/lib/resolver/coverage";
import { buildGeocodeUrl } from "../../src/lib/resolver/geocoder";
import { invalidRequestResponse, validate, type ValidRequest } from "../../src/lib/resolver/validate";

const repo = path.resolve(import.meta.dirname, "..", "..", "..");
const realTablePath = path.join(repo, "data", "ref", "coverage.json");
const tmpDir = path.join(repo, "tests", "results", "tmp", "validate-test");
mkdirSync(tmpDir, { recursive: true });

function fields(raw: unknown) {
  const r = validate(raw);
  return r.ok ? null : r.invalid_fields;
}
const ok = (raw: unknown): ValidRequest => {
  const r = validate(raw);
  if (!r.ok) throw new Error(`expected valid, got ${r.invalid_fields.join(",")}`);
  return r.request;
};

describe("validate: address", () => {
  it("accepts a trimmed address and splits house number and street", () => {
    const v = ok({ address: "  74 E 7th St ", city: "New York" });
    expect(v).toEqual({ address: "74 E 7th St", house_number: "74", street: "E 7th St", city: "New York", zip: null });
  });
  it("accepts a house number with one letter and up to 6 digits", () => {
    expect(ok({ address: "45A Main St", city: "Boston" }).house_number).toBe("45A");
    expect(ok({ address: "123456 Main St", city: "Boston" }).house_number).toBe("123456");
  });
  it.each([
    ["missing", undefined],
    ["not a string", 12],
    ["empty", ""],
    ["blank", "   "],
    ["no house number", "Main St"],
    ["7 digit house number", "1234567 Main St"],
    ["two letter suffix", "12AB Main St"],
    ["house number only", "74"],
    ["street of 1 char", "74 E"],
    ["street without a letter", "74 12"],
    ["over 200 characters", "1 " + "a".repeat(199)],
  ])("rejects an address that is %s", (_label, address) => {
    expect(fields({ address, city: "Boston" })).toEqual(["address"]);
  });
  it("accepts exactly 200 characters", () => {
    expect(validate({ address: "1 " + "a".repeat(198), city: "Boston" }).ok).toBe(true);
  });
});

describe("validate: city and zip", () => {
  it("rejects a city that is not a string", () => {
    expect(fields({ address: "1 Main St", city: 7 })).toEqual(["city"]);
  });
  it("rejects a city over 100 characters", () => {
    expect(fields({ address: "1 Main St", city: "c".repeat(101) })).toEqual(["city"]);
    expect(validate({ address: "1 Main St", city: "c".repeat(100) }).ok).toBe(true);
  });
  it.each(["1234", "123456", "abcde", "02108-12", "02108 1234", 2108])("rejects zip %j", (zip) => {
    expect(fields({ address: "1 Main St", city: "Boston", zip })).toEqual(["zip"]);
  });
  it.each(["02108", "02108-1234"])("accepts zip %s", (zip) => {
    expect(ok({ address: "1 Main St", zip }).zip).toBe(zip);
  });
  it("requires a city or a zip, and names both when neither is given", () => {
    expect(fields({ address: "1 Main St" })).toEqual(["city", "zip"]);
    expect(fields({ address: "1 Main St", city: "  ", zip: "" })).toEqual(["city", "zip"]);
    expect(fields({ address: "1 Main St", city: null, zip: null })).toEqual(["city", "zip"]);
  });
  it("accepts a zip with no city", () => {
    expect(ok({ address: "1 Main St", zip: "10003" }).city).toBeNull();
  });
  it("reports every failing field in a fixed order", () => {
    expect(fields({ address: "x", city: 1, zip: "1" })).toEqual(["address", "city", "zip"]);
  });
  it.each([null, undefined, "text", 5, []])("rejects a non-object body %j", (raw) => {
    expect(fields(raw)).toEqual(["address", "city", "zip"]);
  });
});

describe("invalid_request response", () => {
  it("names the failing fields, has no candidates and is a complete envelope", () => {
    const r = invalidRequestResponse(["address", "zip"]);
    expect(r.status).toBe("invalid_request");
    expect(r.candidates).toEqual([]);
    expect(r.invalid_fields).toEqual(["address", "zip"]);
    expect(r.message).toBe("Invalid request: address, zip");
    expect(r).toMatchObject({ city: null, candidate_total: 0, side_point: null, tie_break: "none",
      address_exists_today: null, map_position: null });
  });
});

describe("Coverage_Table loading", () => {
  it("loads the committed table with both cities and the required aliases", async () => {
    const t = await loadCoverageTable(realTablePath);
    expect(t.cities.manhattan.state).toBe("NY");
    expect(t.cities.boston.state).toBe("MA");
    expect(t.cities.manhattan.aliases).toEqual(["Manhattan", "New York", "New York City", "NYC", "NY"]);
    expect(t.cities.boston.aliases).toContain("Jamaica Plain");
    expect(t.cities.boston.aliases).toHaveLength(20);
  });

  const good = () => JSON.parse(JSON.stringify({
    cities: {
      manhattan: { state: "NY", aliases: ["NYC"], zips: [[10001, 10282]] },
      boston: { state: "MA", aliases: ["Boston"], zips: [2163] },
    },
  }));

  it("throws CoverageTableError for a missing file", async () => {
    await expect(loadCoverageTable(path.join(tmpDir, "does-not-exist.json"))).rejects.toBeInstanceOf(CoverageTableError);
  });
  it("throws CoverageTableError for invalid JSON", async () => {
    const p = path.join(tmpDir, "bad.json");
    writeFileSync(p, "{ not json");
    await expect(loadCoverageTable(p)).rejects.toBeInstanceOf(CoverageTableError);
  });
  it("throws CoverageTableError when a Covered_City is missing", () => {
    const t = good();
    delete t.cities.boston;
    expect(() => parseCoverageTable(t)).toThrow(CoverageTableError);
  });
  it.each([
    ["no aliases", (t: any) => { t.cities.boston.aliases = []; }],
    ["non-string alias", (t: any) => { t.cities.boston.aliases = [3]; }],
    ["missing state", (t: any) => { delete t.cities.boston.state; }],
    ["bad zip entry", (t: any) => { t.cities.boston.zips = [[5, 2]]; }],
    ["alias in both cities", (t: any) => { t.cities.boston.aliases.push("nyc"); }],
    ["cities not an object", (t: any) => { t.cities = null; }],
  ])("throws CoverageTableError for %s", (_l, mutate) => {
    const t = good();
    mutate(t);
    expect(() => parseCoverageTable(t)).toThrow(CoverageTableError);
  });
  it("a coverage failure is an error, never a not_covered decision", async () => {
    // A request that would be not_covered with a good table ("Chicago") must still
    // surface the failure when the table cannot be loaded.
    const req = ok({ address: "1 Main St", city: "Chicago" });
    const decide = async (p: string) => coverageDecision(req, await loadCoverageTable(p));
    await expect(decide(path.join(tmpDir, "nope.json"))).rejects.toBeInstanceOf(CoverageTableError);
    expect(await decide(realTablePath)).toEqual({ covered: false });
  });
});

describe("city alias normalization and coverage decision", () => {
  it("normalizes case, punctuation and whitespace", () => {
    expect(normalizeCity("  N.Y.C. ")).toBe("nyc");
    expect(normalizeCity(" New   York\tCity ")).toBe("new york city");
    expect(normalizeCity("East-Boston!")).toBe("eastboston");
  });

  const table = parseCoverageTable(JSON.parse(JSON.stringify({
    cities: {
      manhattan: { state: "NY", aliases: ["Manhattan", "New York", "New York City", "NYC", "NY"], zips: [[10001, 10282]] },
      boston: { state: "MA", aliases: ["Boston", "Jamaica Plain", "West End"], zips: [[2108, 2137], 2163] },
    },
  })));
  const decide = (city: string, zip?: string) => coverageDecision(ok({ address: "1 Main St", city, zip }), table);

  it.each(["N.Y.C.", " NYC ", "nyc", "new  york", "New York City", "NEW YORK", "ny", "Manhattan"])(
    "city %j is Manhattan", (city) => {
      expect(decide(city)).toEqual({ covered: true, city: "manhattan", state: "NY" });
    });
  it.each(["Boston", "boston.", "JAMAICA   PLAIN", "West End"])("city %j is Boston", (city) => {
    expect(decide(city)).toEqual({ covered: true, city: "boston", state: "MA" });
  });
  it.each(["Chicago", "Detroit", "Washington", "Minneapolis", "Hutchinson", "Brooklyn", "Newton"])(
    "city %s is not covered", (city) => {
      expect(decide(city)).toEqual({ covered: false });
    });

  describe("ZIP decision (10.6 to 10.8)", () => {
    const req = (o: { city?: string; zip?: string }) => coverageDecision(ok({ address: "1 Main St", ...o }), table);

    it("10.6: a ZIP alone decides the city, from a range or a single value", () => {
      expect(req({ zip: "10003" })).toEqual({ covered: true, city: "manhattan", state: "NY", fromZip: true });
      expect(req({ zip: "10001" })).toMatchObject({ city: "manhattan", fromZip: true });
      expect(req({ zip: "10282" })).toMatchObject({ city: "manhattan", fromZip: true });
      expect(req({ zip: "02108" })).toEqual({ covered: true, city: "boston", state: "MA", fromZip: true });
      expect(req({ zip: "02163" })).toMatchObject({ city: "boston", fromZip: true });
    });
    it("10.6: only the first 5 digits of a ZIP+4 count", () => {
      expect(req({ zip: "10003-1234" })).toMatchObject({ city: "manhattan", fromZip: true });
      expect(req({ zip: "02137-9999" })).toMatchObject({ city: "boston", fromZip: true });
    });
    it("10.6: a city that matches no alias falls back to a covered ZIP", () => {
      expect(req({ city: "Gotham", zip: "10003" })).toMatchObject({ covered: true, city: "manhattan", fromZip: true });
    });
    it("10.6: a ZIP just outside every entry covers nothing", () => {
      expect(req({ zip: "10283" })).toEqual({ covered: false });
      expect(req({ zip: "02138" })).toEqual({ covered: false });
      expect(req({ city: "Chicago", zip: "60601" })).toEqual({ covered: false });
    });
    it("10.7: a city alias and a ZIP of the other city is a conflict", () => {
      expect(req({ city: "Boston", zip: "10003" })).toEqual({ covered: false, conflict: "city_zip" });
      expect(req({ city: "NYC", zip: "02108" })).toEqual({ covered: false, conflict: "city_zip" });
    });
    it("10.7: the conflict response is invalid_request naming city and zip, with no candidates", () => {
      const r = cityZipConflictResponse();
      expect(r.status).toBe("invalid_request");
      expect(r.invalid_fields).toEqual(["city", "zip"]);
      expect(r.candidates).toEqual([]);
      expect(r.message).toContain("city");
      expect(r.message).toContain("zip");
      expect(r.message).toContain("different cities");
    });
    it("10.5, 10.8: a city alias with a matching or unknown ZIP is covered by the city", () => {
      expect(req({ city: "Boston", zip: "02108" })).toMatchObject({ city: "boston" });
      expect(req({ city: "Boston", zip: "99999" })).toMatchObject({ city: "boston" });
      expect(req({ city: "New York", zip: "60601" })).toMatchObject({ city: "manhattan" });
    });
    it("10.8: the unknown ZIP is passed on to the geocoder URL, with the city", () => {
      const d = req({ city: "Boston", zip: "99999" });
      if (!d.covered) throw new Error("expected covered");
      const url = new URL(buildGeocodeUrl({ street: "1 Main St", city: "Boston", state: d.state, zip: "99999" }));
      expect(url.searchParams.get("address")).toBe("1 Main St, Boston, MA 99999");
    });
    it("11.1: the geocoder URL has no city when coverage came from the ZIP", () => {
      const d = req({ city: "Gotham", zip: "10003" });
      if (!d.covered) throw new Error("expected covered");
      const city = d.fromZip ? null : "Gotham";
      const url = new URL(buildGeocodeUrl({ street: "1 Main St", city, state: d.state, zip: "10003" }));
      expect(url.searchParams.get("address")).toBe("1 Main St, NY 10003");
    });
    it("zipCity: null for a missing or non-numeric ZIP", () => {
      expect(zipCity(null, table)).toBeNull();
      expect(zipCity("abcde", table)).toBeNull();
    });
  });

  it("not_covered response has no candidates and the fixed message", () => {
    const r = notCoveredResponse();
    expect(r.status).toBe("not_covered");
    expect(r.candidates).toEqual([]);
    expect(r.message).toBe("This address isn't covered yet. We cover Manhattan and Boston.");
  });

  it("property: decoration of an alias with case, punctuation and extra spaces still matches", () => {
    const aliases = ["Manhattan", "New York City", "NYC", "Boston", "Jamaica Plain", "West End"];
    fc.assert(fc.property(
      fc.constantFrom(...aliases), fc.boolean(), fc.constantFrom("", " ", "  ", "\t"), fc.constantFrom("", ".", ","),
      (alias, upper, pad, punct) => {
        const city = pad + (upper ? alias.toUpperCase() : alias.toLowerCase()).split(" ").join("  ") + punct + pad;
        const expected = table.aliasIndex.get(normalizeCity(alias));
        const d = decide(city.trim() === "" ? alias : city);
        expect(d.covered && d.city).toBe(expected);
      }));
  });
});

// Trailing_State in the city (10.15 to 10.18). Smoke test: "New York, NY" was rejected as not covered.
describe("Trailing_State in the city (10.15 to 10.18)", () => {
  const table = parseCoverageTable(JSON.parse(JSON.stringify({
    cities: {
      manhattan: { state: "NY", aliases: ["Manhattan", "New York", "New York City", "NYC", "NY"], zips: [[10001, 10282]] },
      boston: { state: "MA", aliases: ["Boston", "Dorchester", "Jamaica Plain", "West End"], zips: [[2108, 2137], 2163] },
    },
  })));
  const decide = (city: string, zip?: string) => coverageDecision(ok({ address: "1 Main St", city, zip }), table);
  const MANHATTAN = { covered: true, city: "manhattan", state: "NY" } as const;
  const BOSTON = { covered: true, city: "boston", state: "MA" } as const;

  it.each([
    "New York, NY", "New York City, NY", "Manhattan, NY", "NYC", "NYC, NY", "NY", "NY, NY", "N.Y.C., N.Y.", "new york, ny",
    "New York ,NY", " New York,  ny ",
  ])("accepted Manhattan: %j", (city) => {
    expect(decide(city)).toEqual(MANHATTAN);
  });
  it.each(["Boston, MA", "Dorchester, ma", "Jamaica Plain, MA", "Boston, M.A."])("accepted Boston: %j", (city) => {
    expect(decide(city)).toEqual(BOSTON);
  });
  it.each([
    "New York, CA", "Boston, NY", "Manhattan, MA", "Chicago, IL", "Springfield, MA", ", NY", "New York NY",
    "New York, NY, NY", "New York, NYC", "Boston MA",
  ])("still not covered: %j", (city) => {
    expect(decide(city)).toEqual({ covered: false });
  });

  it("a rejected Trailing_State also rejects what the unstripped text would match (`, NY` is not the alias `ny`)", () => {
    expect(table.aliasIndex.get(normalizeCity(", NY"))).toBe("manhattan");
    expect(decide(", NY")).toEqual({ covered: false });
    expect(stripTrailingState(", NY", table)).toEqual({ kind: "rejected" });
  });
  it("a rejected Trailing_State falls back to a covered ZIP (10.6)", () => {
    expect(decide("Chicago, IL", "10003")).toMatchObject({ covered: true, city: "manhattan", fromZip: true });
    expect(decide("Boston, NY", "10003")).toMatchObject({ covered: true, city: "manhattan", fromZip: true });
  });
  it("10.17: a city accepted through a Trailing_State still conflicts with the other city's ZIP", () => {
    expect(decide("New York, NY", "02108")).toEqual({ covered: false, conflict: "city_zip" });
    expect(decide("Boston, MA", "10003")).toEqual({ covered: false, conflict: "city_zip" });
  });
  it("10.17: an accepted Trailing_State with a ZIP outside the table keeps the city (10.8)", () => {
    expect(decide("New York, NY", "99999")).toEqual(MANHATTAN);
  });

  it("stripTrailingState returns absent, accepted and rejected", () => {
    expect(stripTrailingState("New York", table)).toEqual({ kind: "absent" });
    expect(stripTrailingState("N.Y.C.", table)).toEqual({ kind: "absent" });
    expect(stripTrailingState("New York, NY", table)).toEqual({ kind: "accepted", city: "manhattan", name: "New York" });
    expect(stripTrailingState("Chicago, IL", table)).toEqual({ kind: "rejected" });
  });
  it("10.17: the geocoder city loses an accepted Trailing_State and is otherwise as typed", () => {
    expect(geocoderCity("New York, NY", table)).toBe("New York");
    expect(geocoderCity("Boston, MA", table)).toBe("Boston");
    expect(geocoderCity("Boston", table)).toBe("Boston");
    expect(geocoderCity("N.Y.C.", table)).toBe("N.Y.C.");
    expect(aliasCity("New York, NY", table)).toBe("manhattan");
  });

  // 10.19 (deploy finding, 29 Nov 2026): the Census_Geocoder finds no match under "Manhattan, NY", so the Coverage_Table
  // sends its place name "New York" instead; every other city goes as 10.17 says.
  const named = parseCoverageTable(JSON.parse(JSON.stringify({
    cities: {
      manhattan: { state: "NY", aliases: ["Manhattan", "New York", "NYC"], geocoder_names: { Manhattan: "New York" }, zips: [[10001, 10282]] },
      boston: { state: "MA", aliases: ["Boston", "Dorchester"], zips: [[2108, 2137]] },
    },
  })));
  it.each([
    ["Manhattan", "New York"], ["manhattan", "New York"], [" MANHATTAN ", "New York"], ["Manhattan, NY", "New York"],
    ["manhattan, n.y.", "New York"], ["New York", "New York"], ["NYC", "NYC"], ["Dorchester", "Dorchester"],
    ["Boston, MA", "Boston"], ["Manhattan, MA", "Manhattan, MA"], ["Chicago", "Chicago"],
  ])("10.19: the geocoder city of %j is %j", (city, sent) => {
    expect(geocoderCity(city, named)).toBe(sent);
  });
  it("10.19: the committed Coverage_Table sends New York for Manhattan and nothing else changes", async () => {
    const real = await loadCoverageTable(realTablePath);
    expect(geocoderCity("Manhattan", real)).toBe("New York");
    expect([...real.geocoderNames]).toEqual([["manhattan", "New York"]]);
    for (const a of ["New York", "New York City", "NYC", "NY", "Boston", "Dorchester", "Jamaica Plain"]) expect(geocoderCity(a, real)).toBe(a);
  });
  it.each([
    ["a key that is not an alias of the city", { Brooklyn: "New York" }],
    ["a key that is the other city's alias", { NYC: "New York", Boston: "Boston" }],
    ["an empty place name", { Manhattan: " " }],
    ["a non-string place name", { Manhattan: 3 }],
    ["an array", ["New York"]],
  ])("10.19: geocoder_names with %s is a CoverageTableError", (_l, names) => {
    const t = JSON.parse(JSON.stringify({
      cities: {
        manhattan: { state: "NY", aliases: ["Manhattan", "NYC"], zips: [[10001, 10282]] },
        boston: { state: "MA", aliases: ["Boston"], zips: [2163] },
      },
    }));
    t.cities.manhattan.geocoder_names = names;
    expect(() => parseCoverageTable(t)).toThrow(CoverageTableError);
  });

  // Property 33: appending a city's own state, in any case and with or without periods, changes nothing.
  const own = [["manhattan", "NY", ["Manhattan", "New York", "New York City", "NYC", "NY"]],
    ["boston", "MA", ["Boston", "Dorchester", "Jamaica Plain", "West End"]]] as const;
  const aliasArb = fc.constantFrom(...own.flatMap(([city, state, aliases]) => aliases.map((a) => ({ city, state, alias: a }))));
  const zipArb = fc.constantFrom<string | undefined>(undefined, "10003", "02108", "99999");
  const caseArb = fc.constantFrom((s: string) => s, (s: string) => s.toLowerCase(), (s: string) => s.toUpperCase());
  const dotArb = fc.constantFrom("", ".");
  const ws = fc.constantFrom("", " ", "  ");

  it("property 33: appending the own state gives the same decision as the alias alone", () => {
    fc.assert(fc.property(aliasArb, zipArb, caseArb, dotArb, ws, ws, ({ alias, state }, zip, f, dot, w1, w2) => {
      const st = f(state).split("").join(dot) + dot;
      expect(decide(`${alias}${w1},${w2}${st}`, zip)).toEqual(decide(alias, zip));
    }));
  });
  it("property 33: appending the other city's state, or any other two letters, gives the decision without the city", () => {
    const letters = fc.stringMatching(/^[A-Za-z]{2}$/);
    fc.assert(fc.property(aliasArb, zipArb, letters, ({ state, alias }, zip, code) => {
      fc.pre(code.toUpperCase() !== state);
      const expected = zip === undefined ? { covered: false } : coverageDecision(ok({ address: "1 Main St", zip }), table);
      const got = decide(`${alias}, ${code}`, zip);
      expect(got).toEqual(expected);
    }));
  });
  // Property 34: a city without a Trailing_State behaves as under 10.4.
  it("property 34: no Trailing_State, no change; two commas or no comma match nothing", () => {
    fc.assert(fc.property(aliasArb, ({ alias, city, state }) => {
      expect(stripTrailingState(alias, table)).toEqual({ kind: "absent" });
      expect(decide(alias)).toEqual({ covered: true, city, state });
      expect(decide(`${alias}, ${state}, ${state}`)).toEqual({ covered: false });
      expect(decide(`${alias} ${state}`)).toEqual({ covered: false });
      expect(stripTrailingState(`, ${state}`, table)).toEqual({ kind: "rejected" });
    }));
  });
});
