// Fixture tile reader (nyc-map Req 11.1, 11.2; design section 2 "Fixture_Mode" and section 3).
//
// Reads raw upstream tiles only from the Fixture_Tile_Set:
//   app/tests/fixtures/map-tiles/<layer>/<z>/<x>/<y>.jpg
//   app/tests/fixtures/map-tiles/manifest.json
// No network, no sharp: the route tones the returned bytes with the same Tone_Map as outside Fixture_Mode.
//
// A tile is served only when its Tile_Address is listed in `manifest.json`, the file exists, its size is at
// most 1 MB, and its byte length and SHA-256 match the manifest. Anything else is a `missing` result, which
// the route answers with a Fallback_Tile and `tile_fixture_missing` (Req 11.2).
//
// manifest.json (written by the Tile_Recorder, task 4.3/4.4; sorted keys, no timestamp):
//   { "tiles": { "<layer>/<z>/<x>/<y>": { "bytes": <int>, "sha256": "<64 lowercase hex>" }, ... } }

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { type TileAddress, validateTileRequest } from "./validate";

export interface FixtureManifestEntry {
  bytes: number;
  sha256: string;
}

export interface FixtureManifest {
  tiles: Record<string, FixtureManifestEntry>;
}

export type FixtureMissingReason =
  | "bad_address" // not a validated, in-bounds Tile_Address
  | "no_manifest" // manifest.json absent or not a valid manifest
  | "not_listed" // the Tile_Address is not in manifest.json
  | "no_file" // listed, but the file is absent, not a file, or over 1 MB
  | "mismatch"; // the file's size or SHA-256 differs from manifest.json

export type FixtureTileResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; missing: true; reason: FixtureMissingReason };

/** Same body cap as the upstream fetch (Req 10.1). */
export const FIXTURE_TILE_MAX_BYTES = 1024 * 1024;

const SHA256_RE = /^[0-9a-f]{64}$/;
const KEY_RE = /^(1951|1924|today)\/(0|[1-9][0-9]{0,5})\/(0|[1-9][0-9]{0,5})\/(0|[1-9][0-9]{0,5})$/;

/** The committed Fixture_Tile_Set root, resolved from the app directory (the Next.js and vitest cwd). */
export function defaultFixtureTileRoot(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "tests", "fixtures", "map-tiles");
}

/** Manifest key of a Tile_Address: `<layer>/<z>/<x>/<y>`. */
export function fixtureTileKey(a: TileAddress): string {
  return `${a.layer}/${a.z}/${a.x}/${a.y}`;
}

/** True when `a` is exactly what `validateTileRequest` accepts (a runtime check behind the type). */
function isValidatedAddress(a: TileAddress): boolean {
  if (!a || typeof a !== "object") return false;
  const { layer, z, x, y } = a;
  if (![z, x, y].every((n) => typeof n === "number" && Number.isSafeInteger(n))) return false;
  const v = validateTileRequest({ layer, z: String(z), x: String(x), y: String(y), searchKeys: [] });
  return v.ok && v.addr.layer === layer && v.addr.z === z && v.addr.x === x && v.addr.y === y;
}

/**
 * The file path of a validated Tile_Address under `root`, or null when the address is not valid or the
 * resolved path would leave `root`.
 */
export function fixtureTilePath(a: TileAddress, root: string = defaultFixtureTileRoot()): string | null {
  if (!isValidatedAddress(a)) return null;
  const base = path.resolve(root);
  const file = path.resolve(base, a.layer, String(a.z), String(a.x), `${a.y}.jpg`);
  return file.startsWith(base + path.sep) ? file : null;
}

/** Parses `manifest.json` text; null when it is not a valid manifest. Entries with a bad key or shape are dropped. */
export function parseFixtureManifest(text: string): FixtureManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const tiles = (raw as { tiles?: unknown }).tiles;
  if (!tiles || typeof tiles !== "object" || Array.isArray(tiles)) return null;
  const out: Record<string, FixtureManifestEntry> = {};
  for (const [key, e] of Object.entries(tiles as Record<string, unknown>)) {
    if (!KEY_RE.test(key) || !e || typeof e !== "object") continue;
    const { bytes, sha256 } = e as { bytes?: unknown; sha256?: unknown };
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) continue;
    if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) continue;
    out[key] = { bytes, sha256 };
  }
  return { tiles: out };
}

/** Reads and parses `<root>/manifest.json`; null when absent or invalid. Not cached, so a new set is seen at once. */
export async function readFixtureManifest(root: string = defaultFixtureTileRoot()): Promise<FixtureManifest | null> {
  try {
    return parseFixtureManifest(await readFile(path.join(path.resolve(root), "manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The raw bytes of one fixture tile, or a `missing` result with its reason. Never throws, never fetches.
 */
export async function readFixtureTile(
  a: TileAddress,
  options: { root?: string } = {},
): Promise<FixtureTileResult> {
  const root = options.root ?? defaultFixtureTileRoot();
  const file = fixtureTilePath(a, root);
  if (file === null) return { ok: false, missing: true, reason: "bad_address" };

  const manifest = await readFixtureManifest(root);
  if (manifest === null) return { ok: false, missing: true, reason: "no_manifest" };
  const entry = Object.hasOwn(manifest.tiles, fixtureTileKey(a)) ? manifest.tiles[fixtureTileKey(a)] : undefined;
  if (!entry) return { ok: false, missing: true, reason: "not_listed" };

  let bytes: Buffer;
  try {
    const s = await stat(file);
    if (!s.isFile() || s.size > FIXTURE_TILE_MAX_BYTES) return { ok: false, missing: true, reason: "no_file" };
    bytes = await readFile(file);
  } catch {
    return { ok: false, missing: true, reason: "no_file" };
  }
  if (bytes.byteLength !== entry.bytes) return { ok: false, missing: true, reason: "mismatch" };
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== entry.sha256) return { ok: false, missing: true, reason: "mismatch" };
  return { ok: true, bytes: new Uint8Array(bytes) };
}
