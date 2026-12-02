// The borough of a tap outside Manhattan (nyc-map task 25, Req 63.6): the whole city is on the map, the 1950 census on
// it is Manhattan's. Reads the committed data/ref/nyc_boroughs.json (pipeline/build_city_coverage.py).
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { answerHere, boroughAt, NO_EXTRAS, parseHereQuery, type Borough, type HereData, type HereResponse } from "@/lib/here/here";
import { createHereDataLoader, handleHereRequest, HERE_CACHE_HEADERS, HERE_SHORT_CACHE_HEADERS } from "@/lib/here/hereRoute";
import { photoToken } from "@/lib/photos/token";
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

// nyc-map task 27: a tap in another borough asks GeoSearch for its tax lot and the answer carries the lot with its
// Photo_Token; a failed lookup is cached 5 minutes; no key, no lookup.
describe("the Here_Route's Borough_Lot", () => {
  let data: HereData;
  beforeAll(async () => {
    const lotIndex = createLotIndexLoader({ path: path.join(REPO, "data", "ref", "lot_index.json") });
    const dataset = createDatasetLoader({ dataRoot: path.join(REPO, "data") });
    data = await createHereDataLoader(lotIndex, dataset, async () => ({ ...NO_EXTRAS, boroughs }))();
  });
  const tap = (lat: number, lon: number) => new Request(`http://localhost/api/here?lat=${lat}&lon=${lon}`);
  const geo = (bbl: string | null, status = 200) =>
    vi.fn(async (_u: string) =>
      status !== 200
        ? new Response("err", { status })
        : new Response(JSON.stringify({ features: bbl ? [{ properties: { distance: 0.02, addendum: { pad: { bbl } } } }] : [] }), { status: 200 }),
    );

  it("signs the lot GeoSearch finds in Brooklyn", async () => {
    const f = geo("3010530001");
    const res = await handleHereRequest(tap(40.672, -73.98), { data: async () => data, env: { PHOTO_TOKEN_SECRET: "k" }, fetch: f as unknown as typeof fetch, log: () => {} });
    const body = (await res.json()) as HereResponse;
    expect(body.borough).toBe("Brooklyn");
    expect(body.photo_lot).toEqual({ bbl: "3010530001", t: photoToken("3010530001", "k") });
    expect(String(f.mock.calls[0][0])).toBe("https://geosearch.planninglabs.nyc/v2/reverse?point.lat=40.672&point.lon=-73.98&size=1");
    expect(res.headers.get("cache-control")).toBe(HERE_CACHE_HEADERS["Cache-Control"]);
  });

  it("caches a failed lookup 5 minutes, and makes none with no key, in Manhattan or outside the city", async () => {
    const down = geo(null, 503);
    const failed = await handleHereRequest(tap(40.672, -73.98), { data: async () => data, env: { PHOTO_TOKEN_SECRET: "k" }, fetch: down as unknown as typeof fetch, log: () => {} });
    expect(((await failed.json()) as HereResponse).photo_lot).toBeUndefined();
    expect(failed.headers.get("cache-control")).toBe(HERE_SHORT_CACHE_HEADERS["Cache-Control"]);
    const never = geo("3010530001");
    for (const [lat, lon, env] of [[40.672, -73.98, {}], [40.7272, -73.9874, { PHOTO_TOKEN_SECRET: "k" }], [40.745, -74.03, { PHOTO_TOKEN_SECRET: "k" }]] as const) {
      const body = (await (await handleHereRequest(tap(lat, lon), { data: async () => data, env, fetch: never as unknown as typeof fetch, log: () => {} })).json()) as HereResponse;
      expect(body.photo_lot).toBeUndefined();
    }
    expect(never).not.toHaveBeenCalled();
  });
});
