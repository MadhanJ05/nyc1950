// Shoreline_Tile_Set recorder (nyc-map task 6B.1; Req 59.1; design 24.1). COORDINATOR STEP, approved by the owner on
// 26 Nov 2026 ("yes record the piers"): about 350 free NYC aerial tiles with the NYC key, server side only.
//
//   npx tsx app/scripts/record-shoreline.ts --dry   the plan only: no network, no key
//   npx tsx app/scripts/record-shoreline.ts         with the NYC key in the environment (never on the command line)
//
// The plan: every zoom 15 tile of the `1951` layer inside the Manhattan_Tile_Bounds whose water coverage (the committed
// Colour_Mask_Data, lib/tiles/masks.ts) is neither none nor all, so it holds a shoreline, plus every all-water tile next
// to one, where 1950 piers reached out over what is open water today. It reuses the Tile_Recorder's `recordTiles`
// (the key only in the request header, redirects refused, nothing written unless every tile succeeded) and writes the
// raw tiles and a manifest of their SHA-256 hashes to `data/shoreline-tiles/` (gitignored; the manifest is committed).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MANHATTAN_TILE_BOUNDS } from "../src/lib/tiles/bounds";
import { classMasks, loadColourMasks } from "../src/lib/tiles/masks";
import type { TileAddress } from "../src/lib/tiles/validate";
import { recordTiles, type FetchLike } from "./record-tiles";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
export const SHORELINE_OUT_DIR = path.join(REPO, "data", "shoreline-tiles");
export const SHORELINE_Z = 15;
export const SHORELINE_MAX_TILES = 700;
export const SHORELINE_MAX_BYTES = 25_000_000;

function tileOf(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const phi = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * n)];
}

/** The plan: sorted zoom 15 `1951` tile addresses. */
export function shorelinePlan(masksFile = path.join(REPO, "data", "ref", "colour_masks.json")): TileAddress[] {
  const index = loadColourMasks(masksFile);
  const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;
  const [x0, y1] = tileOf(w, s, SHORELINE_Z);
  const [x1, y0] = tileOf(e, n, SHORELINE_Z);
  const cover = new Map<string, number>();
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const m = classMasks(index, SHORELINE_Z, x, y).water;
      let sum = 0;
      for (const v of m) sum += v;
      cover.set(`${x}/${y}`, sum / (255 * m.length));
    }
  }
  const pick = new Set<string>();
  for (const [k, c] of cover) {
    if (c <= 0.005 || c >= 0.995) continue;
    pick.add(k);
    const [x, y] = k.split("/").map(Number);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const nk = `${x + dx}/${y + dy}`;
        if ((cover.get(nk) ?? 0) >= 0.995) pick.add(nk);
      }
  }
  return [...pick]
    .map((k) => k.split("/").map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .map(([x, y]) => ({ layer: "1951" as const, z: SHORELINE_Z, x, y }));
}

async function main(argv: string[]): Promise<number> {
  const plan = shorelinePlan();
  console.log(`record-shoreline: ${plan.length} tiles of 1951 at zoom ${SHORELINE_Z} (limit ${SHORELINE_MAX_TILES})`);
  if (argv.includes("--dry")) return 0;
  const apiKey = process.env.NYC_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    console.error("record-shoreline: NYC_API_KEY is not set in the environment. Nothing written.");
    return 1;
  }
  const r = await recordTiles(plan, {
    fetch: globalThis.fetch as unknown as FetchLike,
    apiKey,
    outDir: SHORELINE_OUT_DIR,
    maxTiles: SHORELINE_MAX_TILES,
    maxBytes: SHORELINE_MAX_BYTES,
    log: (l) => console.log(l),
  });
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
