// Feature: nyc-map, Property 5: TMS conversion is an involution and the upstream URL carries only validated integers
// Validates: Requirements 8.4
//
// Subjects: `tmsY` and `upstreamUrl` (src/lib/tiles/tms.ts), fed from `validateTileRequest` (src/lib/tiles/validate.ts).
//
//   5a  for every z in the Proxied_Zoom_Range (11 to 18) and y in 0 to 2^z - 1, `tmsY(z, tmsY(z, y)) === y`,
//       and `tmsY(z, y)` stays in 0 to 2^z - 1.
//   5b  for every Tile_Address accepted by `validateTileRequest` (generated as the canonical decimal strings of
//       tiles inside the Manhattan_Tile_Bounds, with optional `v` query keys), `upstreamUrl` is exactly
//       UPSTREAM_ROOT + UPSTREAM_LAYER[layer] + UPSTREAM_GRID_FORMAT + `/${z}/${x}/${tmsY(z, y)}.jpeg`; it parses as
//       an https URL on api.nyc.gov with no userinfo, query or fragment, and the path after the layer segment is
//       only decimal integers equal to the validated z, x and y_tms.
//
// Offline and pure: the URL is only built as a string and parsed; nothing is fetched and no key is read.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { tmsY, UPSTREAM_GRID_FORMAT, UPSTREAM_LAYER, UPSTREAM_ROOT, upstreamUrl } from "@/lib/tiles/tms";
import { AERIAL_LAYERS, MANHATTAN_TILE_BOUNDS, PROXIED_ZOOM, validateTileRequest } from "@/lib/tiles/validate";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 5 (tms.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

const zoomArb = fc.integer({ min: PROXIED_ZOOM.min, max: PROXIED_ZOOM.max });

/** XYZ tile column and row (y from the top) holding a lon/lat point at zoom z. */
function tileOf(z: number, lon: number, lat: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return { x, y };
}

/** A tile inside the Manhattan_Tile_Bounds: its column and row lie between those of the bounds' corners. */
const inBoundsTileArb = zoomArb.chain((z) => {
  const [w, s, e, n] = MANHATTAN_TILE_BOUNDS;
  const nw = tileOf(z, w, n);
  const se = tileOf(z, e, s);
  return fc.record({
    layer: fc.constantFrom(...AERIAL_LAYERS),
    z: fc.constant(z),
    x: fc.integer({ min: nw.x, max: se.x }),
    y: fc.integer({ min: nw.y, max: se.y }),
    searchKeys: fc.array(fc.constant("v"), { maxLength: 2 }),
  });
});

const DECIMAL = /^(0|[1-9][0-9]*)$/;

// ---------- properties ----------

describe("Property 5: TMS conversion and the upstream URL", () => {
  it("5a: tmsY is an involution on 0 to 2^z - 1", () => {
    fc.assert(
      fc.property(
        zoomArb.chain((z) => fc.tuple(fc.constant(z), fc.integer({ min: 0, max: 2 ** z - 1 }))),
        ([z, y]) => {
          const t = tmsY(z, y);
          expect(Number.isSafeInteger(t)).toBe(true);
          expect(t).toBeGreaterThanOrEqual(0);
          expect(t).toBeLessThanOrEqual(2 ** z - 1);
          expect(tmsY(z, t)).toBe(y);
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("5b: the upstream URL of a validated Tile_Address holds only the root, the layer and the validated integers", () => {
    fc.assert(
      fc.property(inBoundsTileArb, (t) => {
        const v = validateTileRequest({
          layer: t.layer,
          z: String(t.z),
          x: String(t.x),
          y: String(t.y),
          searchKeys: t.searchKeys,
        });
        expect(v.ok).toBe(true);
        if (!v.ok) return;
        const { addr } = v;
        expect(addr).toEqual({ layer: t.layer, z: t.z, x: t.x, y: t.y });

        const yTms = tmsY(addr.z, addr.y);
        const url = upstreamUrl(addr);
        expect(url).toBe(
          `${UPSTREAM_ROOT}${UPSTREAM_LAYER[addr.layer]}${UPSTREAM_GRID_FORMAT}/${addr.z}/${addr.x}/${yTms}.jpeg`,
        );

        const u = new URL(url);
        expect(u.protocol).toBe("https:");
        expect(u.host).toBe("api.nyc.gov");
        expect(u.username).toBe("");
        expect(u.password).toBe("");
        expect(u.search).toBe("");
        expect(u.hash).toBe("");
        expect(url).not.toMatch(/[?#]/);
        expect(url.toLowerCase()).not.toContain("key");
        expect(url.toLowerCase()).not.toContain("subscription");

        const prefix = `${new URL(UPSTREAM_ROOT).pathname}${UPSTREAM_LAYER[addr.layer]}${UPSTREAM_GRID_FORMAT}/`;
        expect(u.pathname.startsWith(prefix)).toBe(true);
        const rest = u.pathname.slice(prefix.length);
        expect(rest.endsWith(".jpeg")).toBe(true);
        const parts = rest.slice(0, -".jpeg".length).split("/");
        expect(parts).toHaveLength(3);
        for (const p of parts) expect(p).toMatch(DECIMAL);
        expect(parts.map(Number)).toEqual([addr.z, addr.x, yTms]);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
