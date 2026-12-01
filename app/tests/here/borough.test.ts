// The borough of a tap outside Manhattan (nyc-map task 25, Req 63.6): the whole city is on the map, the 1950 census on
// it is Manhattan's. Reads the committed data/ref/nyc_boroughs.json (pipeline/build_city_coverage.py).
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { answerHere, boroughAt, NO_EXTRAS, parseHereQuery, type Borough, type HereData } from "@/lib/here/here";
import { createHereDataLoader } from "@/lib/here/hereRoute";
import { createLotIndexLoader } from "@/lib/lot/loadLotIndex";
import { createDatasetLoader } from "@/lib/resolver/dataset";

const REPO = path.join(__dirname, "..", "..", "..");
const boroughs = (JSON.parse(readFileSync(path.join(REPO, "data", "ref", "nyc_boroughs.json"), "utf8")) as { boroughs: Borough[] }).boroughs;

describe("boroughAt", () => {
  it.each([
    ["Manhattan", 40.7272, -73.9874], // 74 E 7th St
    ["Brooklyn", 40.672, -73.98], // Park Slope
    ["Queens", 40.752, -73.883], // Jackson Heights
    ["Bronx", 40.835, -73.917], // the Grand Concourse
    ["Staten Island", 40.643, -74.077], // St. George
  ])("names %s", (name, lat, lon) => {
    expect(boroughAt(boroughs, lat, lon)).toBe(name);
  });

  it("is null outside the city (Hoboken, Yonkers, Elmont)", () => {
    for (const [lat, lon] of [[40.745, -74.03], [40.935, -73.89], [40.7, -73.7]]) expect(boroughAt(boroughs, lat, lon)).toBeNull();
  });
});

describe("answerHere with the boroughs", () => {
  let data: HereData;
  beforeAll(async () => {
    const lotIndex = createLotIndexLoader({ path: path.join(REPO, "data", "ref", "lot_index.json") });
    const dataset = createDatasetLoader({ dataRoot: path.join(REPO, "data") });
    data = await createHereDataLoader(lotIndex, dataset, async () => ({ ...NO_EXTRAS, boroughs }))();
  });

  const at = (lat: number, lon: number) => {
    const q = parseHereQuery(new URLSearchParams({ lat: String(lat), lon: String(lon) }));
    if (!("kind" in q)) throw new Error("bad query");
    return answerHere(data, q);
  };

  it("answers a Brooklyn spot with its borough and nothing of Manhattan's", () => {
    expect(at(40.672, -73.98)).toEqual({ borough: "Brooklyn", lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null });
  });

  it("answers a spot outside the city with a null borough", () => {
    expect(at(40.745, -74.03)).toMatchObject({ borough: null, lot: null, districts: [] });
  });

  it("keeps a Manhattan lot as before, with its borough", () => {
    const a = at(40.72716, -73.98672);
    expect(a?.borough).toBe("Manhattan");
    expect(a?.lot?.bbl).toBe("1004480021");
  });
});
