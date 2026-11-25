// Suggestion_Builder on the committed inputs, in memory. Writes nothing to disk (the builder's `run()` is not called).
// Validates: Requirements 3.13, 28.2 (plus 3.11 and 3.12 for the size limit and the committed index).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_PATHS, MAX_GZIP_BYTES, buildSuggestIndex, loadInputs, nonStreetReason, type BuildResult } from "../../scripts/suggest-build";

const OUTCOMES = ["current", "typo", "vanished", "undecided", "exists_today", "not_in_outlines"];

let first: BuildResult;
let westEndStreets: string[];

beforeAll(() => {
  const loaded = loadInputs();
  westEndStreets = loaded.westEnd;
  first = buildSuggestIndex(loaded.inputs, loaded.westEnd);
});

describe("Suggestion_Builder on the committed inputs", () => {
  it("does not offer Amsterdan Ave as a Suggestion street (Req 3.13)", () => {
    const manhattan = first.index.cities.manhattan.streets;
    for (const [city, c] of Object.entries(first.index.cities)) {
      expect(c.streets.some((e) => e[0] === "Amsterdan Ave"), `${city} has a street named Amsterdan Ave`).toBe(false);
    }
    // The misspelling resolves to the real street, which carries it as "also" text, and nothing is flagged Vanished for it.
    const amsterdam = manhattan.filter((e) => e[0] === "Amsterdam Ave");
    expect(amsterdam.length).toBeGreaterThan(0);
    expect(amsterdam.every((e) => e[2] === 0)).toBe(true);
    expect(amsterdam.some((e) => e[3].includes("Amsterdan Ave"))).toBe(true);
    expect(first.report.cities.manhattan.vanished).not.toContain("Amsterdan Ave");
    expect(first.report.cities.manhattan.typo_names.map((t) => t.name)).not.toContain("Amsterdan Ave");
  });

  it("offers no river, limit, greenway, boundary or extended-stub name (group 2 review)", () => {
    const absent: Record<string, string[]> = {
      manhattan: ["East River (West Channel)", "Hudson River", "Upper Bay", "Borough limit", "Hudson River Greenway", "E. 72nd extended", "W. 125th extended", "Peck Slip extended", "West boundary of Baker Field"],
      boston: ["Charles River", "Mystic River", "Neponset River", "Fort Point Channel", "City limits", "City limits (Charles River)", "Ward Line", "Franklin Park boundary line", "Kilmarnock extended"],
    };
    for (const [city, names] of Object.entries(absent)) {
      const have = new Set(first.index.cities[city as "boston" | "manhattan"].streets.map((e) => e[0]));
      for (const n of names) expect(have.has(n), `${city} offers ${n}`).toBe(false);
    }
    // Every name of every entry passes the non-street rules.
    for (const [city, c] of Object.entries(first.index.cities)) {
      for (const e of c.streets) expect(nonStreetReason(e[0]), `${city}: ${e[0]}`).toBeNull();
    }
    // The report lists what was left out.
    expect(first.report.cities.manhattan.excluded_non_street.map((x) => x.name)).toContain("Hudson River");
  });

  it("offers no transcription junk, interstate or numbered road (coordinator review of group 3)", () => {
    const junk = ["W. 117th . Lenox Ave", "E. 83rd . E. 82nd . 1st Ave", "I- 278", "I-95", "I- 93 Frontage Rd", "Rd 3", "Elm St [illegible]", "Main St illegible", "W 5th [St"];
    for (const n of junk) expect(nonStreetReason(n), n).not.toBeNull();
    // Real names that only share a letter or a dot with the junk rules stay.
    for (const n of ["Ida B. Wells Way", "Rd Ave", "Irving Pl", "I St", "St. Marks Pl", "Ft. Washington Ave"]) expect(nonStreetReason(n), n).toBeNull();
    for (const [city, c] of Object.entries(first.index.cities)) {
      for (const e of c.streets) {
        expect(e[0], `${city}: ${e[0]}`).not.toMatch(/\[|illegible|\s\.\s|^I-\s*\d|^Rd\s+\d+$/i);
      }
    }
    expect(first.report.cities.manhattan.excluded_non_street.map((x) => x.name)).toContain("W. 117th . Lenox Ave");
  });

  it("keeps legitimate names, including streets that only look like non-streets", () => {
    const has = (city: "boston" | "manhattan", n: string) => first.index.cities[city].streets.some((e) => e[0] === n);
    for (const n of ["Broadway", "Park Ave", "Park Ave S", "E 7th St", "Bowery", "Pike Slip", "Harlem River Dr", "Wooster St Exd"]) {
      expect(has("manhattan", n), `manhattan ${n}`).toBe(true);
    }
    // "Boundary", "River" and "Exn" inside a real street name are not exclusions; bare TIGER names stay.
    for (const n of ["E Boundary Rd", "Charles River Ave", "Charles River Dam", "Eastern Ave Exn", "Broadway", "Bromley Park"]) {
      expect(has("boston", n), `boston ${n}`).toBe(true);
    }
  });

  it("keeps the West End streets that the 1950 pages write without a street type", () => {
    const boston = new Set(first.index.cities.boston.streets.map((e) => e[0]));
    for (const n of ["Chardon", "Barton", "McLean", "N. Russell", "S. Margin"]) expect(boston.has(n), n).toBe(true);
  });

  it("nonStreetReason gives a reason for non-streets only", () => {
    for (const n of ["East River", "Hudson River", "Harlem River", "Charles River", "Mystic River", "Borough limit", "City limits", "Hudson River Greenway", "E. 99th extended", "Ward Line"]) {
      expect(nonStreetReason(n), n).not.toBeNull();
    }
    for (const n of ["Broadway", "Park Avenue", "River St", "Riverside Dr", "E Boundary Rd", "Charles River Ave", "Greenwich St", "Wooster St Exd"]) {
      expect(nonStreetReason(n), n).toBeNull();
    }
  });

  it("reports every West End street name with an outcome (Req 3.13, 28.2)", () => {
    const file = JSON.parse(readFileSync(DEFAULT_PATHS.westEnd, "utf8")) as { streets: { name: string; kind: string }[] };
    const expected = file.streets.filter((s) => s.kind === "street").map((s) => s.name);
    expect(expected.length).toBeGreaterThan(0);
    expect(westEndStreets).toEqual(expected);
    expect(first.report.west_end.map((w) => w.name)).toEqual(expected);
    for (const w of first.report.west_end) expect(OUTCOMES, `outcome of ${w.name}`).toContain(w.outcome);
  });

  it("flags every West End street reported as vanished in the index", () => {
    const flagged = new Set(first.index.cities.boston.streets.filter((e) => e[2] === 1).map((e) => e[0].toLowerCase()));
    for (const w of first.report.west_end.filter((x) => x.outcome === "vanished")) {
      expect(w.names.some((n) => flagged.has(n.toLowerCase())), `${w.name} is flagged Vanished`).toBe(true);
    }
  });

  it("runs with the Map_Tiles, so the West End outcomes are decided (Req 3.5, 3.6, 3.13, 28.2)", () => {
    const manifest = JSON.parse(readFileSync(path.join(DEFAULT_PATHS.mapDir, "manifest.json"), "utf8")) as Record<string, string>;
    expect(first.report.tiles_used).toBe(Object.keys(manifest).length);
    expect(first.report.tiles_used).toBeGreaterThan(0);
    const outcome = (n: string) => first.report.west_end.find((w) => w.name === n)?.outcome;
    // Streets whose 1950 name has no street edge near any of its outlined districts (Chardon St is gone; only New Chardon St remains).
    expect(outcome("Chardon")).toBe("vanished");
    expect(outcome("N. Russell")).toBe("vanished");
    // Every district that names these streets has a null Outline, so the test cannot run: Undecided, not flagged.
    for (const n of ["Barton", "McLean", "S. Margin"]) expect(outcome(n), n).toBe("undecided");
    // A misspelling of a current street is a Typo_Name and is left out of the index.
    expect(outcome("Farewell Ave")).toBe("typo");
    expect(first.index.cities.boston.streets.some((e) => e[0] === "Farewell Ave")).toBe(false);
    // The report lists the vanished and undecided names of Boston.
    expect(first.report.cities.boston.vanished).toEqual(expect.arrayContaining(["Chardon", "N. Russell"]));
    expect(first.report.cities.boston.undecided).toEqual(expect.arrayContaining(["Barton", "McLean", "S. Margin"]));
  });

  it("flags exactly the West End streets that meet the Vanished_Street definition", () => {
    const { inputs } = loadInputs();
    const streets = first.index.cities.boston.streets;
    const flaggedOf = (names: string[]) => streets.some((e) => e[2] === 1 && names.some((n) => n.toLowerCase() === e[0].toLowerCase()));
    for (const w of first.report.west_end) {
      const flagged = w.names.length > 0 && flaggedOf(w.names);
      if (w.outcome === "vanished") {
        expect(flagged, `${w.name} must be flagged`).toBe(true);
        // Independent check on the raw tiles: no road of that exact name in any outlined district that mentions it.
        const mentioning = inputs.outlines.boston.filter((ed) => ed.sides.some((s) => w.names.includes(s.trim())));
        expect(mentioning.length, `${w.name} has Mentioning_Districts`).toBeGreaterThan(0);
        expect(mentioning.some((ed) => ed.rings !== null), `${w.name} has an outlined district`).toBe(true);
        for (const ed of mentioning) {
          for (const road of inputs.tiles.get(ed.ed) ?? []) {
            expect(w.names.map((n) => n.toLowerCase()), `${ed.ed} has a road named ${road.name}`).not.toContain(road.name.toLowerCase());
          }
        }
      } else {
        // Current, typo, undecided, exists today and not-in-outlines are never flagged.
        expect(flagged, `${w.name} (${w.outcome}) must not be flagged`).toBe(false);
      }
    }
    expect(first.report.west_end.filter((w) => w.outcome === "vanished").length).toBeGreaterThan(0);
  });

  it("is deterministic: two builds from freshly read inputs are byte-identical (Req 3.12)", () => {
    const again = loadInputs();
    const second = buildSuggestIndex(again.inputs, again.westEnd);
    expect(second.json).toBe(first.json);
    expect(second.sha8).toBe(first.sha8);
    expect(second.report).toEqual(first.report);
  });

  it("stays within the 250 KB gzip limit (Req 3.11)", () => {
    expect(MAX_GZIP_BYTES).toBe(250 * 1024);
    expect(first.gzipBytes).toBeGreaterThan(0);
    expect(first.gzipBytes).toBeLessThanOrEqual(MAX_GZIP_BYTES);
  });

  it("matches the committed index and pointer, so a stale index fails the build", () => {
    const dir = DEFAULT_PATHS.suggestDir;
    const expectedFile = `index.${first.sha8}.json`;
    expect(first.report.index.file).toBe(expectedFile);

    const pointer = JSON.parse(readFileSync(path.join(dir, "current.json"), "utf8")) as { file: string };
    expect(pointer, "current.json is stale: run `npm --prefix app run suggest:build`").toEqual({ file: expectedFile });

    const indexPath = path.join(dir, expectedFile);
    expect(existsSync(indexPath), `${expectedFile} is missing: run \`npm --prefix app run suggest:build\``).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toBe(first.json);

    expect(readdirSync(dir).filter((f) => /^index\..+\.json$/.test(f))).toEqual([expectedFile]);
  });
});

// Task 12.1 (Req 3.15 to 3.17): the committed index holds no code, route number or unnamed road, and still holds the
// short real streets. Reads the committed file, not a fresh build.
describe("Non_Street_Rules on the committed index (Req 3.17)", () => {
  const committed = async (): Promise<string[]> => {
    const { readFile } = await import("node:fs/promises");
    const dir = path.join(__dirname, "..", "..", "public", "suggest");
    const current = JSON.parse(await readFile(path.join(dir, "current.json"), "utf8")) as { file: string };
    const index = JSON.parse(await readFile(path.join(dir, current.file), "utf8")) as { cities: Record<string, { streets: string[][] }> };
    return Object.values(index.cities).flatMap((c) => c.streets.map((e) => e[0]!));
  };

  it("has no N071\u2026N447 code, no 23Ne 2, no Rd O, no Rd 7 N, no State Rte 1a and no Unnamed Rd- South Pt", async () => {
    const names = await committed();
    const bad = names.filter((n) => /^N\d{3}$|^\d+[A-Za-z]{2}\s+\d+$|^Rd\s|^State\s+Rte\b|^Unnamed\b|\bHOV\b/i.test(n));
    expect(bad).toEqual([]);
    for (const n of ["N071", "N447", "23Ne 2", "Rd O", "Rd 7 N", "State Rte 1a", "Unnamed Rd- South Pt", "Unnamed Driveway", "Rd 3 HOV"]) {
      expect(nonStreetReason(n), n).not.toBeNull();
    }
  });

  it("still has A St, K St, N St, F D R Dr and W 59 St", async () => {
    const have = new Set(await committed());
    for (const n of ["A St", "K St", "N St", "F D R Dr", "W 59 St"]) expect(have.has(n), n).toBe(true);
    for (const n of ["A St", "K St", "N St", "F D R Dr", "W 59 St"]) expect(nonStreetReason(n), n).toBeNull();
  });
});
