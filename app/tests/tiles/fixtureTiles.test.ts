// Fixture tile reader example tests (nyc-map task 3.10; Req 11.1, 11.2).
//
// Uses a temporary Fixture_Tile_Set under tests/results/tmp/ (created and removed here); the committed set
// (task 4.4) is not needed. No network: the reader has no fetch, and a fetch spy confirms none is made.
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  defaultFixtureTileRoot,
  fixtureTileKey,
  fixtureTilePath,
  parseFixtureManifest,
  readFixtureTile,
} from "@/lib/tiles/fixtureTiles";
import type { TileAddress } from "@/lib/tiles/validate";

const APP_DIR = fileURLToPath(new URL("../../", import.meta.url));
const REPO_DIR = path.resolve(APP_DIR, "..");
const ROOT = path.join(REPO_DIR, "tests", "results", "tmp", `fixture-tiles-test-${process.pid}`);

/** The z16 tile holding 74 E 7th St (lon -73.9866, lat 40.7267): inside the Manhattan_Tile_Bounds. */
function tileAt(layer: TileAddress["layer"], z: number, lon: number, lat: number): TileAddress {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return { layer, z, x, y };
}
const HERE = tileAt("1951", 16, -73.9866, 40.7267);
const UNLISTED = { ...HERE, x: HERE.x + 1 };
const NO_FILE = { ...HERE, y: HERE.y + 1 };
const BAD_SHA = { ...HERE, layer: "today" as const };
const BYTES = Buffer.from("raw upstream jpeg stand-in, not decoded by the reader");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function writeTile(a: TileAddress, bytes: Buffer): void {
  const dir = path.join(ROOT, a.layer, String(a.z), String(a.x));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${a.y}.jpg`), bytes);
}

function writeManifest(): void {
  const tiles = {
    [fixtureTileKey(HERE)]: { bytes: BYTES.length, sha256: sha(BYTES) },
    [fixtureTileKey(NO_FILE)]: { bytes: BYTES.length, sha256: sha(BYTES) },
    [fixtureTileKey(BAD_SHA)]: { bytes: BYTES.length, sha256: "0".repeat(64) },
  };
  const sorted = Object.fromEntries(Object.entries(tiles).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(path.join(ROOT, "manifest.json"), JSON.stringify({ tiles: sorted }));
}

beforeAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
});

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("readFixtureTile", () => {
  it("is missing (no_manifest) while the Fixture_Tile_Set has no manifest.json", async () => {
    writeTile(HERE, BYTES);
    expect(await readFixtureTile(HERE, { root: ROOT })).toEqual({ ok: false, missing: true, reason: "no_manifest" });
    writeFileSync(path.join(ROOT, "manifest.json"), "not json");
    expect(await readFixtureTile(HERE, { root: ROOT })).toEqual({ ok: false, missing: true, reason: "no_manifest" });
  });

  it("is missing for a root that does not exist", async () => {
    const r = await readFixtureTile(HERE, { root: path.join(ROOT, "nowhere") });
    expect(r).toEqual({ ok: false, missing: true, reason: "no_manifest" });
  });

  describe("with a manifest", () => {
    beforeAll(() => {
      writeTile(HERE, BYTES);
      writeTile(BAD_SHA, BYTES);
      writeTile(UNLISTED, BYTES);
      writeManifest();
    });

    it("returns the raw bytes of a listed tile whose size and SHA-256 match, with no fetch", async () => {
      const spy = vi.spyOn(globalThis, "fetch");
      try {
        const r = await readFixtureTile(HERE, { root: ROOT });
        expect(r.ok).toBe(true);
        if (r.ok) expect(Buffer.from(r.bytes).equals(BYTES)).toBe(true);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it("is missing (not_listed) for a file on disk that manifest.json does not list", async () => {
      expect(await readFixtureTile(UNLISTED, { root: ROOT })).toEqual({ ok: false, missing: true, reason: "not_listed" });
    });

    it("is missing (no_file) for a listed tile whose file is absent", async () => {
      expect(await readFixtureTile(NO_FILE, { root: ROOT })).toEqual({ ok: false, missing: true, reason: "no_file" });
    });

    it("is missing (mismatch) when the file's SHA-256 differs from the manifest", async () => {
      expect(await readFixtureTile(BAD_SHA, { root: ROOT })).toEqual({ ok: false, missing: true, reason: "mismatch" });
    });

    it("rejects addresses that are not validated Tile_Addresses before touching the disk", async () => {
      const bad: unknown[] = [
        { ...HERE, layer: "../../etc" },
        { ...HERE, layer: "1951/../today" },
        { ...HERE, z: 10 },
        { ...HERE, z: 19 },
        { ...HERE, x: -1 },
        { ...HERE, x: 1.5 },
        { ...HERE, y: Number.NaN },
        { ...HERE, x: "../../x" },
        { ...HERE, x: 0, y: 0 }, // valid integers, but outside the Manhattan_Tile_Bounds
        null,
      ];
      for (const a of bad) {
        expect(await readFixtureTile(a as TileAddress, { root: ROOT })).toEqual({
          ok: false,
          missing: true,
          reason: "bad_address",
        });
      }
    });
  });
});

describe("fixtureTilePath", () => {
  it("resolves to <root>/<layer>/<z>/<x>/<y>.jpg inside the root", () => {
    expect(fixtureTilePath(HERE, ROOT)).toBe(path.join(ROOT, "1951", "16", String(HERE.x), `${HERE.y}.jpg`));
  });

  it("defaults to app/tests/fixtures/map-tiles", () => {
    expect(defaultFixtureTileRoot()).toBe(path.join(process.cwd(), "tests", "fixtures", "map-tiles"));
  });
});

describe("parseFixtureManifest", () => {
  it("keeps only entries with a canonical key, a positive integer size and a 64-hex SHA-256", () => {
    const good = { bytes: 10, sha256: "a".repeat(64) };
    const m = parseFixtureManifest(
      JSON.stringify({
        tiles: {
          "1951/16/1/2": good,
          "1951/016/1/2": good,
          "../16/1/2": good,
          "today/16/1/2": { bytes: 0, sha256: "a".repeat(64) },
          "1924/16/1/2": { bytes: 10, sha256: "A".repeat(64) },
        },
      }),
    );
    expect(m).toEqual({ tiles: { "1951/16/1/2": good } });
    expect(parseFixtureManifest("[]")).toBeNull();
    expect(parseFixtureManifest('{"tiles":[]}')).toBeNull();
  });
});
