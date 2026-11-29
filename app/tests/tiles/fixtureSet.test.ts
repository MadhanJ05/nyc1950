// Fixture_Tile_Set hygiene (nyc-map task 4.5; Req 11.4, 11.5, 11.7).
//
// Reads the committed set under app/tests/fixtures/map-tiles/ once (every file read and hashed a single time, then shared
// by every case) and checks: every tile file is listed in manifest.json with its size and SHA-256, and every listed tile
// has its file; at most 900 tiles and 12,000,000 bytes; no file under app/tests/fixtures/ holds `Ocp-Apim` or the value
// of NYC_API_KEY when that variable is set; and the set covers every Tile_Address of the Tile_Recorder's dry plan,
// computed here in-process from buildPlan() and the committed inputs (no network, no tests/results/tmp/tile-plan.json).
// The key value is never printed: a hit is reported by file name only.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_BYTES, MAX_TILES, buildPlan, loadPlanInputs } from "../../scripts/record-tiles";
import { parseFixtureManifest } from "@/lib/tiles/fixtureTiles";

const APP_DIR = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURES_DIR = path.join(APP_DIR, "tests", "fixtures");
const SET_DIR = path.join(FIXTURES_DIR, "map-tiles");
/** Files of the set that are not tiles. */
const META_FILES = ["README.md", "manifest.json"];
const TILE_FILE_RE = /^(1951|1924|today)\/(\d+)\/(\d+)\/(\d+)\.jpg$/;

/** Every regular file under `dir`, as `/`-separated paths relative to it, sorted. */
function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk("");
  return out.sort();
}

/**
 * The files of `files` whose bytes contain any of `needles`, by name only (the needle itself is never returned, so a
 * key value cannot reach a test report). Empty needles are ignored.
 */
export function filesContaining(files: ReadonlyMap<string, Buffer>, needles: readonly string[]): string[] {
  const pats = needles.filter((n) => n !== "").map((n) => Buffer.from(n, "utf8"));
  return [...files].filter(([, bytes]) => pats.some((p) => bytes.includes(p))).map(([name]) => name);
}

// ---------- read once ----------

/** Every file under app/tests/fixtures/, keyed by its path relative to that directory. */
const FIXTURE_BYTES = new Map<string, Buffer>(listFiles(FIXTURES_DIR).map((r) => [r, readFileSync(path.join(FIXTURES_DIR, r))]));
const SET_PREFIX = "map-tiles/";
/** The Fixture_Tile_Set's files, relative to map-tiles/. */
const SET_FILES = new Map<string, Buffer>(
  [...FIXTURE_BYTES].filter(([r]) => r.startsWith(SET_PREFIX)).map(([r, b]) => [r.slice(SET_PREFIX.length), b]),
);
const TILE_FILES = new Map([...SET_FILES].filter(([r]) => !META_FILES.includes(r)));
/** SHA-256 of each tile file, computed once. Keyed by Tile_Address `<layer>/<z>/<x>/<y>`. */
const TILE_SHA = new Map<string, string>(
  [...TILE_FILES].map(([r, b]) => [r.replace(/\.jpg$/, ""), createHash("sha256").update(b).digest("hex")]),
);

const manifestText = SET_FILES.get("manifest.json")?.toString("utf8") ?? "";
const manifestRaw = JSON.parse(manifestText || "{}") as {
  missing?: string[];
  tiles?: Record<string, { bytes: number; sha256: string }>;
};
const MANIFEST_TILES = manifestRaw.tiles ?? {};
const MANIFEST_MISSING = manifestRaw.missing ?? [];

describe("Fixture_Tile_Set files and manifest.json (Req 11.7)", () => {
  it("has manifest.json and the CC BY 4.0 README, and only tile files besides them", () => {
    expect(SET_FILES.has("manifest.json")).toBe(true);
    expect(SET_FILES.get("README.md")?.toString("utf8")).toContain("CC BY 4.0");
    expect([...TILE_FILES.keys()].filter((r) => !TILE_FILE_RE.test(r))).toEqual([]);
  });

  it("is a valid manifest: every entry has a Tile_Address key, a byte count and a SHA-256", () => {
    const parsed = parseFixtureManifest(manifestText);
    expect(parsed).not.toBeNull();
    // parseFixtureManifest drops a malformed entry; none may be dropped.
    expect(Object.keys(parsed!.tiles).sort()).toEqual(Object.keys(MANIFEST_TILES).sort());
    expect(Array.isArray(MANIFEST_MISSING)).toBe(true);
  });

  it("lists every tile file with its size and SHA-256", () => {
    const unlisted = [...TILE_SHA.keys()].filter((k) => !Object.hasOwn(MANIFEST_TILES, k));
    expect(unlisted).toEqual([]);
    const wrong = [...TILE_SHA].filter(([k, sha]) => {
      const e = MANIFEST_TILES[k];
      return e === undefined || e.sha256 !== sha || e.bytes !== TILE_FILES.get(`${k}.jpg`)!.byteLength;
    });
    expect(wrong.map(([k]) => k)).toEqual([]);
  });

  it("has a file for every listed tile, and no listed tile is also `missing`", () => {
    expect(Object.keys(MANIFEST_TILES).filter((k) => !TILE_SHA.has(k))).toEqual([]);
    expect(MANIFEST_MISSING.filter((k) => Object.hasOwn(MANIFEST_TILES, k))).toEqual([]);
  });
});

describe("Fixture_Tile_Set limits (Req 11.5)", () => {
  it(`holds at most ${MAX_TILES} tiles and ${MAX_BYTES} bytes in total`, () => {
    expect(TILE_FILES.size).toBeGreaterThan(0);
    expect(TILE_FILES.size).toBeLessThanOrEqual(MAX_TILES);
    let total = 0;
    for (const b of SET_FILES.values()) total += b.byteLength; // tiles plus manifest.json and README.md
    expect(total).toBeLessThanOrEqual(MAX_BYTES);
  });
});

describe("no secret in app/tests/fixtures/ (Req 11.7)", () => {
  it("no file holds `Ocp-Apim` or the NYC_API_KEY value (when that variable is set)", () => {
    expect(FIXTURE_BYTES.size).toBeGreaterThan(TILE_FILES.size); // the scan covers more than the tile set
    const key = (process.env.NYC_API_KEY ?? "").trim();
    // A hit names the file only. The key value is never part of a message or of the compared value.
    expect(filesContaining(FIXTURE_BYTES, ["Ocp-Apim", key])).toEqual([]);
  });

  it("finds a planted header name or key value by file name, and ignores an empty key", () => {
    const fake = "fake-nyc-key-DO-NOT-USE";
    const files = new Map<string, Buffer>([
      ["clean.json", Buffer.from('{"a":1}')],
      ["header.jpg", Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from("Ocp-Apim-Subscription-Key"), Buffer.from([0xff, 0xd9])])],
      ["key.txt", Buffer.from(`x${fake}y`)],
    ]);
    expect(filesContaining(files, ["Ocp-Apim", fake])).toEqual(["header.jpg", "key.txt"]);
    expect(filesContaining(files, ["Ocp-Apim", ""])).toEqual(["header.jpg"]);
    expect(filesContaining(files, ["Ocp-Apim", fake]).join(" ")).not.toContain(fake);
  });
});

describe("Fixture_Tile_Set covers the dry plan (Req 11.4)", () => {
  it("holds every Tile_Address of the Tile_Recorder's plan, or lists it as `missing` (HTTP 404 upstream)", async () => {
    const plan = buildPlan(await loadPlanInputs());
    expect(plan.tiles.length).toBeGreaterThan(0);
    expect(plan.within_limits.tiles).toBe(true);
    const uncovered = plan.tiles.filter((k) => !TILE_SHA.has(k) && !MANIFEST_MISSING.includes(k));
    expect(uncovered).toEqual([]);
    // Every `missing` address was asked for by the plan; nothing else is recorded as missing.
    const planned = new Set(plan.tiles);
    expect(MANIFEST_MISSING.filter((k) => !planned.has(k))).toEqual([]);
    if (MANIFEST_MISSING.length > 0) console.info(`Fixture_Tile_Set: ${MANIFEST_MISSING.length} planned tiles have no upstream imagery`);
  });
});
