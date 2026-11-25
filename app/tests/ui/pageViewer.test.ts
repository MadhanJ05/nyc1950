// @vitest-environment jsdom
// Page_Viewer maths (experience Req 11.1 to 11.5): zoom clamp 1 to 6, the page always covers the stage, `0` resets,
// a `detected` line opens centred on its outline and a `calibrated` page on the whole page, `full` wanted above the
// preview's resolution. Pure functions: no DOM, no network.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampView,
  fitPage,
  initialView,
  keyAction,
  openRequest,
  pageImageSrc,
  panBy,
  resetView,
  viewTransform,
  viewerTitle,
  wantsFull,
  zoomTo,
} from "../../src/lib/ui/pageViewer";
import { evidence } from "./recordHelpers";

const fit = fitPage(1000, 800, 0.75); // a 600 x 800 page in a 1000 x 800 stage

const viewArb = fc.record({
  z: fc.double({ min: -2, max: 20, noNaN: true }),
  cx: fc.double({ min: -1, max: 2, noNaN: true }),
  cy: fc.double({ min: -1, max: 2, noNaN: true }),
});
const focusArb = fc.record({ x: fc.double({ min: -500, max: 500, noNaN: true }), y: fc.double({ min: -400, max: 400, noNaN: true }) });

/** The page's rectangle in stage px for a view. */
function pageRect(v: { z: number; cx: number; cy: number }) {
  const w = fit.fw * v.z;
  const h = fit.fh * v.z;
  return { left: fit.W / 2 - v.cx * w, top: fit.H / 2 - v.cy * h, w, h };
}

describe("fitPage and clampView", () => {
  it("contains the page: height-limited in a wide stage, width-limited in a narrow one", () => {
    expect(fit).toEqual({ W: 1000, H: 800, fw: 600, fh: 800 });
    expect(fitPage(300, 800, 0.75)).toMatchObject({ fw: 300, fh: 400 });
    expect(fitPage(0, 800)).toEqual({ W: 0, H: 0, fw: 0, fh: 0 });
  });

  it("keeps the zoom between 1 and 6 and the page covering the stage, whatever the input (property)", () => {
    fc.assert(
      fc.property(viewArb, (raw) => {
        const v = clampView(raw, fit);
        expect(v.z).toBeGreaterThanOrEqual(MIN_ZOOM);
        expect(v.z).toBeLessThanOrEqual(MAX_ZOOM);
        const r = pageRect(v);
        const eps = 1e-6;
        // A page smaller than the stage is centred; a larger one reaches both edges or overhangs them.
        if (r.w <= fit.W) expect(r.left + r.w / 2).toBeCloseTo(fit.W / 2, 6);
        else {
          expect(r.left).toBeLessThanOrEqual(eps);
          expect(r.left + r.w).toBeGreaterThanOrEqual(fit.W - eps);
        }
        if (r.h <= fit.H) expect(r.top + r.h / 2).toBeCloseTo(fit.H / 2, 6);
        else {
          expect(r.top).toBeLessThanOrEqual(eps);
          expect(r.top + r.h).toBeGreaterThanOrEqual(fit.H - eps);
        }
      }),
    );
  });
});

describe("zoom, pan and reset", () => {
  it("zooms between 1x and 6x and keeps the point under the focus where it was (property)", () => {
    fc.assert(
      fc.property(viewArb, fc.double({ min: 0.05, max: 40, noNaN: true }), focusArb, (raw, factor, focus) => {
        const v = clampView(raw, fit);
        const next = zoomTo(v, v.z * factor, fit, focus);
        expect(next.z).toBeGreaterThanOrEqual(MIN_ZOOM);
        expect(next.z).toBeLessThanOrEqual(MAX_ZOOM);
        const a = pageRect(v);
        const b = pageRect(next);
        const sx = fit.W / 2 + focus.x;
        const before = (sx - a.left) / a.w;
        const after = (sx - b.left) / b.w;
        // The fixed point holds unless the clamp had to move the view to keep the page on the stage.
        if (a.w > fit.W && b.w > fit.W && Math.abs(next.z - v.z * factor) < 1e-9) {
          const interiorX = b.left < -1e-6 && b.left + b.w > fit.W + 1e-6;
          if (interiorX) expect(after).toBeCloseTo(before, 6);
        }
      }),
    );
  });

  it("clamps at 6x and at 1x", () => {
    expect(zoomTo(resetView(), 99, fit).z).toBe(MAX_ZOOM);
    expect(zoomTo({ z: 2, cx: 0.5, cy: 0.5 }, 0.1, fit).z).toBe(MIN_ZOOM);
  });

  it("pans with the pointer (the page follows) and never past the page edge", () => {
    const v = { z: 3, cx: 0.5, cy: 0.5 };
    const right = panBy(v, 100, 0, fit);
    expect(right.cx).toBeLessThan(0.5);
    const far = panBy(v, 1e6, 1e6, fit);
    expect(pageRect(far).left).toBeLessThanOrEqual(1e-6);
    expect(pageRect(far).top).toBeLessThanOrEqual(1e-6);
    expect(panBy(resetView(), 50, 50, fit)).toEqual(resetView()); // at 1x the page cannot move
  });

  it("maps `+ - 0` and the arrows, and ignores keys with Ctrl, Meta or Alt", () => {
    expect(keyAction({ key: "+" })).toMatchObject({ kind: "zoom" });
    expect(keyAction({ key: "-" })).toMatchObject({ kind: "zoom" });
    expect((keyAction({ key: "+" }) as { factor: number }).factor).toBeGreaterThan(1);
    expect((keyAction({ key: "-" }) as { factor: number }).factor).toBeLessThan(1);
    expect(keyAction({ key: "0" })).toEqual({ kind: "reset" });
    expect(keyAction({ key: "ArrowRight" })).toMatchObject({ kind: "pan" });
    expect(keyAction({ key: "+", ctrlKey: true })).toBeNull();
    expect(keyAction({ key: "0", metaKey: true })).toBeNull();
    expect(keyAction({ key: "a" })).toBeNull();
  });

  it("puts the view's centre at the stage centre in the transform", () => {
    const v = clampView({ z: 3, cx: 0.4, cy: 0.6 }, fit);
    const t = viewTransform(v, fit);
    const left = (fit.W - fit.fw) / 2 + t.tx;
    const top = (fit.H - fit.fh) / 2 + t.ty;
    expect(left + v.cx * fit.fw * t.z).toBeCloseTo(fit.W / 2, 6);
    expect(top + v.cy * fit.fh * t.z).toBeCloseTo(fit.H / 2, 6);
  });
});

describe("opening view", () => {
  it("centres a detected line's outline and zooms in on it (Req 11.2)", () => {
    const ev = evidence(3, { line_box_pct: { x: 0, y: 40, w: 100, h: 3 } });
    const v = initialView(ev, fit);
    expect(v.z).toBeGreaterThan(1);
    expect(v.cy).toBeCloseTo(0.415, 6);
    const r = pageRect(v);
    expect(r.top + (0.415 * r.h)).toBeCloseTo(fit.H / 2, 6);
  });

  it("opens a calibrated page, or a detected line with no band, on the whole page (Req 11.3)", () => {
    expect(initialView(evidence(3, { geometry_source: "calibrated" }), fit)).toEqual(resetView());
    expect(initialView(evidence(3, { line_box_pct: { x: 0, y: 0, w: 0, h: 0 } }), fit)).toEqual(resetView());
  });
});

describe("full image and texts", () => {
  it("wants `full` only once the page is shown with more pixels than the preview has (Req 11.1)", () => {
    expect(wantsFull(resetView(), fit, 1600, 1)).toBe(false);
    expect(wantsFull({ z: 3, cx: 0.5, cy: 0.5 }, fit, 1600, 1)).toBe(true); // 600 x 3 = 1800 px > 1600
    expect(wantsFull({ z: 1.5, cx: 0.5, cy: 0.5 }, fit, 1600, 2)).toBe(true); // 600 x 1.5 x 2 = 1800
    expect(wantsFull({ z: 6, cx: 0.5, cy: 0.5 }, fit, 0, 1)).toBe(false); // not before the preview has loaded
  });

  it("builds versioned preview and full URLs and a title naming the ED, sheet and line (Req 11.6)", () => {
    expect(pageImageSrc("31-533", "a b.jpg", "preview", { g: "1", s: "2" })).toBe("/api/reader/page/31-533/a%20b.jpg?size=preview&g=1&s=2");
    expect(pageImageSrc("31-533", "p.jpg", "full")).toBe("/api/reader/page/31-533/p.jpg?size=full");
    expect(viewerTitle("31-533", "9", 3)).toBe("District 31-533 \u00b7 sheet 9 \u00b7 line 3");
  });

  it("travels the image inside the opener, or the opener when it has none", () => {
    const withImg = document.createElement("button");
    const img = document.createElement("img");
    withImg.append(img);
    expect(openRequest(withImg, evidence(1), "9").source).toBe(img);
    const plain = document.createElement("button");
    expect(openRequest(plain, evidence(1), "9").source).toBe(plain);
  });
});
