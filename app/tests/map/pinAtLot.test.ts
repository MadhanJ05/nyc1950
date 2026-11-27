// The Pin at the Lot_Match centroid (nyc-map task 12.2; Requirement 20.8): only for a building of 1 to 1950 whose
// centroid is within 150 m of the resolver's point; an estimated Pin, a later building or a far lot leave it alone.
import { describe, expect, it } from "vitest";
import type { SearchOverlay } from "@/lib/map/controller";
import { pinAtLotCentroid } from "@/lib/map/searchOnMap";

const at = { lon: -73.98664, lat: 40.72728 };
const overlay = (estimated = false): SearchOverlay => ({ districts: [], pin: { ...at, estimated, tag: "74 E 7TH ST" }, vanished: null });
const centroid = { lon: -73.98672, lat: 40.72716 }; // 74 E 7th St, about 15 m away

describe("pinAtLotCentroid", () => {
  it("moves the Pin to the centroid of a lot built from 1 to 1950 within 150 m", () => {
    expect(pinAtLotCentroid(overlay(), { year: 1897, ...centroid }).pin).toMatchObject(centroid);
    expect(pinAtLotCentroid(overlay(), { year: 1950, ...centroid }).pin).toMatchObject(centroid);
  });

  it("keeps the resolver's Pin for a later building, a year 0, a lot over 150 m away, an estimated Pin or no lot", () => {
    for (const lot of [{ year: 2012, ...centroid }, { year: 0, ...centroid }, { year: 1897, lon: -73.9840, lat: 40.7290 }, null, undefined]) {
      expect(pinAtLotCentroid(overlay(), lot).pin).toMatchObject(at);
    }
    expect(pinAtLotCentroid(overlay(true), { year: 1897, ...centroid }).pin).toMatchObject(at);
    const none = { ...overlay(), pin: null };
    expect(pinAtLotCentroid(none, { year: 1897, ...centroid })).toBe(none);
  });
});
