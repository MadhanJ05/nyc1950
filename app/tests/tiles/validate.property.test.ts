// Feature: nyc-map, Property 4: The tile proxy accepts exactly the valid, in-bounds addresses and otherwise makes no upstream request
// Validates: Requirements 8.1, 8.2, 8.3
//
// Subject: `validateTileRequest` (src/lib/tiles/validate.ts), compared with an oracle written here from the
// requirement text, independent of the module: the layer is one of `1951`, `1924`, `today`; z, x and y are
// Canonical_Integers (ASCII digits, no sign, no leading zero except `0`, at most 6 digits); z is 10 to 18; x and y
// are 0 to 2^z - 1; every query key is `v`; and the tile's lon/lat extent overlaps the Manhattan_Tile_Bounds with a
// positive area (edge or corner contact does not count).
//
// Generated tuples mix: valid in-bounds tiles (x/y derived from a random lon/lat strictly inside the bounds at a
// random z), tiles just outside each edge of the bounds, tiles anywhere in the world, non-canonical coordinate
// strings (leading zeros, signs, spaces, decimals, exponents, hex, non-ASCII digits, 7 digits), out-of-range numbers,
// wrong layers (including `__proto__` and other Object.prototype names) and extra or odd query keys. A share of the
// tuples are a clean in-bounds tuple with exactly one defect (layer, spelling, zoom 0-10 or 19-20 at an in-bounds
// point, x/y >= 2^z, a non-`v` key, or a tile 1-3 tiles beyond an edge), so no rule is masked by another. A fixed
// list of hand-picked look-alikes (EXAMPLE_TUPLES) also runs in full on every seed in its own test, because
// fast-check's `examples` option counts toward `numRuns`.
//
// Two halves: the pure validator against the oracle, and the route handler `handleTileRequest`
// (src/lib/tiles/proxy.ts) driven with the same tuples and a fetch spy as `deps.fetch`, which must record zero
// upstream requests (and sharp must not be reached) for every rejected tuple, and exactly one for an accepted
// tuple with a key and Fixture_Mode off. See the section at the end.
//
// Offline: no network (the spy answers every upstream call), no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CITY_TILE_BOUNDS, MANHATTAN_TILE_BOUNDS } from "@/lib/tiles/bounds";
import { handleTileRequest } from "@/lib/tiles/proxy";
import { validateTileRequest } from "@/lib/tiles/validate";

// `toneTile` (the only sharp call of the Tile_Proxy) is wrapped, not replaced, so the route half can see whether
// sharp was reached.
const toneSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tiles/tone", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/tiles/tone")>();
  toneSpy.mockImplementation(real.toneTile);
  return { ...real, toneTile: toneSpy };
});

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
console.info(`Property 4 (validate.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- oracle (independent of validate.ts and bounds.ts' tileExtent/intersectsBounds) ----------

const ORACLE_LAYERS = new Set(["1951", "1924", "today"]);
// The City_Tile_Bounds since 1 Dec 2026 (nyc-map task 25: the 1951 aerial covers the whole city).
const [BW, BS, BE, BN] = CITY_TILE_BOUNDS;

function oracleCanonical(s: string): number | null {
  if (s.length === 0 || s.length > 6) return null;
  for (const ch of s) if (ch < "0" || ch > "9") return null;
  if (s.length > 1 && s[0] === "0") return null;
  return Number(s);
}

/** Latitude of the top edge of XYZ tile row j at zoom z (Web Mercator inverse). */
function rowLat(z: number, j: number): number {
  const mercY = Math.PI * (1 - (2 * j) / 2 ** z);
  return (180 / Math.PI) * Math.atan(Math.sinh(mercY));
}

function oracleInBounds(z: number, x: number, y: number, [bw, bs, be, bn]: readonly number[] = [BW, BS, BE, BN]): boolean {
  const west = (x / 2 ** z) * 360 - 180;
  const east = ((x + 1) / 2 ** z) * 360 - 180;
  const north = rowLat(z, y);
  const south = rowLat(z, y + 1);
  return west < be && east > bw && south < bn && north > bs;
}

/** An accepted 1924 tuple wholly outside the Manhattan_Tile_Bounds: the ink ground, nothing fetched (task 25). */
function oracleOutsideSurvey(t: Tuple): boolean {
  return t.layer === "1924" && !oracleInBounds(Number(t.z), Number(t.x), Number(t.y), MANHATTAN_TILE_BOUNDS);
}

interface Tuple {
  layer: string;
  z: string;
  x: string;
  y: string;
  searchKeys: string[];
}

function oracleAccepts(t: Tuple): boolean {
  if (!ORACLE_LAYERS.has(t.layer)) return false;
  const z = oracleCanonical(t.z);
  const x = oracleCanonical(t.x);
  const y = oracleCanonical(t.y);
  if (z === null || x === null || y === null) return false;
  if (z < 10 || z > 18) return false;
  if (x > 2 ** z - 1 || y > 2 ** z - 1) return false;
  if (t.searchKeys.some((k) => k !== "v")) return false;
  return oracleInBounds(z, x, y);
}

// ---------- generators ----------

/** The XYZ tile containing (lon, lat) at zoom z. */
function tileAt(z: number, lon: number, lat: number): { x: number; y: number } {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return { x: Math.min(Math.max(x, 0), n - 1), y: Math.min(Math.max(y, 0), n - 1) };
}

const zoomArb = fc.integer({ min: 10, max: 18 });
/** A fraction strictly inside (0, 1). */
const fracArb = fc.double({ min: 0.001, max: 0.999, noNaN: true });

/** A tile containing a point strictly inside the bounds: always in bounds. */
const inBoundsTileArb = fc
  .tuple(zoomArb, fracArb, fracArb)
  .map(([z, fx, fy]) => ({ z, ...tileAt(z, BW + fx * (BE - BW), BS + fy * (BN - BS)) }));

/** Tiles around an edge of the bounds: the tile on the edge shifted by -2..2 outward or inward. */
const edgeTileArb = fc
  .tuple(zoomArb, fracArb, fc.constantFrom("w", "e", "s", "n"), fc.integer({ min: -2, max: 2 }))
  .map(([z, f, side, d]) => {
    const lon = side === "w" ? BW : side === "e" ? BE : BW + f * (BE - BW);
    const lat = side === "s" ? BS : side === "n" ? BN : BS + f * (BN - BS);
    const t = tileAt(z, lon, lat);
    const max = 2 ** z - 1;
    const clamp = (v: number) => Math.min(Math.max(v, 0), max);
    if (side === "w" || side === "e") return { z, x: clamp(t.x + d), y: t.y };
    return { z, x: t.x, y: clamp(t.y + d) };
  });

/** Any tile in the world at a proxied zoom: nearly always out of bounds. */
const worldTileArb = zoomArb.chain((z) =>
  fc.record({ z: fc.constant(z), x: fc.integer({ min: 0, max: 2 ** z - 1 }), y: fc.integer({ min: 0, max: 2 ** z - 1 }) }),
);

const tileArb = fc.oneof(
  { weight: 3, arbitrary: inBoundsTileArb },
  { weight: 2, arbitrary: edgeTileArb },
  { weight: 1, arbitrary: worldTileArb },
);

const goodLayerArb = fc.constantFrom("1951", "1924", "today");
const badLayerArb = fc.oneof(
  fc.constantFrom(
    "__proto__",
    "constructor",
    "toString",
    "hasOwnProperty",
    "valueOf",
    "1950",
    "1940",
    "TODAY",
    "Today",
    "today ",
    " 1951",
    "",
    "1951/../x",
    "aerials/1951",
    "length",
    "0",
  ),
  fc.string({ maxLength: 8 }),
);

/** Non-canonical spellings of a valid integer n. */
function badSpellings(n: number): fc.Arbitrary<string> {
  return fc.constantFrom(
    `0${n}`,
    `00${n}`,
    `+${n}`,
    `-${n}`,
    ` ${n}`,
    `${n} `,
    `${n}.0`,
    `${n}.`,
    `${n}e0`,
    `0x${n.toString(16)}`,
    `${n}\n`,
    String(n).replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d))), // Arabic-Indic digits
    String(n).replace(/[0-9]/g, (d) => String.fromCharCode(0xff10 + Number(d))), // full-width digits
    "",
    "1234567",
    "0000000",
    "NaN",
    "Infinity",
  );
}

/** A coordinate string: usually canonical, sometimes a bad spelling, sometimes an out-of-range number. */
function coordArb(n: number, outOfRange: fc.Arbitrary<number>): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 6, arbitrary: fc.constant(String(n)) },
    { weight: 1, arbitrary: badSpellings(n) },
    { weight: 1, arbitrary: outOfRange.map(String) },
    { weight: 1, arbitrary: fc.string({ maxLength: 7 }) },
  );
}

const badKeyArb = fc.oneof(
  fc.constantFrom("V", "v ", " v", "vv", "x", "z", "layer", "key", "__proto__", "constructor", "", "v[]", "Ocp-Apim-Subscription-Key"),
  fc.string({ maxLength: 6 }),
);
const searchKeysArb = fc.oneof(
  { weight: 4, arbitrary: fc.array(fc.constant("v"), { maxLength: 3 }) },
  { weight: 1, arbitrary: fc.array(fc.oneof(fc.constant("v"), badKeyArb), { minLength: 1, maxLength: 4 }) },
);

/** A tuple built from a clean tile: each field kept clean most of the time, so fully valid tuples are common. */
const mixedTupleArb: fc.Arbitrary<Tuple> = tileArb.chain(({ z, x, y }) =>
  fc.record({
    layer: fc.oneof({ weight: 5, arbitrary: goodLayerArb }, { weight: 1, arbitrary: badLayerArb }),
    z: coordArb(z, fc.constantFrom(0, 10, 19, 20, 999999)),
    x: coordArb(x, fc.integer({ min: 2 ** z, max: 999999 })),
    y: coordArb(y, fc.integer({ min: 2 ** z, max: 999999 })),
    searchKeys: searchKeysArb,
  }),
);

/** A fully valid, in-bounds tuple. */
const cleanTupleArb: fc.Arbitrary<Tuple> = fc.record({
  layer: goodLayerArb,
  tile: inBoundsTileArb,
  searchKeys: fc.array(fc.constant("v"), { maxLength: 2 }),
}).map(({ layer, tile, searchKeys }) => ({ layer, z: String(tile.z), x: String(tile.x), y: String(tile.y), searchKeys }));

/** Raw strings everywhere: z, x and y as arbitrary short strings (mostly rejected). */
const rawTupleArb: fc.Arbitrary<Tuple> = fc.record({
  layer: fc.oneof(goodLayerArb, badLayerArb),
  z: fc.oneof(fc.integer({ min: 0, max: 30 }).map(String), fc.string({ maxLength: 4 })),
  x: fc.oneof(fc.integer({ min: 0, max: 300000 }).map(String), fc.string({ maxLength: 7 })),
  y: fc.oneof(fc.integer({ min: 0, max: 300000 }).map(String), fc.string({ maxLength: 7 })),
  searchKeys: searchKeysArb,
});

/** A tile holding a point strictly inside the bounds at zoom z (any z, not only the proxied range). */
const inBoundsAt = (z: number) =>
  fc.tuple(fracArb, fracArb).map(([fx, fy]) => tileAt(z, BW + fx * (BE - BW), BS + fy * (BN - BS)));

/**
 * A clean, in-bounds tuple with exactly one defect, so each rejection rule is exercised on its own and cannot be
 * masked by another (for example a z of 19 whose tile is still inside Manhattan, or a lone `V` key).
 */
const oneDefectTupleArb: fc.Arbitrary<Tuple> = fc
  .tuple(cleanTupleArb, fc.constantFrom("layer", "spelling", "zoom", "range", "key", "bounds"))
  .chain(([t, defect]): fc.Arbitrary<Tuple> => {
    const z = Number(t.z);
    switch (defect) {
      case "layer":
        return badLayerArb.filter((l) => !ORACLE_LAYERS.has(l)).map((layer) => ({ ...t, layer }));
      case "spelling":
        return (fc.constantFrom("z", "x", "y") as fc.Arbitrary<"z" | "x" | "y">).chain((k) =>
          badSpellings(Number(t[k])).map((s) => ({ ...t, [k]: s })),
        );
      case "zoom":
        return fc
          .constantFrom(0, 9, 10, 19, 20)
          .chain((bz) => inBoundsAt(bz).map(({ x, y }) => ({ ...t, z: String(bz), x: String(x), y: String(y) })));
      case "range":
        return fc
          .tuple(fc.boolean(), fc.integer({ min: 2 ** z, max: 999999 }))
          .map(([onX, v]) => (onX ? { ...t, x: String(v) } : { ...t, y: String(v) }));
      case "key":
        return fc
          .tuple(badKeyArb.filter((k) => k !== "v"), fc.nat({ max: 3 }))
          .map(([k, at]) => {
            const keys = [...t.searchKeys];
            keys.splice(Math.min(at, keys.length), 0, k);
            return { ...t, searchKeys: keys };
          });
      default:
        // A tile 1 to 3 tiles beyond one edge of the bounds: out of bounds, every other field valid.
        return fc.tuple(fc.constantFrom("w", "e", "s", "n"), fc.integer({ min: 1, max: 3 }), fracArb).map(([side, d, f]) => {
          const lon = side === "w" ? BW : side === "e" ? BE : BW + f * (BE - BW);
          const lat = side === "s" ? BS : side === "n" ? BN : BS + f * (BN - BS);
          const e = tileAt(z, lon, lat);
          const x = side === "w" ? e.x - d : side === "e" ? e.x + d : e.x;
          const y = side === "n" ? e.y - d : side === "s" ? e.y + d : e.y;
          return { ...t, x: String(x), y: String(y) };
        });
    }
  });

const tupleArb = fc.oneof(
  { weight: 2, arbitrary: cleanTupleArb },
  { weight: 4, arbitrary: oneDefectTupleArb },
  { weight: 3, arbitrary: mixedTupleArb },
  { weight: 1, arbitrary: rawTupleArb },
);

/**
 * Hand-picked tuples that run on every seed in addition to the random ones: one valid in-bounds tile (z16, the tile
 * holding 74 E 7th St) and one tuple per look-alike class, each with a single defect.
 */
const BASE: Tuple = { layer: "1951", z: "16", x: "19299", y: "24636", searchKeys: [] };
const EXAMPLE_TUPLES: Tuple[] = [
  BASE,
  { ...BASE, layer: "today" },
  { ...BASE, searchKeys: ["v"] },
  { ...BASE, searchKeys: ["v", "v"] },
  ...["1950", "TODAY", " 1951", "1951 ", "", "__proto__", "constructor", "photo:1951"].map((layer) => ({ ...BASE, layer })),
  ...(["z", "x", "y"] as const).flatMap((k) =>
    ["0" + BASE[k], "+" + BASE[k], " " + BASE[k], BASE[k] + ".0", BASE[k] + "e0", "", "\u0661\u0666", "\uff11\uff16"].map(
      (s) => ({ ...BASE, [k]: s }),
    ),
  ),
  { ...BASE, z: "9", x: "150", y: "192" },
  { ...BASE, z: "19", x: "154394", y: "197088" },
  { ...BASE, x: "65536" },
  { ...BASE, y: "65536" },
  ...[["V"], ["v", "x"], ["v "], [""], ["__proto__"], ["v", "V"]].map((searchKeys) => ({ ...BASE, searchKeys })),
  { ...BASE, x: "19100" }, // west of the bounds
  { ...BASE, y: "24300" }, // north of the bounds
];

// ---------- property ----------

/** The pure-half check of one tuple; returns whether the validator accepted it. */
function checkValidator(t: Tuple): boolean {
  const want = oracleAccepts(t);
  const got = validateTileRequest({ ...t, searchKeys: [...t.searchKeys] });
  expect(got.ok).toBe(want);
  if (got.ok) {
    expect(got.addr).toEqual({ layer: t.layer, z: Number(t.z), x: Number(t.x), y: Number(t.y) });
  } else {
    expect(got.http).toBe(404);
    expect(["bad_layer", "bad_coord", "bad_query", "out_of_bounds"]).toContain(got.reason);
  }
  return got.ok;
}

describe("Property 4: the tile proxy accepts exactly the valid, in-bounds addresses", () => {
  it("validateTileRequest returns ok if and only if the oracle accepts the tuple", () => {
    let accepted = 0;
    let rejected = 0;
    fc.assert(
      fc.property(tupleArb, (t) => {
        if (checkValidator(t)) accepted++;
        else rejected++;
      }),
      { numRuns: RUNS, seed: SEED },
    );
    // The mix must exercise both sides of the "if and only if".
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });

  // fast-check counts `examples` toward `numRuns`, so the hand-picked tuples run here, every time, in full.
  it("validateTileRequest agrees with the oracle on every hand-picked look-alike tuple", () => {
    const accepted = EXAMPLE_TUPLES.filter((t) => checkValidator(t));
    expect(accepted.length).toBe(4);
  });
});

// ---------- route-level half (task 3.11's handler) ----------
//
// `handleTileRequest` is driven with the same `tupleArb`: the path params are the tuple's layer, z, x and y, and
// the Request URL carries one query pair per generated key. The upstream is a spy passed as `deps.fetch` (the NYC
// guard blocks the global fetch to api.nyc.gov) that answers HTTP 404, so an accepted tuple ends in a
// Fallback_Tile without decoding anything and the usual run count stays cheap. `toneTile` is wrapped (above) to
// observe whether sharp was reached.
//
// The environment is generated too: a fake key with Fixture_Mode off (the normal case), a fake key with Fixture_Mode
// refused (READER_FIXTURES=1 in production: validation runs first, so a rejected tuple is still 404, design
// section 2), or no key at all. Fixture_Mode `on` is not generated: it reads the Fixture_Tile_Set from disk and is
// covered by task 3.13.

type EnvCase = "key" | "refused" | "nokey";

const envCaseArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant<EnvCase>("key") },
  { weight: 1, arbitrary: fc.constant<EnvCase>("refused") },
  { weight: 1, arbitrary: fc.constant<EnvCase>("nokey") },
);
const fakeKeyArb = fc
  .uint8Array({ minLength: 8, maxLength: 16 })
  .map((b) => `fake-nyc-key-${Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("")}`);

function envFor(c: EnvCase, key: string): Record<string, string> {
  if (c === "key") return { NYC_API_KEY: key };
  if (c === "refused") return { NYC_API_KEY: key, READER_FIXTURES: "1", VERCEL_ENV: "production" };
  return {};
}

function requestFor(t: Tuple, method: string): Request {
  const query = new URLSearchParams(t.searchKeys.map((k, i) => [k, String(i)])).toString();
  const path = [t.layer, t.z, t.x, t.y].map(encodeURIComponent).join("/");
  return new Request(`http://localhost/api/tiles/${path}${query === "" ? "" : `?${query}`}`, { method });
}

/** The route-half check of one tuple; returns whether the handler treated it as accepted. */
async function checkHandler(t: Tuple, envCase: EnvCase, key: string, method: string): Promise<boolean> {
  toneSpy.mockClear();
  const req = requestFor(t, method);
  // The keys the handler will see are the generated ones (no loss in the URL encoding).
  expect([...new URL(req.url).searchParams.keys()]).toEqual(t.searchKeys);

  const spy = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
  const res = await handleTileRequest(req, { layer: t.layer, z: t.z, x: t.x, y: t.y }, {
    env: envFor(envCase, key),
    fetch: spy,
  });

  expect(toneSpy).not.toHaveBeenCalled();
  if (!oracleAccepts(t)) {
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(spy).toHaveBeenCalledTimes(0);
    return false;
  }
  if (envCase === "refused") {
    expect(res.status).toBe(503);
    expect(spy).toHaveBeenCalledTimes(0);
  } else if (oracleOutsideSurvey(t)) {
    // nyc-map task 25: the 1924 survey is drawn for Manhattan only; off it, the ink ground with no upstream request.
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-tile-fallback")).toBeNull();
    expect(spy).toHaveBeenCalledTimes(0);
  } else if (envCase === "nokey") {
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tile-fallback")).toBe("1");
    expect(spy).toHaveBeenCalledTimes(0);
  } else {
    // Req 8.1: an accepted tuple is answered with a tile (here the Fallback_Tile for an upstream 404)
    // after exactly one upstream request, to the URL built from the validated integers.
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tile-fallback")).toBe("1");
    expect(spy).toHaveBeenCalledTimes(1);
    const z = Number(t.z);
    const yTms = 2 ** z - 1 - Number(t.y);
    expect(String(spy.mock.calls[0][0])).toMatch(
      new RegExp(`^https://api\\.nyc\\.gov/geoserver/gwc/service/tms/1\\.0\\.0/[^?#]+/${z}/${Number(t.x)}/${yTms}\\.[a-z]+$`),
    );
  }
  return true;
}

describe("Property 4: rejected tuples make no upstream request (route handler)", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    toneSpy.mockClear();
  });

  it("handleTileRequest answers 404 not_found with zero upstream calls exactly for the tuples the oracle rejects", async () => {
    let accepted = 0;
    let rejected = 0;
    await fc.assert(
      fc.asyncProperty(tupleArb, envCaseArb, fakeKeyArb, fc.constantFrom("GET", "HEAD"), async (t, envCase, key, method) => {
        if (await checkHandler(t, envCase, key, method)) accepted++;
        else rejected++;
      }),
      { numRuns: RUNS, seed: SEED },
    );
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });

  it("handleTileRequest makes zero upstream calls for every hand-picked rejected tuple, in every environment", async () => {
    const envs: EnvCase[] = ["key", "refused", "nokey"];
    let accepted = 0;
    for (const [i, t] of EXAMPLE_TUPLES.entries()) {
      for (const envCase of envs) {
        if (await checkHandler(t, envCase, `fake-nyc-key-ex${i}`, i % 2 ? "HEAD" : "GET")) accepted++;
      }
    }
    expect(accepted).toBe(4 * envs.length);
  });
});

describe("Property 4 route half: the sharp observer works", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    toneSpy.mockClear();
  });

  it("the toneTile wrapper sees sharp being reached, so the 'not reached' check above can fail", async () => {
    const sharp = (await import("sharp")).default;
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 90, g: 90, b: 90 } } })
      .jpeg()
      .toBuffer();
    const spy = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(jpeg), { status: 200 }));
    // The z16 tile holding 74 E 7th St, inside the Manhattan_Tile_Bounds.
    const t: Tuple = { layer: "1951", z: "16", x: "19299", y: "24636", searchKeys: [] };
    expect(oracleAccepts(t)).toBe(true);
    const res = await handleTileRequest(requestFor(t, "GET"), t, { env: { NYC_API_KEY: "fake-nyc-key-0" }, fetch: spy });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tile-fallback")).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(toneSpy).toHaveBeenCalledTimes(1);
  });
});
