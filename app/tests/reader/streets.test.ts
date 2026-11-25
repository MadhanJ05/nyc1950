// Street_Continuity (requirement 21.1 to 21.6, 21.9, 21.11, 21.12; design 19.6). Offline, no model call.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import path from "node:path";
import { createDatasetLoader } from "../../src/lib/resolver/dataset";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { EMPTY_ALIASES, buildAliasIndex, carryForward, interpretPages, type PageSlot } from "../../src/lib/reader/match";
import {
  buildKnownStreetSet,
  inheritStreets,
  snapStreet,
  snapStreetNaive,
  type KnownStreetSet,
} from "../../src/lib/reader/streets";
import { createKnownStreetsLoader, knownStreetsFor, parseStreetNames } from "../../src/lib/reader/streetNames";
import type { LogEvent } from "../../src/lib/reader/log";
import type { EffectiveLine, InterpretContext, PageScan, ScanEntry } from "../../src/lib/reader/types";

const ctx: InterpretContext = { city: "manhattan", aliases: EMPTY_ALIASES, known: null };
const E7 = "East 7 Street";

const e = (line: number, house_number: string, street = "", unit = ""): ScanEntry => ({
  line,
  house_number,
  unit,
  street,
  confidence: "high",
});
const page = (image_index: number, entries: ScanEntry[]): PageSlot => ({
  state: "scanned",
  file: `p${image_index}.jpg`,
  image_index,
  scan: { v: 1, entries } as PageScan,
});
const one = (entries: ScanEntry[]): EffectiveLine[] => interpretPages([page(7, entries)], ctx)[0].lines;

describe("Street_Continuity on sheet 7 of ED 31-533 (requirement 21.2, 21.10)", () => {
  const previous = page(6, [e(30, "10", "Avenue A")]);
  const sheet7 = page(7, [
    e(1, "74"),
    e(3, "74"),
    e(4, "74"),
    ...[6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) => e(n, "74", E7, `${n}F`)),
  ]);
  const [, p7] = interpretPages([previous, sheet7], ctx);

  it("lines 1, 3 and 4 take East 7 Street from lines 6 to 14, marked inherited", () => {
    for (const n of [1, 3, 4]) {
      expect(p7.lines[n - 1]).toMatchObject({ house: "74", street: E7, street_basis: "inherited", written_street: "" });
    }
  });
  it("beats the street carried from the previous Page", () => {
    const [, plain] = interpretPages([previous, sheet7]); // no context: the carry alone
    expect(plain.lines[0]).toMatchObject({ street: "Avenue A", street_basis: "carried" });
    expect(p7.lines[0].street).toBe(E7);
  });
  it("keeps lines 6 to 14 written, with their own street", () => {
    for (let n = 6; n <= 14; n++) {
      expect(p7.lines[n - 1]).toMatchObject({ street: E7, written_street: E7, street_basis: "written", street_snapped_to: "" });
    }
  });
  it("does not change the entries or the cached scan", () => {
    const before = JSON.stringify(sheet7);
    interpretPages([previous, sheet7], ctx);
    expect(JSON.stringify(sheet7)).toBe(before);
    expect(p7.entries).toEqual(interpretPages([previous, sheet7])[1].entries);
  });
});

describe("inheritStreets rules", () => {
  it("inherits nothing when two Written_Streets of the house disagree (requirement 21.3)", () => {
    const lines = one([e(1, "74"), e(3, "74", E7), e(5, "74", "West 10 Street")]);
    expect(lines[0]).toMatchObject({ house: "74", street: "", street_basis: "none" });
    expect(lines[2]).toMatchObject({ street_basis: "written", street: E7 });
    expect(lines[4]).toMatchObject({ street_basis: "written", street: "West 10 Street" });
  });
  it("keeps the carried street when the sources disagree", () => {
    const lines = interpretPages(
      [page(6, [e(30, "10", "Avenue A")]), page(7, [e(1, "74"), e(3, "74", E7), e(5, "74", "West 10 Street")])],
      ctx,
    )[1].lines;
    expect(lines[0]).toMatchObject({ street: "Avenue A", street_basis: "carried" });
  });
  it("treats sources that are a Street_Match of each other as agreeing (type may be missing)", () => {
    const lines = one([e(1, "74"), e(3, "74", "East 7 Street"), e(5, "74", "E 7 St")]);
    expect(lines[0]).toMatchObject({ street: "East 7 Street", street_basis: "inherited" });
  });
  it("takes the Written_Street of the nearest line, exactly as stored", () => {
    // Line 6 is closer to line 7 than line 1 is, and the two spellings are a Street_Match.
    const lines = one([e(1, "74", "East 7 Street"), e(6, "74", "E 7 St"), e(7, "74")]);
    expect(lines[6]).toMatchObject({ street: "E 7 St", street_basis: "inherited" });
  });
  it("takes the earlier line when two are at the same distance", () => {
    const lines = one([e(2, "74", "East 7 Street"), e(4, "74", "E 7 St"), e(3, "74")]);
    expect(lines[2]).toMatchObject({ street: "East 7 Street", street_basis: "inherited" });
  });
  it("does not carry an inherited street to later lines (requirement 21.5)", () => {
    const lines = one([e(1, "74"), e(3, "80"), e(5, "74", E7)]);
    expect(lines[0]).toMatchObject({ street: E7, street_basis: "inherited" });
    expect(lines[2]).toMatchObject({ house: "80", street: "", street_basis: "none" });
  });
  it("does not collect an inherited line as a source (no chaining)", () => {
    // The only Written_Street is on a different house; line 1 and line 2 (same house, no street) get nothing.
    const lines = one([e(1, "74"), e(2, "74"), e(4, "80", E7)]);
    expect(lines[0].street_basis).toBe("none");
    expect(lines[1].street_basis).toBe("none");
  });
  it("does nothing for a line with an empty house (requirement 21.11)", () => {
    const lines = one([e(1, ""), e(5, "74", E7)]);
    expect(lines[0]).toMatchObject({ house: "", street: "", street_basis: "none" });
  });
  it("does not read another Page (requirement 21.5)", () => {
    const [, p7] = interpretPages([page(5, [e(1, "74", E7), e(2, "80")]), page(7, [e(1, "74")])], ctx);
    expect(p7.lines[0]).toMatchObject({ street: "", street_basis: "none" });
    const consecutive = interpretPages([page(6, [e(1, "74", E7)]), page(7, [e(1, "74")])], ctx)[1];
    expect(consecutive.lines[0]).toMatchObject({ street: E7, street_basis: "carried" });
  });
  it("takes nothing from a failed Page and gives no lines for it (requirement 21.12)", () => {
    for (const state of ["scan_failed", "fetch_failed"] as const) {
      const out = interpretPages(
        [{ state, file: "p6.jpg", image_index: 6 }, page(7, [e(1, "74"), e(3, "80", E7)])],
        ctx,
      );
      expect(out).toHaveLength(1);
      expect(out[0].lines[0]).toMatchObject({ street: "", street_basis: "none" });
    }
  });
  it("is idempotent on its own output (requirement 21.9)", () => {
    const lines = one([e(1, "74"), e(3, "74", E7), e(4, "74"), e(6, "80"), e(8, "80", "West 10 Street")]);
    expect(lines.some((l) => l.street_basis === "inherited")).toBe(true);
    const again = inheritStreets(structuredClone(lines), ctx);
    expect(again).toEqual(lines);
  });
});

describe("interpretPages without a context", () => {
  const slots = [page(6, [e(30, "10", "Avenue A")]), page(7, [e(1, "74"), e(3, "74", E7)])];
  it("never inherits and gives the same houses and streets as the carry alone", () => {
    const plain = interpretPages(slots);
    const withCtx = interpretPages(slots, ctx);
    expect(plain.flatMap((p) => p.lines).some((l) => l.street_basis === "inherited")).toBe(false);
    expect(plain[1].lines[0]).toMatchObject({ street: "Avenue A", street_basis: "carried" });
    expect(plain.map((p) => p.entries)).toEqual(withCtx.map((p) => p.entries));
    expect(plain.flatMap((p) => p.lines.map((l) => [l.house, l.written, l.confidence]))).toEqual(
      withCtx.flatMap((p) => p.lines.map((l) => [l.house, l.written, l.confidence])),
    );
  });
  it("carryForward stays a projection of interpretPages", () => {
    expect(carryForward(slots, ctx)).toEqual(interpretPages(slots, ctx).map(({ entries: _x, ...p }) => p));
    expect(carryForward(slots)).toEqual(interpretPages(slots).map(({ entries: _x, ...p }) => p));
  });
});

// ---------- Street_Snap (requirement 22; design 19.7) ----------

const REPO = path.resolve(__dirname, "../../..");
const realLoader = createKnownStreetsLoader({
  path: path.join(REPO, "data/ref/street_names.json"),
  dataset: createDatasetLoader({ dataRoot: path.join(REPO, "data/outlines") }),
});
const set = (names: string[], city: "boston" | "manhattan" = "boston"): KnownStreetSet =>
  buildKnownStreetSet(city, [], names.map((name) => ({ name, in1950Only: false })));

describe("Street_Snap on the real Known_Street_Set of Boston ED 15-1029", () => {
  it("snaps Blue Quill Ave to Blue Hill Ave", async () => {
    const known = await realLoader("boston", "15-1029");
    expect(known).not.toBeNull();
    expect(snapStreet("Blue Quill Ave", known, "boston", EMPTY_ALIASES)).toBe("Blue Hill Ave");
    expect(snapStreetNaive("Blue Quill Ave", known, "boston", EMPTY_ALIASES)).toBe("Blue Hill Ave");
  });
  it("never corrects a Blue Quill Ave written for Hiawatha Rd to Hiawatha Rd (key line 29)", async () => {
    const known = await realLoader("boston", "15-1029");
    expect(snapStreet("Blue Quill Ave", known, "boston", EMPTY_ALIASES)).not.toBe("Hiawatha Rd");
  });
  it("Hiawatha Rd, Blue Hill Ave and Mattapan St are members and never snap", async () => {
    const known = await realLoader("boston", "15-1029");
    for (const s of ["Hiawatha Rd", "Blue Hill Ave", "blue hill avenue", "Mattapan St"]) {
      expect(snapStreet(s, known, "boston", EMPTY_ALIASES)).toBe("");
    }
  });
  it("holds the sides of the ED and the city's list, de-duplicated and sorted by text", async () => {
    const known = (await realLoader("boston", "15-1029")) as KnownStreetSet;
    const texts = known.streets.map((s) => s.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect([...texts].sort()).toEqual(texts);
    expect(texts).toContain("hiawatha rd");
    expect(texts).toContain("walk hill"); // a side that is not a plain list name
    expect(known.streets.length).toBeGreaterThan(4000);
  });
  it("keeps the 1950-only flag of the list and lets a 1950-only street be a member that never snaps", async () => {
    const known = (await realLoader("boston", "15-1029")) as KnownStreetSet;
    expect(known.streets.find((s) => s.name === "Colon St")?.in1950Only).toBe(true);
    expect(known.streets.find((s) => s.name === "Blue Hill Ave")?.in1950Only).toBe(false);
    expect(snapStreet("Colon St", known, "boston", EMPTY_ALIASES)).toBe("");
  });
  it("gives no snap with a set of the other city or with no set", async () => {
    const known = await realLoader("boston", "15-1029");
    expect(snapStreet("Blue Quill Ave", known, "manhattan", EMPTY_ALIASES)).toBe("");
    expect(snapStreet("Blue Quill Ave", null, "boston", EMPTY_ALIASES)).toBe("");
  });
});

describe("Street_Snap on the real Known_Street_Set of Manhattan ED 31-533", () => {
  it("East 7 Street is a member (E 7th St) and never snaps", async () => {
    const known = (await realLoader("manhattan", "31-533")) as KnownStreetSet;
    expect(known.streets.map((s) => s.text)).toContain("e 7 st");
    expect(snapStreet("East 7 Street", known, "manhattan", EMPTY_ALIASES)).toBe("");
    expect(snapStreet("E. 7th", known, "manhattan", EMPTY_ALIASES)).toBe("");
  });
  it("never snaps a numbered street", async () => {
    const known = await realLoader("manhattan", "31-533");
    for (const s of ["East 1111 Street", "East 77 Street", "West 6 Street", "East 71 Street"]) {
      expect(snapStreet(s, known, "manhattan", EMPTY_ALIASES)).toBe("");
    }
  });
  it("returns null for an ED that is not in the outline", async () => {
    expect(await realLoader("manhattan", "99-9999")).toBeNull();
  });
});

describe("Street_Snap rules on small sets", () => {
  it("never snaps a numbered street, even at a high similarity", () => {
    expect(snapStreet("East 1000 Street", set(["E 1006 St", "W 64 St"], "manhattan"), "manhattan")).toBe("");
    expect(snapStreet("Amsterdan Ave", set(["Amsterdam Ave", "Columbus Ave"], "manhattan"), "manhattan")).toBe("Amsterdam Ave");
  });
  it("a tie between two different streets never snaps", () => {
    expect(snapStreet("Commonwealth Ave", set(["Commonwealth Avx", "Commonwealth Avy", "Tremont St"]), "boston")).toBe("");
    expect(snapStreet("Commonwealth Avs", set(["Commonwealth Ave", "Tremont St"]), "boston")).toBe("Commonwealth Ave");
  });
  it("a tie between Alias_Table relatives snaps to the one with the smallest text", () => {
    const known = set(["Blue Hilt Ave", "Blue Hill Ave", "Tremont St"]);
    const aliases = buildAliasIndex({ cities: { boston: [{ old: "Blue Hill Ave", new: "Blue Hilt Ave" }] } });
    expect(snapStreet("Blue Hilm Ave", known, "boston", EMPTY_ALIASES)).toBe("");
    expect(snapStreet("Blue Hilm Ave", known, "boston", aliases)).toBe("Blue Hill Ave");
  });
  it("an unrelated street too close to the best prevents the snap", () => {
    const eff = "Wollastonbeachparkwayextensiox";
    expect(snapStreet(eff, set(["Wollastonbeachparkwayextension", "Wollastonbeachparkwaxextension"]), "boston")).toBe("");
    expect(snapStreet(eff, set(["Wollastonbeachparkwayextension", "Tremont St"]), "boston")).toBe("Wollastonbeachparkwayextension");
    // the margin is 0.05 or more: a clear winner snaps
    expect(snapStreet("Blue Hilt Ave", set(["Blue Hill Ave", "Blue Hall Ave", "Tremont St"]), "boston")).toBe("Blue Hill Ave");
  });
  it("differing first letters, differing directions and a similarity below 0.88 give no snap", () => {
    expect(snapStreet("Bamsterdam Ave", set(["Amsterdam Ave"]), "boston")).toBe("");
    expect(snapStreet("N Washington St", set(["S Washington St", "Tremont St"]), "boston")).toBe("");
    expect(snapStreet("Blue Quill Dr", set(["Blue Hill Ave", "Tremont St"]), "boston")).toBe("");
  });
  it("empty, blank and invalid streets give no snap", () => {
    const known = set(["Blue Hill Ave"]);
    for (const s of ["", "   ", "!!!"]) expect(snapStreet(s, known, "boston")).toBe("");
  });
  it("is idempotent on its own output and does not depend on the order of the set", () => {
    const known = set(["Tremont St", "Hiawatha Rd", "Blue Hill Ave", "Warren St"]);
    const snapped = snapStreet("Blue Quill Ave", known, "boston");
    expect(snapped).toBe("Blue Hill Ave");
    expect(snapStreet(snapped, known, "boston")).toBe("");
    const reversed: KnownStreetSet = { ...known, streets: [...known.streets].reverse() };
    expect(snapStreet("Blue Quill Ave", reversed, "boston")).toBe(snapped);
  });
  it("de-duplicates by text: the list spelling beats a side, and the smaller name wins between two list names", () => {
    const merged = buildKnownStreetSet(
      "boston",
      ["Blue Hill Avenue", "Hiawatha Road"],
      [
        { name: "Blue Hill Ave", in1950Only: false },
        { name: "Blue Hill Av", in1950Only: false },
      ],
    );
    expect(merged.streets.map((s) => [s.text, s.name])).toEqual([
      ["blue hill ave", "Blue Hill Av"],
      ["hiawatha rd", "Hiawatha Road"],
    ]);
  });
  it("the pruned search equals the naive one on generated sets (Property 60)", () => {
    const word = fc.constantFrom("blue", "hill", "hilt", "quill", "bluc", "a", "ab", "e", "w", "7", "71", "st", "ave", "rd", "wash");
    const name = fc.array(word, { minLength: 1, maxLength: 3 }).map((w) => w.join(" "));
    fc.assert(
      fc.property(name, fc.array(name, { maxLength: 12 }), (effective, names) => {
        const known = set(names);
        const reversed: KnownStreetSet = { ...known, streets: [...known.streets].reverse() };
        const pruned = snapStreet(effective, known, "boston");
        expect(snapStreetNaive(effective, known, "boston")).toBe(pruned);
        expect(snapStreet(effective, reversed, "boston")).toBe(pruned);
        if (pruned !== "") {
          expect(known.streets.map((s) => s.name)).toContain(pruned);
          expect(snapStreet(pruned, known, "boston")).toBe("");
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("the Known_Street_Set loader and the street_names_unavailable log (requirement 22.10)", () => {
  const dataset = createDatasetLoader({ dataRoot: path.join(REPO, "data/outlines") });
  const goodList = JSON.stringify({
    schema_version: 1,
    cities: { boston: ["Blue Hill Ave"], manhattan: ["E 7th St"] },
    in_1950_only: { boston: [], manhattan: [] },
  });

  it("gives null when the list cannot be read, parsed or validated, or the dataset cannot be loaded", async () => {
    const bad = (read: () => Promise<string>, ds = dataset) =>
      createKnownStreetsLoader({ readFile: read, dataset: ds })("boston", "15-1029");
    expect(await bad(() => Promise.reject(new Error("ENOENT")))).toBeNull();
    expect(await bad(() => Promise.resolve("{not json"))).toBeNull();
    expect(await bad(() => Promise.resolve(JSON.stringify({ schema_version: 1, cities: { boston: ["A St"] } })))).toBeNull();
    expect(await bad(() => Promise.resolve(goodList), () => Promise.reject(new Error("down")))).toBeNull();
    expect(await bad(() => Promise.resolve(goodList))).not.toBeNull();
  });

  it("retries after a failure and reads each source once after a success", async () => {
    let reads = 0;
    let fail = true;
    const load = createKnownStreetsLoader({
      readFile: () => {
        reads++;
        return fail ? Promise.reject(new Error("x")) : Promise.resolve(goodList);
      },
      dataset,
    });
    expect(await load("boston", "15-1029")).toBeNull();
    fail = false;
    const first = await load("boston", "15-1029");
    expect(first).not.toBeNull();
    await load("boston", "15-1029");
    await load("manhattan", "31-533");
    expect(reads).toBe(2);
  });

  it("parseStreetNames rejects a wrong schema version and an empty city", () => {
    expect(() => parseStreetNames({ schema_version: 2, cities: {} })).toThrow();
    expect(() => parseStreetNames({ schema_version: 1, cities: { boston: [], manhattan: ["A"] } })).toThrow();
  });

  it("logs once per ED per Lookup, with the ED only, and never throws", async () => {
    const events: LogEvent[] = [];
    const deps = { knownStreets: () => Promise.resolve(null), store: new MemoryKv(), log: { event: (e: LogEvent) => void events.push(e) } };
    const idA = "A".repeat(22);
    const idB = "B".repeat(22);
    expect(await knownStreetsFor(deps, idA, "boston", "15-1029")).toBeNull();
    expect(await knownStreetsFor(deps, idA, "boston", "15-1029")).toBeNull();
    expect(await knownStreetsFor(deps, idA, "boston", "15-1030")).toBeNull();
    expect(await knownStreetsFor(deps, idB, "boston", "15-1029")).toBeNull();
    expect(events).toEqual([
      { code: "street_names_unavailable", ed: "15-1029" },
      { code: "street_names_unavailable", ed: "15-1030" },
      { code: "street_names_unavailable", ed: "15-1029" },
    ]);
  });

  it("logs nothing and returns the set when it loads, and stays quiet without a loader", async () => {
    const events: LogEvent[] = [];
    const log = { event: (e: LogEvent) => void events.push(e) };
    const store = new MemoryKv();
    expect(await knownStreetsFor({ knownStreets: realLoader, store, log }, "A".repeat(22), "boston", "15-1029")).not.toBeNull();
    expect(await knownStreetsFor({ store, log }, "A".repeat(22), "boston", "15-1029")).toBeNull();
    expect(events).toEqual([]);
  });

  it("a loader that rejects counts as unavailable, and a store that fails still logs", async () => {
    const events: LogEvent[] = [];
    const store = new MemoryKv();
    store.hincrBy = () => Promise.reject(new Error("store down"));
    const deps = { knownStreets: () => Promise.reject(new Error("boom")), store, log: { event: (e: LogEvent) => void events.push(e) } };
    expect(await knownStreetsFor(deps, "A".repeat(22), "manhattan", "31-533")).toBeNull();
    expect(events).toEqual([{ code: "street_names_unavailable", ed: "31-533" }]);
  });
});
