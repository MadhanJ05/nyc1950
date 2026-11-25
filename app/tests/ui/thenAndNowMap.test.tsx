// @vitest-environment jsdom
// Then_And_Now_Map smoke tests (experience task 6.4): the tile decoding and projection, and the drawn states of the
// map over the committed tile of ED 31-533. Hand-made districts and positions: no network, no model call.
//
// Validates: Requirements 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RecordView } from "../../src/components/RecordView/RecordView";
import type { ResolveResponse } from "../../src/lib/resolver/types";
import { foundResult, VERSIONS } from "./recordFixture";
import { ThenAndNowMap, collisions, type MapDistrict } from "../../src/components/ThenAndNowMap/ThenAndNowMap";
import { decodeLine, framePoints, makeFrame, parseTile, positionPoints, type MapTile } from "../../src/lib/ui/mapGeometry";
import { MAP_TEXT, VANISHED_ADDRESS_LABEL } from "../../src/lib/ui/messages";
import type { MapPosition } from "../../src/lib/resolver/types";

const MAP_DIR = join(__dirname, "..", "..", "public", "map");
const manifest = JSON.parse(readFileSync(join(MAP_DIR, "manifest.json"), "utf8")) as Record<string, string>;
const tile = parseTile(JSON.parse(readFileSync(join(MAP_DIR, manifest["31-533"]!), "utf8"))) as MapTile;

const [minLon, minLat, maxLon, maxLat] = tile.bbox;
const ring: [number, number][] = [
  [minLon + 0.001, minLat + 0.001],
  [maxLon - 0.001, minLat + 0.001],
  [maxLon - 0.001, maxLat - 0.001],
  [minLon + 0.001, maxLat - 0.001],
  [minLon + 0.001, minLat + 0.001],
];
const SIDES = ["E 7th St", "Avenue A", "E 4th St"];
const district = (over: Partial<MapDistrict> = {}): MapDistrict => ({
  ed: "31-533",
  sides: SIDES,
  geometry: { type: "Polygon", coordinates: [ring] },
  ...over,
});
const POINT: MapPosition = { kind: "point", lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2 };
// A segment is [lat, lon] at both ends.
const SEGMENT: MapPosition = {
  kind: "segment",
  a: [minLat + 0.002, minLon + 0.002],
  b: [minLat + 0.002, minLon + 0.004],
};

const ok = () => Promise.resolve(tile);
const fails = () => Promise.reject(new Error("offline"));

function draw(props: Partial<Parameters<typeof ThenAndNowMap>[0]> = {}) {
  return render(
    <ThenAndNowMap
      districts={[district()]}
      address="74 E 7th St"
      mapPosition={POINT}
      addressExistsToday
      fetchTile={ok}
      {...props}
    />,
  );
}

afterEach(cleanup);

describe("tile decoding and projection", () => {
  it("decodes the first pair as absolute and the rest as deltas, y up", () => {
    const pts = decodeLine([0, 0, 2048, 4096], [10, 40, 11, 41], 4096);
    expect(pts[0]).toEqual([10, 40]);
    expect(pts[1]![0]).toBeCloseTo(10.5, 9);
    expect(pts[1]![1]).toBeCloseTo(41, 9);
  });

  it("scales longitude by cos(lat) and puts north at the top", () => {
    const f = makeFrame([[-74, 40], [-73.99, 40.01]])!;
    const [x0, y0] = f.project([-74, 40]);
    const [x1, y1] = f.project([-73.99, 40.01]);
    expect(y1).toBeLessThan(y0);
    expect((x1 - x0) / (y0 - y1)).toBeCloseTo(Math.cos((40.005 * Math.PI) / 180), 2);
    expect(f.w).toBe(1000);
  });

  it("frames the district in its neighbourhood: 500 m across at least, or 1.6 times its size", () => {
    const widthM = (pts: [number, number][]) => {
      const f = makeFrame(pts)!;
      const lat = pts[0]![1];
      const d = 0.001;
      const [x0] = f.project([-74, lat]);
      const [x1] = f.project([-74 + d, lat]);
      return f.w * ((d * Math.cos((lat * Math.PI) / 180) * 111000) / (x1 - x0));
    };
    expect(widthM([[-74, 40.72], [-74.0005, 40.7204]])).toBeCloseTo(500, 0); // a 40 m district
    const big = 0.04; // degrees of longitude, about 3.4 km
    expect(widthM([[-74, 40.72], [-74 + big, 40.74]])).toBeCloseTo(1.6 * big * Math.cos((40.73 * Math.PI) / 180) * 111000, -1);
  });

  it("frames 31-533 on the box its committed tile was clipped to (Req 13.13)", () => {
    const hood = JSON.parse(readFileSync(join(__dirname, "..", "..", "data", "manhattan.geojson"), "utf8")) as {
      features: { properties: { ed: string }; geometry: MapDistrict["geometry"] }[];
    };
    const g = hood.features.find((f) => f.properties.ed === "31-533")!.geometry;
    const f = makeFrame(framePoints([g], null))!;
    const [x0, y0] = f.project([tile.bbox[0], tile.bbox[3]]);
    const [x1, y1] = f.project([tile.bbox[2], tile.bbox[1]]);
    for (const [got, want] of [[x0, 0], [y0, 0], [x1, f.w], [y1, f.h]] as const) expect(Math.abs(got - want)).toBeLessThan(2);
    expect(tile.bbox[2] - tile.bbox[0]).toBeGreaterThan(500 / 111000 / Math.cos((40.72 * Math.PI) / 180) - 1e-4);
  });

  it("rejects a tile that is not a tile", () => {
    expect(parseTile({ v: 2 })).toBeNull();
    expect(parseTile({ ...tile, bbox: [1, 1, 0, 0] })).toBeNull();
  });
});

describe("ThenAndNowMap", () => {
  it("draws the streets by class, the outline with its under-stroke, and the address with its label", async () => {
    const { container } = draw();
    await waitFor(() => expect(container.querySelector('[data-loaded="true"]')).not.toBeNull());
    expect(container.querySelectorAll("[data-class]").length).toBeGreaterThan(1);
    expect(container.querySelectorAll('[data-ed="31-533"] path')).toHaveLength(3);
    expect(screen.getByText("74 E 7th St")).toBeTruthy();
    expect(screen.queryByText(VANISHED_ADDRESS_LABEL)).toBeNull();
    expect(container.querySelector("[data-vanished-segment]")).toBeNull();
  });

  it("is an img named with the ED and the Sides, and has a legend of outline and address", () => {
    const { container } = draw();
    const img = screen.getByRole("img");
    expect(img.getAttribute("aria-label")).toContain("31-533");
    for (const s of SIDES) expect(img.getAttribute("aria-label")).toContain(s);
    const items = [...container.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual(["1950 district outline", "Today's streets", "Address"]);
    expect(items).toEqual([MAP_TEXT.legendOutline, MAP_TEXT.legendStreets, MAP_TEXT.legendAddress]);
  });

  it("labels up to 10 streets of the tile with their TIGER names, the Sides first", async () => {
    const { container } = draw();
    await waitFor(() => expect(container.querySelector("[data-street-label]")).not.toBeNull());
    const labels = [...container.querySelectorAll("[data-street-label]")];
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length).toBeLessThanOrEqual(10);
    const names = new Set(tile.streets.map((s) => s.n));
    for (const l of labels) expect(names.has(l.textContent ?? "")).toBe(true);
    expect(container.querySelector("[data-street-labels]")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws a vanished segment dashed with the label and a legend item", () => {
    const { container } = draw({ mapPosition: SEGMENT, addressExistsToday: false });
    expect(container.querySelector("[data-vanished-segment]")).not.toBeNull();
    expect(screen.getByText(VANISHED_ADDRESS_LABEL)).toBeTruthy();
    expect([...container.querySelectorAll("li")].map((li) => li.textContent)).toContain(MAP_TEXT.legendVanished);
  });

  it("shows the label without a dashed line for a vanished address with no segment, and still draws the outline", () => {
    const { container } = draw({ mapPosition: null, addressExistsToday: false });
    expect(screen.getByText(VANISHED_ADDRESS_LABEL)).toBeTruthy();
    expect(container.querySelector("[data-vanished-segment]")).toBeNull();
    expect(container.querySelector('[data-ed="31-533"]')).not.toBeNull();
    expect([...container.querySelectorAll("li")].map((li) => li.textContent)).toEqual([MAP_TEXT.legendOutline, MAP_TEXT.legendStreets]);
  });

  it("replaces the SVG with the Sides and the fixed sentence for a null geometry", () => {
    const { container } = draw({ districts: [district({ geometry: null })], addressExistsToday: false });
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByText("This district's outline couldn't be rebuilt from its 1950 description")).toBeTruthy();
    expect(screen.getByText(/Bounded by E 7th St · Avenue A · E 4th St/)).toBeTruthy();
    expect(screen.getByText(VANISHED_ADDRESS_LABEL)).toBeTruthy();
  });

  it("says so when the tile cannot be loaded, and keeps the outline", async () => {
    const { container } = draw({ fetchTile: fails });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(MAP_TEXT.fetchFailure));
    expect(container.querySelector('[data-ed="31-533"]')).not.toBeNull();
    expect(container.querySelectorAll("[data-class]")).toHaveLength(0);
  });

  it("reads a segment as [lat, lon]", () => {
    expect(positionPoints(SEGMENT)[0]).toEqual([minLon + 0.002, minLat + 0.002]);
  });
});

describe("RecordView with the map", () => {
  it("shows the Sides as text beside the map, and the map as an img once its chunk has loaded", async () => {
    const d = district();
    const resolve = {
      status: "confident",
      city: "manhattan",
      candidates: [{ ed: d.ed, sides: d.sides, geometry: d.geometry }],
      address_exists_today: true,
      map_position: POINT,
      message: "",
    } as unknown as ResolveResponse;
    const { container } = render(
      <RecordView address="74 E 7th St" city="manhattan" result={foundResult()} resolve={resolve} notices={[]} service={null} versions={VERSIONS} />,
    );
    expect(container.querySelector("[data-sides]")?.textContent).toContain("E 7th St \u00b7 Avenue A \u00b7 E 4th St");
    expect(await screen.findByRole("img", { name: /31-533/ })).toBeTruthy();
  });

  it("shows the Sides once, inside the map block, for a district with no geometry", () => {
    const resolve = {
      status: "confident",
      city: "manhattan",
      candidates: [{ ed: "31-533", sides: SIDES, geometry: null }],
      address_exists_today: true,
      map_position: POINT,
      message: "",
    } as unknown as ResolveResponse;
    const { container } = render(
      <RecordView address="74 E 7th St" city="manhattan" result={foundResult()} resolve={resolve} notices={[]} service={null} versions={VERSIONS} />,
    );
    const all = container.querySelectorAll("[data-sides]");
    expect(all).toHaveLength(1);
    expect(all[0]!.closest("[data-map-null]")).not.toBeNull();
  });
});

describe("one collision list (district labels, address mark and callout)", () => {
  it("keeps a district label off the mark and its callout when the district centre is where the address is", () => {
    const d = district();
    const fr = makeFrame(framePoints([d.geometry], POINT))!;
    for (const w of [390, 720]) {
      const { obstacles, districtLabels } = collisions(fr, w, { point: POINT as Extract<MapPosition, { kind: "point" }>, segment: null, showLabels: true, drawn: [d] });
      const u = 1000 / w;
      const mark = obstacles[0]!;
      for (const l of districtLabels) {
        const box = { x: (l.xPct / 100) * fr.w - 36 * u, y: (l.yPct / 100) * fr.h - 12 * u, w: 72 * u, h: 24 * u };
        const hit = box.x < mark.x + mark.w && mark.x < box.x + box.w && box.y < mark.y + mark.h && mark.y < box.y + box.h;
        expect(hit, `plate ${w}px`).toBe(false);
      }
      // the mark box and every placed district label are in the list that the street labels avoid
      expect(obstacles).toHaveLength(1 + districtLabels.length);
    }
  });
});
