// The six-page geometry snapshot (page-reader task 24.3, design 22.5, Req 19.15).
// Recomputes the Line_Geometry of the six synthetic pages and compares it with the committed
// tests/reader/fixtures/geometry_snapshot.json. It fails when the `source` of a page changes, or any edge of any band
// moves by more than 0.001 percentage points of the page size, while GEOMETRY_VERSION still equals the snapshot's
// version. The lock helper script is run only against a temp copy under tests/results/tmp/: the committed lock and
// snapshot are never written by a test. Offline and free.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LOCK_PATH,
  SNAPSHOT_PATH,
  buildLock,
  buildSnapshot,
  parseArgs,
  writeGeometryFiles,
  type GeometrySnapshot,
} from "../../scripts/geometry-snapshot";
import {
  GEOMETRY_VERSION,
  calibratedGeometry,
  computeGeometry,
  geometryLockInput,
  type LineBand,
} from "../../src/lib/reader/lineGeometry";
import { SNAPSHOT_PAGE_NAMES, snapshotPages } from "./helpers/syntheticPage";

const APP_ROOT = path.resolve(__dirname, "../..");
const TMP_ROOT = path.resolve(APP_ROOT, "..", "tests", "results", "tmp");
/** 0.001 percentage points of the page size, as a fraction. */
const EDGE_TOLERANCE = 0.001 / 100;

type PageRecord = GeometrySnapshot["pages"][number];

const EDGES: (keyof LineBand)[] = ["left", "top", "right", "bottom"];

/** What differs between a committed snapshot and a recomputed one, as readable lines. Empty when they agree. */
function snapshotDifferences(committed: GeometrySnapshot, actual: GeometrySnapshot): string[] {
  const out: string[] = [];
  if (committed.pages.length !== actual.pages.length) out.push(`page count ${committed.pages.length} -> ${actual.pages.length}`);
  for (const was of committed.pages) {
    const now = actual.pages.find((p) => p.name === was.name);
    if (!now) {
      out.push(`${was.name}: missing`);
      continue;
    }
    if (now.source !== was.source) out.push(`${was.name}: source ${was.source} -> ${now.source}`);
    if (now.bands.length !== was.bands.length) out.push(`${was.name}: ${was.bands.length} bands -> ${now.bands.length}`);
    now.bands.forEach((b, i) => {
      for (const edge of EDGES) {
        const d = Math.abs(b[edge] - (was.bands[i]?.[edge] ?? NaN));
        if (!(d <= EDGE_TOLERANCE)) out.push(`${was.name}: line ${i + 1} ${edge} moved by ${(d * 100).toFixed(5)} percentage points`);
      }
    });
  }
  return out;
}

const committed = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as GeometrySnapshot;

function recomputed(): GeometrySnapshot {
  return {
    version: GEOMETRY_VERSION,
    pages: snapshotPages().map(({ name, image }) => {
      const { geometry } = computeGeometry(image);
      return { name, source: geometry.source, bands: geometry.bands };
    }),
  };
}

const fileHash = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

describe("the committed geometry snapshot (Req 19.15)", () => {
  it("has the six pages, in order, and the version of the current detector", () => {
    expect(Object.keys(committed).sort()).toEqual(["pages", "version"]);
    expect(committed.pages.map((p) => p.name)).toEqual([...SNAPSHOT_PAGE_NAMES]);
    expect(committed.version).toBe(GEOMETRY_VERSION);
  });

  it("holds both sources: the drawn grid is detected and the other five fall back to the Calibrated_Geometry", () => {
    const byName = Object.fromEntries(committed.pages.map((p) => [p.name, p]));
    expect(byName.calibrated_grid.source).toBe("detected");
    for (const name of SNAPSHOT_PAGE_NAMES.filter((n) => n !== "calibrated_grid")) {
      expect(byName[name].source).toBe("calibrated");
      expect(byName[name].bands).toEqual(calibratedGeometry().bands);
    }
    for (const p of committed.pages) {
      expect(p.bands).toHaveLength(30);
      expect(Object.keys(p).sort()).toEqual(["bands", "name", "source"]);
    }
  });

  it("matches the Line_Geometry computed now: same source on every page, every band edge within 0.001 percentage points", () => {
    // The version is the escape hatch: after a deliberate change, bump GEOMETRY_VERSION and run `npm --prefix app run geometry:snapshot`.
    expect(committed.version, "the snapshot is for another GEOMETRY_VERSION: run npm --prefix app run geometry:snapshot").toBe(GEOMETRY_VERSION);
    expect(snapshotDifferences(committed, recomputed())).toEqual([]);
  });
});

describe("the comparison itself", () => {
  const base = (): GeometrySnapshot => JSON.parse(JSON.stringify(committed)) as GeometrySnapshot;
  const page = (s: GeometrySnapshot, name: string): PageRecord => s.pages.find((p) => p.name === name)!;

  it("finds nothing in a copy", () => {
    expect(snapshotDifferences(committed, base())).toEqual([]);
  });

  it("reports a changed source", () => {
    const s = base();
    page(s, "calibrated_grid").source = "calibrated";
    expect(snapshotDifferences(committed, s)).toEqual(["calibrated_grid: source detected -> calibrated"]);
  });

  it("reports an edge that moved by 0.002 percentage points, in any of the four edges", () => {
    for (const edge of EDGES) {
      const s = base();
      page(s, "calibrated_grid").bands[7][edge] += 0.002 / 100;
      const found = snapshotDifferences(committed, s);
      expect(found).toHaveLength(1);
      expect(found[0]).toContain(`line 8 ${edge}`);
    }
  });

  it("accepts an edge that moved by 0.0005 percentage points", () => {
    const s = base();
    page(s, "blank").bands[0].top += 0.0005 / 100;
    expect(snapshotDifferences(committed, s)).toEqual([]);
  });

  it("reports a missing page and a missing band", () => {
    const s = base();
    s.pages.pop();
    page(s, "blank").bands.pop();
    const found = snapshotDifferences(committed, s);
    expect(found.some((l) => l.includes("page count 6 -> 5"))).toBe(true);
    expect(found.some((l) => l.includes("line1_out_of_range: missing"))).toBe(true);
  });
});

describe("the lock helper (app/scripts/geometry-snapshot.ts)", () => {
  let dir: string;
  beforeEach(() => {
    mkdirSync(TMP_ROOT, { recursive: true });
    dir = mkdtempSync(path.join(TMP_ROOT, "geometry-lock-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("computes the lock the way geometryConstants.test.ts does: sha256 of the canonical JSON of GEOMETRY_CONSTANTS", () => {
    const expected = createHash("sha256").update(geometryLockInput(), "utf8").digest("hex");
    expect(buildLock()).toEqual({ version: GEOMETRY_VERSION, sha256: expected });
    expect(JSON.parse(readFileSync(LOCK_PATH, "utf8"))).toEqual(buildLock());
  });

  it("writes only the two files it is given, and they equal the committed lock and snapshot; the committed files are not touched", () => {
    const before = { lock: fileHash(LOCK_PATH), snap: fileHash(SNAPSHOT_PATH), lockM: statSync(LOCK_PATH).mtimeMs, snapM: statSync(SNAPSHOT_PATH).mtimeMs };
    const lockPath = path.join(dir, "lock", "geometry.lock.json");
    const snapshotPath = path.join(dir, "snap", "geometry_snapshot.json");
    const { lock, snapshot } = writeGeometryFiles({ lockPath, snapshotPath });
    expect(readdirSync(dir).sort()).toEqual(["lock", "snap"]);
    expect(readdirSync(path.join(dir, "lock"))).toEqual(["geometry.lock.json"]);
    expect(readdirSync(path.join(dir, "snap"))).toEqual(["geometry_snapshot.json"]);
    expect(JSON.parse(readFileSync(lockPath, "utf8"))).toEqual(lock);
    expect(JSON.parse(readFileSync(snapshotPath, "utf8"))).toEqual(snapshot);
    // the output is byte-identical to the committed files
    expect(fileHash(lockPath)).toBe(before.lock);
    expect(fileHash(snapshotPath)).toBe(before.snap);
    expect(snapshot).toEqual(buildSnapshot());
    // the committed files were not written
    expect(fileHash(LOCK_PATH)).toBe(before.lock);
    expect(fileHash(SNAPSHOT_PATH)).toBe(before.snap);
    expect(statSync(LOCK_PATH).mtimeMs).toBe(before.lockM);
    expect(statSync(SNAPSHOT_PATH).mtimeMs).toBe(before.snapM);
  });

  it("runs as a command (tsx) against the temp copy and writes the same bytes", () => {
    const lockPath = path.join(dir, "cli.lock.json");
    const snapshotPath = path.join(dir, "cli.snapshot.json");
    const lockBefore = fileHash(LOCK_PATH);
    const snapBefore = fileHash(SNAPSHOT_PATH);
    const out = execFileSync(path.join(APP_ROOT, "node_modules", ".bin", "tsx"), ["scripts/geometry-snapshot.ts", "--lock", lockPath, "--snapshot", snapshotPath], {
      cwd: APP_ROOT,
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(out).toContain(GEOMETRY_VERSION);
    expect(readdirSync(dir).sort()).toEqual(["cli.lock.json", "cli.snapshot.json"]);
    expect(fileHash(lockPath)).toBe(lockBefore);
    expect(fileHash(snapshotPath)).toBe(snapBefore);
    expect(fileHash(LOCK_PATH)).toBe(lockBefore);
    expect(fileHash(SNAPSHOT_PATH)).toBe(snapBefore);
  }, 90_000);

  it("rejects arguments it does not know, before writing anything", () => {
    expect(() => parseArgs(["--out", "x"])).toThrow(/usage/);
    expect(() => parseArgs(["--lock"])).toThrow(/usage/);
    expect(parseArgs(["--lock", "a.json", "--snapshot", "b.json"])).toEqual({ lockPath: path.resolve("a.json"), snapshotPath: path.resolve("b.json") });
    expect(parseArgs([])).toEqual({});
  });
});
