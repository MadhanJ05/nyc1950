// The Landing_Camera of several districts (nyc-map tasks 8.6, 8.7; design section 5.1; Req 13.16, 55.3): zoom 14 to 16,
// the largest at which the District_Labels fit inside the visible area with no two overlapping, for the four erased_w63
// outlines with a geometry (three of its four candidates) at both Viewports. At 390 px no zoom from 16 to 14 holds
// the three 22-character labels apart, so the camera keeps the outline fit (a known limit, reported in tasks.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DISTRICT_LABEL_BOX, districtLabelWidth, labelFitZoom, labelPoint, landingCamera, mapPadding, project, VIEWPORTS, type LonLat } from "@/lib/map/camera";
import { searchDistrictLabel } from "@/lib/map/overlay";
import { searchCamera } from "@/lib/map/searchOnMap";

const scenarios = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "ui", "scenarios.json"), "utf8"));
const w63 = scenarios.scenarios.find((s: { id: string }) => s.id === "erased_w63").resolve;
const rings: { ed: string; ring: LonLat[] }[] = w63.candidates.filter((c: { geometry: unknown }) => c.geometry).map((c: { ed: string; geometry: { coordinates: LonLat[][] } }) => ({ ed: c.ed, ring: c.geometry.coordinates[0] }));

function boxesAt(camera: { lon: number; lat: number; zoom: number }, v: { width: number; height: number }) {
  const p = mapPadding(v, "half");
  const h = DISTRICT_LABEL_BOX.size * DISTRICT_LABEL_BOX.lineHeight;
  return rings.map(({ ed, ring }) => {
    const [x, y] = project(camera, v, p, labelPoint(ring));
    const w = districtLabelWidth(searchDistrictLabel(ed));
    const top = y + DISTRICT_LABEL_BOX.offsetEm * DISTRICT_LABEL_BOX.size;
    return { x0: x - w / 2, y0: top, x1: x + w / 2, y1: top + h, p };
  });
}

describe("several districts: the District_Label fit", () => {
  it("measures a label by the monospaced advance: 22 characters of 11 px Plex Mono with 0.12 em tracking", () => {
    expect(searchDistrictLabel("31-337")).toBe("DISTRICT 31-337 · 1950");
    expect(districtLabelWidth("DISTRICT 31-337 · 1950")).toBeCloseTo(22 * 11 * 0.72, 6);
  });

  it("draws every erased_w63 candidate that has a geometry: three of its four", () => {
    expect(w63.candidates).toHaveLength(4);
    expect(rings).toHaveLength(3);
  });

  it("at 1440 px lands at zoom 16 at most, with every label inside the visible area and no two overlapping", () => {
    const v = VIEWPORTS.desktop;
    const cam = searchCamera(w63, v)!;
    expect(cam.zoom).toBeLessThanOrEqual(16);
    expect(cam.zoom).toBeGreaterThanOrEqual(14);
    const boxes = boxesAt(cam, v);
    for (const b of boxes) {
      expect(b.x0).toBeGreaterThanOrEqual(b.p.left);
      expect(b.x1).toBeLessThanOrEqual(v.width - b.p.right);
      expect(b.y0).toBeGreaterThanOrEqual(b.p.top);
      expect(b.y1).toBeLessThanOrEqual(v.height - b.p.bottom);
    }
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]];
        expect(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, `${rings[i].ed} and ${rings[j].ed}`).toBe(true);
      }
  });

  it("at 390 px finds no zoom from 16 to 14 that holds the three labels apart, and keeps the outline fit", () => {
    const v = VIEWPORTS.mobile;
    const p = mapPadding(v, "half");
    const fit = landingCamera(rings.map(({ ring }) => [Math.min(...ring.map((q) => q[0])), Math.min(...ring.map((q) => q[1])), Math.max(...ring.map((q) => q[0])), Math.max(...ring.map((q) => q[1]))] as const), null, v, p, { minZoom: 14 });
    const labels = rings.map(({ ed, ring }) => ({ at: labelPoint(ring), width: districtLabelWidth(searchDistrictLabel(ed)) }));
    expect(labelFitZoom(fit, labels, v, p, 16)).toBeNull();
    expect(searchCamera(w63, v)).toEqual(fit);
  });

  it("a single district keeps the 16 to 17 Landing_Camera", () => {
    const one = { ...w63, candidates: w63.candidates.slice(0, 1) };
    const cam = searchCamera(one, VIEWPORTS.desktop)!;
    expect(cam.zoom).toBeGreaterThanOrEqual(16);
  });
});
