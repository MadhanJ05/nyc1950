import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../../src/lib/reader/prompts";
import {
  GEOMETRY_CONSTANTS,
  GEOMETRY_VERSION,
  LINE_COUNT,
  bandPixelBox,
  calibratedGeometry,
  computeGeometry,
  geometryLockInput,
  lineBoxPct,
  type LineBand,
} from "../../src/lib/reader/lineGeometry";

const SRC = path.resolve(__dirname, "../../src/lib/reader/lineGeometry.ts");
const LOCK_PATH = path.resolve(__dirname, "../../src/lib/reader/geometry.lock.json");

type Lock = { version: string; sha256: string };

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Returns null when the lock is consistent, else the reason the build must fail. */
function checkLock(entry: Lock, version: string, hash: string): string | null {
  if (entry.sha256 !== hash && entry.version === version) {
    return `GEOMETRY_CONSTANTS changed but GEOMETRY_VERSION did not: bump it (hash now ${hash})`;
  }
  if (entry.sha256 !== hash || entry.version !== version) {
    return `geometry.lock.json is stale: set it to version ${version} and sha256 ${hash}`;
  }
  return null;
}

const centre = (b: LineBand) => (b.top + b.bottom) / 2;

describe("Calibrated_Geometry (Req 19.2)", () => {
  it("is 30 ordered bands with line 1 at 28.5% and line 30 at 65.707% for 4,030 x 4,817 px", () => {
    const g = calibratedGeometry();
    expect(g.source).toBe("calibrated");
    expect(g.version).toBe(GEOMETRY_VERSION);
    expect(g.v).toBe(1);
    expect(g.bands).toHaveLength(LINE_COUNT);
    expect(centre(g.bands[0]) * 100).toBeCloseTo(28.5, 9);
    expect(centre(g.bands[29]) * 100).toBeCloseTo(65.707, 9);
    // within 1 px on a 4,030 x 4,817 page
    expect(Math.abs(centre(g.bands[0]) * 4817 - 0.285 * 4817)).toBeLessThan(1);
    expect(Math.abs(centre(g.bands[29]) * 4817 - 0.65707 * 4817)).toBeLessThan(1);
    for (let i = 1; i < 30; i++) expect(centre(g.bands[i])).toBeGreaterThan(centre(g.bands[i - 1]));
  });

  it("has half-height 0.78% and x 6.0%-52.5% on every band, inside the page", () => {
    for (const b of calibratedGeometry().bands) {
      expect((b.bottom - b.top) / 2 * 100).toBeCloseTo(0.78, 9);
      expect(b.left).toBeCloseTo(0.06, 12);
      expect(b.right).toBeCloseTo(0.525, 12);
      expect(b.top).toBeGreaterThanOrEqual(0);
      expect(b.bottom).toBeLessThanOrEqual(1);
    }
  });

  it("gives a fresh object on every call", () => {
    const a = calibratedGeometry();
    const b = calibratedGeometry();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    a.bands[0].top = 0;
    expect(calibratedGeometry().bands[0].top).toBeGreaterThan(0.27);
  });

  it("computeGeometry returns it with 0 rules and no diagnostics on a blank page", () => {
    const img = { width: 4030, height: 4817, data: new Uint8Array(4030 * 4817).fill(255) };
    const r = computeGeometry(img);
    expect(r.geometry).toEqual(calibratedGeometry());
    expect(r.rules).toBe(0);
    expect(r.diagnostics).toBeNull();
    expect(() => computeGeometry({ width: 0, height: 0, data: new Uint8Array(0) })).not.toThrow();
  });

  /**
   * A page drawn the way the real ones are: 31 rules across the schedule columns (x 4%-52%), column lines that run from
   * the top of the page to the bottom rule of line 30 (and stop there), nothing else. No bold rules are needed.
   * Rules are 3 rows thick (grey 80) on a grey 205 page; the page must be about 2,000 px or more so that a rule is a small part of a pitch, as on a scan.
   */
  function drawPage(W: number, H: number, c1: number, pitch: number, opts: { columns?: boolean } = {}): Uint8Array {
    const data = new Uint8Array(W * H).fill(205);
    const off = c1 - pitch / 2;
    const rule = (k: number) => Math.round((((off + k * pitch) / 100) * H) - 1.5);
    const x0 = Math.floor(W * 0.04);
    const x1 = Math.floor(W * 0.52);
    for (let k = 0; k <= 30; k++) {
      const yc = rule(k);
      for (let y = yc; y < yc + 3; y++) for (let x = x0; x < x1; x++) data[y * W + x] = 80;
    }
    const yEnd = rule(30) + 3;
    for (const fx of opts.columns === false ? [] : [0.075, 0.12, 0.17, 0.23, 0.29, 0.34, 0.4, 0.45, 0.5]) {
      const xs = Math.round(W * fx);
      for (let y = Math.round(H * 0.12); y < yEnd; y++) for (let x = xs; x < xs + 3; x++) data[y * W + x] = 80;
    }
    return data;
  }

  it("computeGeometry detects a synthetic grid of 31 rules and the end of the column lines (smoke test; task 24.3 holds the full cases)", () => {
    const W = 2000;
    const H = 2400;
    const c1 = 29.0;
    const pitch = 1.3;
    const data = drawPage(W, H, c1, pitch);
    const r = computeGeometry({ width: W, height: H, data });
    expect(r.geometry.source).toBe("detected");
    expect(r.rules).toBeGreaterThanOrEqual(GEOMETRY_CONSTANTS.confidence.minRules);
    expect(r.diagnostics?.pitchPct).toBeCloseTo(pitch, 1);
    expect(r.diagnostics?.line1Pct).toBeCloseTo(c1, 0);
    for (let n = 0; n < 30; n++) {
      const b = r.geometry.bands[n];
      expect(Math.abs(((b.top + b.bottom) / 2) * 100 - (c1 + n * pitch))).toBeLessThan(0.1 * pitch);
    }
    expect(computeGeometry({ width: W, height: H, data })).toEqual(r);
  });

  it("falls back to the Calibrated_Geometry when the page has rules but no printed column lines (nothing anchors the line number)", () => {
    const W = 2000;
    const H = 2400;
    const data = drawPage(W, H, 29.0, 1.3, { columns: false });
    const r = computeGeometry({ width: W, height: H, data });
    expect(r.geometry).toEqual(calibratedGeometry());
  });
});

describe("bandPixelBox (design 22.4)", () => {
  it("contains the band and differs from it by less than one pixel on each edge (4,030 x 4,817 px)", () => {
    const W = 4030;
    const H = 4817;
    for (const b of calibratedGeometry().bands) {
      const box = bandPixelBox(b, W, H);
      expect(box.left).toBeLessThanOrEqual(b.left * W);
      expect(box.top).toBeLessThanOrEqual(b.top * H);
      expect(box.right).toBeGreaterThanOrEqual(b.right * W);
      expect(box.bottom).toBeGreaterThanOrEqual(b.bottom * H);
      expect(b.left * W - box.left).toBeLessThan(1);
      expect(b.top * H - box.top).toBeLessThan(1);
      expect(box.right - b.right * W).toBeLessThan(1);
      expect(box.bottom - b.bottom * H).toBeLessThan(1);
    }
  });

  it("property: contains the band within one pixel on every page size from 100 to 8,000 px", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 8000 }), fc.integer({ min: 100, max: 8000 }), fc.integer({ min: 0, max: 29 }), (W, H, i) => {
        const b = calibratedGeometry().bands[i];
        const box = bandPixelBox(b, W, H);
        return (
          box.left <= b.left * W && b.left * W - box.left < 1 &&
          box.top <= b.top * H && b.top * H - box.top < 1 &&
          box.right >= b.right * W && box.right - b.right * W < 1 &&
          box.bottom >= b.bottom * H && box.bottom - b.bottom * H < 1 &&
          box.bottom > box.top && box.right > box.left
        );
      }),
      { numRuns: 200 },
    );
  });

  it("clamps to the page and never reverses edges", () => {
    const box = bandPixelBox({ left: -0.1, top: -0.2, right: 1.3, bottom: 1.5 }, 200, 300);
    expect(box).toEqual({ left: 0, top: 0, right: 200, bottom: 300 });
  });

  it("rounds outward: floor for left and top, ceil for right and bottom", () => {
    expect(bandPixelBox({ left: 0.105, top: 0.205, right: 0.395, bottom: 0.495 }, 100, 100)).toEqual({
      left: 10,
      top: 20,
      right: 40,
      bottom: 50,
    });
  });

  it("rejects a page size that is not a positive integer", () => {
    const b = calibratedGeometry().bands[0];
    expect(() => bandPixelBox(b, 0, 100)).toThrow(RangeError);
    expect(() => bandPixelBox(b, 100, 1.5)).toThrow(RangeError);
  });
});

describe("lineBoxPct (Req 19.10)", () => {
  it("equals (left x 100, top x 100, (right - left) x 100, (bottom - top) x 100) within the 4-decimal rounding", () => {
    for (const b of calibratedGeometry().bands) {
      const p = lineBoxPct(b);
      expect(Math.abs(p.x - b.left * 100)).toBeLessThanOrEqual(0.00005 + 1e-12);
      expect(Math.abs(p.y - b.top * 100)).toBeLessThanOrEqual(0.00005 + 1e-12);
      expect(Math.abs(p.w - (b.right - b.left) * 100)).toBeLessThanOrEqual(0.00005 + 1e-12);
      expect(Math.abs(p.h - (b.bottom - b.top) * 100)).toBeLessThanOrEqual(0.00005 + 1e-12);
    }
  });

  it("gives exact values for line 1: x 6, y 27.72, w 46.5, h 1.56", () => {
    expect(lineBoxPct(calibratedGeometry().bands[0])).toEqual({ x: 6, y: 27.72, w: 46.5, h: 1.56 });
  });

  it("rounds to 4 decimals", () => {
    expect(lineBoxPct({ left: 0.123456789, top: 0.2, right: 0.5, bottom: 0.3 }).x).toBe(12.3457);
  });
});

describe("GEOMETRY_CONSTANTS", () => {
  it("holds the values of design 22", () => {
    const c = GEOMETRY_CONSTANTS;
    expect(c.algorithm).toBe("rule-strips-comb-2");
    expect(c.calibrated).toEqual({ line1CentrePct: 28.5, pitchPct: 1.283, halfHeightPct: 0.78, xLeftPct: 6.0, xRightPct: 52.5 });
    expect([c.strips.xLeftPct, c.strips.xRightPct, c.strips.yTopPct, c.strips.yBottomPct, c.strips.count]).toEqual([5, 50, 10, 80, 24]);
    expect(c.strips.xRefPct).toBe(29.25);
    expect([c.tilt.maxSlope, c.tilt.coarseStep, c.tilt.fineStep]).toEqual([0.06, 0.004, 0.001]);
    expect(c.rules.locatedStrength).toBe(0.25);
    expect([c.search.topWeight, c.search.bottomWeight, c.search.edgeWeight]).toEqual([5, 2, 6]);
    expect(c.bandHalfHeightFactor).toBe(0.608);
    expect(c.output).toEqual({ widthPx: 1600, quality: 80 });
    expect(GEOMETRY_VERSION).toBe("geo-2026-11-25b");
  });

  it("uses one set of pitch limits, 1.155%-1.411%, for the search and the confidence test", () => {
    const { search, confidence } = GEOMETRY_CONSTANTS;
    expect([search.pitchMinPct, search.pitchMaxPct]).toEqual([1.155, 1.411]);
    expect([confidence.pitchMinPct, confidence.pitchMaxPct]).toEqual([1.155, 1.411]);
    // real pages start between 22.9% and 33.7% (116 cached pages); the confidence range is inside the search window
    expect([confidence.line1MinPct, confidence.line1MaxPct]).toEqual([22.0, 35.0]);
    expect(search.centreMinPct).toBeLessThan(confidence.line1MinPct);
    expect(search.centreMaxPct).toBeGreaterThan(confidence.line1MaxPct);
  });

  it("is deeply frozen", () => {
    expect(Object.isFrozen(GEOMETRY_CONSTANTS)).toBe(true);
    expect(Object.isFrozen(GEOMETRY_CONSTANTS.calibrated)).toBe(true);
    expect(Object.isFrozen(GEOMETRY_CONSTANTS.search.exteriorAbove)).toBe(true);
    expect(() => {
      (GEOMETRY_CONSTANTS.calibrated as { pitchPct: number }).pitchPct = 1;
    }).toThrow(TypeError);
  });

  it("lineGeometry.ts imports no sharp and does no I/O", () => {
    const src = readFileSync(SRC, "utf8");
    expect(src).not.toMatch(/from\s+["']sharp["']|from\s+["']node:fs|from\s+["']fs["']|process\.env|fetch\(/);
  });
});

describe("geometry lock (Req 19.15)", () => {
  const lock = JSON.parse(readFileSync(LOCK_PATH, "utf8")) as Lock;

  it("matches the current GEOMETRY_VERSION and the hash of GEOMETRY_CONSTANTS", () => {
    expect(Object.keys(lock).sort()).toEqual(["sha256", "version"]);
    expect(checkLock(lock, GEOMETRY_VERSION, sha256(geometryLockInput()))).toBeNull();
  });

  it("hashes the canonical JSON of GEOMETRY_CONSTANTS and nothing else", () => {
    expect(geometryLockInput()).toBe(canonicalJson(GEOMETRY_CONSTANTS));
    expect(geometryLockInput()).not.toContain(GEOMETRY_VERSION);
  });

  it("fails when the constants hash changes and GEOMETRY_VERSION does not", () => {
    const changed = canonicalJson({ ...GEOMETRY_CONSTANTS, bandHalfHeightFactor: 0.6 });
    expect(checkLock(lock, GEOMETRY_VERSION, sha256(changed))).toMatch(/bump it/);
  });

  it("fails when the version changes and the lock is not updated", () => {
    expect(checkLock(lock, "geo-next", sha256(geometryLockInput()))).toMatch(/stale/);
  });

  it("every group of constants changes the hash", () => {
    const base = sha256(geometryLockInput());
    const c = GEOMETRY_CONSTANTS;
    const variants = [
      { ...c, algorithm: "other" },
      { ...c, calibrated: { ...c.calibrated, pitchPct: 1.3 } },
      { ...c, strips: { ...c.strips, xRightPct: 51 } },
      { ...c, rules: { ...c.rules, locatedStrength: 0.26 } },
      { ...c, search: { ...c.search, pitchStepPct: 0.005 } },
      { ...c, confidence: { ...c.confidence, minRules: 21 } },
      { ...c, output: { ...c.output, quality: 81 } },
    ];
    for (const v of variants) expect(sha256(canonicalJson(v))).not.toBe(base);
  });
});
