// Geometry lock helper (page-reader task 24.3, design 22.5, Req 19.15). FREE AND OFFLINE: no network, no model call,
// no environment variable, no image file. Run it on purpose, after bumping GEOMETRY_VERSION in lineGeometry.ts:
//
//     npm --prefix app run geometry:snapshot
//
// It rewrites exactly two files and nothing else:
//   - app/src/lib/reader/geometry.lock.json         { version, sha256 }  sha256 of the canonical JSON of GEOMETRY_CONSTANTS
//   - app/tests/reader/fixtures/geometry_snapshot.json  { version, pages: [{ name, source, bands }] }
//     the Line_Geometry of the six synthetic pages of tests/reader/helpers/syntheticPage.ts (snapshotPages).
// `--lock <path>` and `--snapshot <path>` write elsewhere instead (the tests use a copy under tests/results/tmp/).
// Importing this module has no side effects; main() runs only when this file is the entry point.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GEOMETRY_VERSION,
  computeGeometry,
  geometryLockInput,
  type LineBand,
} from "../src/lib/reader/lineGeometry";
import { snapshotPages } from "../tests/reader/helpers/syntheticPage";

const APP_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const LOCK_PATH = path.join(APP_ROOT, "src", "lib", "reader", "geometry.lock.json");
export const SNAPSHOT_PATH = path.join(APP_ROOT, "tests", "reader", "fixtures", "geometry_snapshot.json");

export interface GeometrySnapshot {
  version: string;
  pages: { name: string; source: "detected" | "calibrated"; bands: LineBand[] }[];
}

export interface GeometryLock {
  version: string;
  sha256: string;
}

/** The lock for the current constants: the hash is over the canonical JSON of GEOMETRY_CONSTANTS, the same text geometryConstants.test.ts hashes. */
export function buildLock(): GeometryLock {
  return { version: GEOMETRY_VERSION, sha256: createHash("sha256").update(geometryLockInput(), "utf8").digest("hex") };
}

/** The Line_Geometry of the six synthetic pages. */
export function buildSnapshot(): GeometrySnapshot {
  return {
    version: GEOMETRY_VERSION,
    pages: snapshotPages().map(({ name, image }) => {
      const { geometry } = computeGeometry(image);
      return { name, source: geometry.source, bands: geometry.bands };
    }),
  };
}

const text = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Writes the lock and the snapshot to the given paths (default: the committed files) and returns what it wrote. */
export function writeGeometryFiles(
  paths: { lockPath?: string; snapshotPath?: string } = {},
): { lock: GeometryLock; snapshot: GeometrySnapshot } {
  const lockPath = paths.lockPath ?? LOCK_PATH;
  const snapshotPath = paths.snapshotPath ?? SNAPSHOT_PATH;
  const lock = buildLock();
  const snapshot = buildSnapshot();
  mkdirSync(path.dirname(lockPath), { recursive: true });
  mkdirSync(path.dirname(snapshotPath), { recursive: true });
  writeFileSync(lockPath, text(lock));
  writeFileSync(snapshotPath, text(snapshot));
  return { lock, snapshot };
}

/** `--lock <path>` and `--snapshot <path>`; anything else is an error (nothing is written). */
export function parseArgs(argv: string[]): { lockPath?: string; snapshotPath?: string } {
  const out: { lockPath?: string; snapshotPath?: string } = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag !== "--lock" && flag !== "--snapshot") || !value) throw new Error(`usage: geometry-snapshot [--lock <path>] [--snapshot <path>] (got ${argv.join(" ")})`);
    if (flag === "--lock") out.lockPath = path.resolve(value);
    else out.snapshotPath = path.resolve(value);
  }
  return out;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let paths: { lockPath?: string; snapshotPath?: string };
  try {
    paths = parseArgs(argv);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  const { lock, snapshot } = writeGeometryFiles(paths);
  console.log(`geometry ${lock.version} sha256 ${lock.sha256}`);
  for (const p of snapshot.pages) console.log(`  ${p.name.padEnd(22)} ${p.source}`);
  console.log(`wrote ${paths.lockPath ?? LOCK_PATH}`);
  console.log(`wrote ${paths.snapshotPath ?? SNAPSHOT_PATH}`);
  return 0;
}

// Runs only when this file is the entry point (`tsx scripts/geometry-snapshot.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
