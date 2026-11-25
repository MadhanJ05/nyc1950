// Street labels of the Then_And_Now_Map: placement rules on hand-made tiles and on the committed tile of ED 31-533.
// Offline, free.
//
// Validates: Requirements 13.14.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { boxesOverlap, MAX_STREET_LABELS, placeLabels, sameStreet } from "../../src/lib/ui/mapLabels";
import { decodeLine, framePoints, makeFrame, parseTile, type MapTile } from "../../src/lib/ui/mapGeometry";
import { normalize } from "../../src/lib/resolver/streetKey";

const MAP_DIR = join(__dirname, "..", "..", "public", "map");
const manifest = JSON.parse(readFileSync(join(MAP_DIR, "manifest.json"), "utf8")) as Record<string, string>;
const real = parseTile(JSON.parse(readFileSync(join(MAP_DIR, manifest["31-533"]!), "utf8"))) as MapTile;

const BBOX: MapTile["bbox"] = [-74.0, 40.72, -73.99, 40.7295];
const Q = 4096;
/** A street along a row of the tile grid (x from `x0` to `x1`, at height `y`). */
const street = (n: string, c: 0 | 1 | 2 | 3 | 4, x0: number, x1: number, y: number): MapTile["streets"][number] => ({
  n,
  c,
  l: [[x0, y, x1 - x0, 0]],
});
const frame = makeFrame([[BBOX[0], BBOX[1]], [BBOX[2], BBOX[3]]])!;
const tileOf = (streets: MapTile["streets"]): MapTile => ({ v: 1, ed: "t", bbox: BBOX, q: Q, streets });
const PLATE = 720;

const boxOf = (l: { x: number; y: number; w: number; h: number; angle?: number }) => ({ x: l.x, y: l.y, w: l.w, h: l.h, angle: (l as { angle?: number }).angle ?? 0 });

describe("placeLabels", () => {
  it("labels the streets of the Sides first, even when a longer street exists", () => {
    const t = tileOf([
      street("Long Rd", 0, 100, 4000, 500),
      street("Avenue A", 1, 300, 3000, 1500),
      street("E 7th St", 1, 200, 2500, 2500),
    ]);
    const out = placeLabels([t], frame, { sides: ["E. 7th", "Avenue A"], plateWidthPx: PLATE });
    expect(out.map((l) => l.text).slice(0, 2)).toEqual(["E 7th St", "Avenue A"]);
    expect(out[0]!.bounding && out[1]!.bounding).toBe(true);
    expect(out.find((l) => l.text === "Long Rd")!.bounding).toBe(false);
  });

  it("places at most 10 labels, none of them overlapping, all inside the frame", () => {
    const streets = Array.from({ length: 30 }, (_, i) => street(`Street ${i}`, 1, 100, 3800, 100 + i * 130));
    const out = placeLabels([tileOf(streets)], frame, { sides: [], plateWidthPx: PLATE });
    expect(out.length).toBe(MAX_STREET_LABELS);
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) expect(boxesOverlap(boxOf(out[i]!), boxOf(out[j]!), 0)).toBe(false);
      expect(out[i]!.x - out[i]!.w / 2).toBeGreaterThanOrEqual(0);
      expect(out[i]!.x + out[i]!.w / 2).toBeLessThanOrEqual(frame.w);
    }
  });

  it("skips a street that has no room: crossing streets collide, rail and water are never labelled", () => {
    const t = tileOf([
      street("First St", 0, 100, 4000, 2000),
      street("Second St", 0, 1700, 2400, 2000), // only just long enough for its text, right where First St's label sits
      street("Rail Line", 3, 100, 4000, 800),
      street("Creek", 4, 100, 4000, 3000),
      street("", 1, 100, 4000, 3500),
    ]);
    const out = placeLabels([t], frame, { sides: [], plateWidthPx: PLATE });
    expect(out.map((l) => l.text)).toEqual(["First St"]);
  });

  it("keeps clear of an obstacle and sets a diagonal street along it, never upside down", () => {
    const diag: MapTile["streets"][number] = { n: "Diagonal Ave", c: 0, l: [[200, 200, 3400, 3400]] };
    const free = placeLabels([tileOf([diag])], frame, { sides: [], plateWidthPx: PLATE })[0]!;
    expect(free.angle).toBeGreaterThan(-90);
    expect(free.angle).toBeLessThanOrEqual(90);
    expect(Math.abs(free.angle)).toBeGreaterThan(5);
    const around = { x: free.x - free.w, y: free.y - free.w, w: free.w * 2, h: free.w * 2 };
    const moved = placeLabels([tileOf([diag])], frame, { sides: [], plateWidthPx: PLATE, obstacles: [around] });
    for (const l of moved) expect(boxesOverlap(boxOf(l), { ...around, x: around.x + around.w / 2, y: around.y + around.h / 2, angle: 0 }, 0)).toBe(false);
  });

  it("is deterministic and keeps the text size on screen when the plate is narrower", () => {
    const t = tileOf([street("Avenue A", 1, 300, 3000, 1500)]);
    const a = placeLabels([t], frame, { sides: [], plateWidthPx: PLATE });
    expect(placeLabels([t], frame, { sides: [], plateWidthPx: PLATE })).toEqual(a);
    const narrow = placeLabels([t], frame, { sides: [], plateWidthPx: 360 });
    expect(narrow[0]!.fontSize).toBeCloseTo(a[0]!.fontSize * 2, 5);
  });

  it("matches a Side written without a street type to its TIGER name", () => {
    expect(sameStreet(normalize("E. 54th"), normalize("E 54th St"))).toBe(true);
    expect(sameStreet(normalize("Lexington Ave"), normalize("Lexington Ave"))).toBe(true);
    expect(sameStreet(normalize("E. 54th"), normalize("E 53rd St"))).toBe(false);
    expect(sameStreet(null, normalize("E 54th St"))).toBe(false);
  });
});

describe("labels on the committed tile of ED 31-533", () => {
  it("names the streets of the district's Sides first, as TIGER spells them", () => {
    const hood = JSON.parse(readFileSync(join(__dirname, "..", "..", "data", "manhattan.geojson"), "utf8")) as {
      features: { properties: { ed: string; sides: string[] }; geometry: Parameters<typeof framePoints>[0][number] }[];
    };
    const f = hood.features.find((x) => x.properties.ed === "31-533")!;
    const fr = makeFrame(framePoints([f.geometry], null))!;
    const out = placeLabels([real], fr, { sides: f.properties.sides, plateWidthPx: PLATE });
    const names = new Set(real.streets.map((s) => s.n));
    expect(out.length).toBeGreaterThan(3);
    expect(out.length).toBeLessThanOrEqual(10);
    for (const l of out) expect(names.has(l.text)).toBe(true);
    const firstOthers = out.findIndex((l) => !l.bounding);
    expect(out.slice(0, firstOthers < 0 ? out.length : firstOthers).every((l) => l.bounding)).toBe(true);
    expect(out.slice(firstOthers < 0 ? out.length : firstOthers).every((l) => !l.bounding)).toBe(true);
    // The tile has lines in the view: decodeLine is what the labels were set along.
    expect(decodeLine(real.streets[0]!.l[0]!, real.bbox, real.q).length).toBeGreaterThan(1);
  });
});
