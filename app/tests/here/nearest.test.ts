// The Here_Route's Neighbourhood_1950 and Nearest_Landmark over the committed Landmark_Set (nyc-map Req 44.1).
import { describe, expect, it } from "vitest";

describe("Neighbourhood_1950 and Nearest_Landmark (Req 44.1; glossary)", () => {
  it("names the nearest Neighbourhood point within 1,500 m and the nearest Point landmark within 300 m, rounded to 10 m", async () => {
    const { landmarkNear, neighbourhoodAt } = await import("@/lib/here/here");
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const set = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "data", "ref", "landmarks.json"), "utf8"));
    const extras = { vanished: [], renames: [], landmarks: set.landmarks, neighbourhoods: set.neighbourhoods };
    // 74 E 7th St lies in the Lower East Side of 1950 (its committed point), today's East Village.
    const nb = neighbourhoodAt(extras, 40.72716, -73.98672);
    expect(nb).not.toBeNull();
    expect(typeof nb!.name).toBe("string");
    // Out in the harbour nothing is within 1,500 m.
    expect(neighbourhoodAt(extras, 40.66, -74.06)).toBeNull();
    // On a landmark's own point: that landmark, at 0 m.
    const first = set.landmarks.find((l: { geometry: { type: string } }) => l.geometry.type === "Point");
    const [lon, lat] = first.geometry.coordinates;
    expect(landmarkNear(extras, lat, lon)).toEqual({ id: first.id, name: first.name, distance_m: 0 });
    // 290 m due north: still that one (or a nearer one), and the distance is a multiple of 10.
    const near = landmarkNear(extras, lat + 290 / 110540, lon);
    expect(near).not.toBeNull();
    expect(near!.distance_m % 10).toBe(0);
    expect(near!.distance_m).toBeLessThanOrEqual(300);
    expect(landmarkNear(extras, 40.66, -74.06)).toBeNull();
  });
});
