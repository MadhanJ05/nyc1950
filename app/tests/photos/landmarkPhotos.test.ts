// The Landmark_Photo lots (nyc-map task 28): the `photo` BBLs of the Landmark_Set server copy, which the Photo_Route
// may look up besides the Lot_Index; and the committed server copy carries every Landmark_Photo_Table entry.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { landmarkPhotoBbls } from "@/lib/photos/landmarkPhotos";

const REPO = path.join(__dirname, "..", "..", "..");

describe("landmarkPhotoBbls", () => {
  it("keeps each Manhattan BBL a Landmark carries as `photo` and skips everything else", () => {
    const server = {
      landmarks: [
        { id: "a", photo: "1010160036" },
        { id: "b", photo: null },
        { id: "c" },
        { id: "d", photo: "3018200009" },
        { id: "e", photo: "101016003" },
        { id: "f", photo: 1010160036 },
        null,
        { id: "g", photo: "1008350041" },
      ],
    };
    expect([...landmarkPhotoBbls(server)].sort()).toEqual(["1008350041", "1010160036"]);
  });

  it("is empty for anything that is not a server copy", () => {
    for (const v of [null, undefined, 1, "x", [], {}, { landmarks: {} }]) expect(landmarkPhotoBbls(v).size).toBe(0);
  });

  it("finds every Landmark_Photo_Table entry in the committed server copy", () => {
    const table = JSON.parse(readFileSync(path.join(REPO, "data", "ref", "landmark_photos.json"), "utf8")) as { photos: { id: string; bbl: string }[] };
    const server = JSON.parse(readFileSync(path.join(REPO, "data", "ref", "landmarks.json"), "utf8")) as { landmarks: { id: string; photo: string | null }[] };
    expect(table.photos.length).toBeGreaterThan(0);
    const byId = new Map(server.landmarks.map((l) => [l.id, l.photo]));
    for (const p of table.photos) expect(byId.get(p.id), p.id).toBe(p.bbl);
    expect(landmarkPhotoBbls(server)).toEqual(new Set(table.photos.map((p) => p.bbl)));
  });
});
