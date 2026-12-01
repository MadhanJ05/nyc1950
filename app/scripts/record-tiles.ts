// Tile_Recorder (nyc-map Req 11.4, 11.5, 11.6; design section 3 "Fixture_Tile_Set, Tile_Recorder, Hero_Builder").
//
//   npx tsx app/scripts/record-tiles.ts --dry   the plan only: no network, no key; writes tests/results/tmp/tile-plan.json
//   npx tsx app/scripts/record-tiles.ts         COORDINATOR ONLY (task 4.4): downloads the Fixture_Tile_Set
//
// The plan (Req 11.4) is computed from `lib/map/camera.ts` at both Viewports:
// - `home`: the Home_Camera with the Home padding, for `1951`.
// - `eastVillage`: the Landing_Camera of 74 E 7th St (found; pin from the committed Census geocode cache) and of
//   331 E 6th St (post_1950; pin from the committed Lot_Index centroid), both framing ED 31-533 from the committed
//   outlines; for `1924` and `1951`.
// - `sanJuanHill`: the Map_Exhibition camera on the San Juan Hill Frame_Box (`DEMO_AREAS.sanJuanHill`), and the
//   Landing_Camera of 200 W 63rd St (erased_w63: no position, the candidate outlines of the committed Fixture_Scenario,
//   several districts, so zoom 14 to 16 per design section 5.1); for `1924` and `1951`.
// - `landmarkFixture` (nyc-map task 7.6, Req 11.9): the Landmark_Fixture camera of Stuyvesant Town (`COMPARE_LANDMARK`,
//   named for the Compare_Action removed on 30 Nov 2026; the Landmark_Card screens still open there) at zoom 16, centred
//   on its Point with the `half` padding, for `1951`. Its tiles that
//   no other camera needs are listed separately in the plan's `landmark_fixture` (count and bytes).
// - `screens` (nyc-map task 19.2, Req 35.7): the cameras of three Screenshot_Set entries that no camera above covers, for
//   `1951`: the `map-explore-z16` `east-village` camera of `app/e2e/screens.json`, and the Search landing of
//   the `rate_limited` (105 E 24th St) and `address_not_on_map` (233 E 100th St) Fixture_Scenarios. Those two are resolved
//   here by the real resolver over the committed data and Census geocode cache, with no network (`searchCamera`).
// Each camera contributes the XYZ levels on either side of its fractional zoom (`tileLevelsFor`). No camera asks for the
// `today` aerial any more (nyc-map task 22: the Today view and the Compare_Slider were removed on 30 Nov 2026).
//
// Real mode reads NYC_API_KEY from the environment only and sends it only in the `Ocp-Apim-Subscription-Key` header.
// It downloads every tile into memory first, checks the limits of Req 11.5 (at most 900 tiles and 12 MB), and only then
// writes the raw JPEGs, `manifest.json` (sorted keys, no timestamp) and the CC BY 4.0 `README.md` into an empty output
// directory. Upstream 404 means "no imagery at this address" (Q10, the 1924 layer) and is listed in `missing`. Any other
// failure, or a limit exceeded, exits 1 and writes nothing. The key is never written, logged or put in a message.
// No test runs real mode; the unit tests drive `recordTiles()` with a mocked fetch and a temp directory.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEMO_AREAS,
  districtLabelWidth,
  fitCamera,
  HOME_CAMERA,
  homePadding,
  labelPoint,
  landingCamera,
  LANDING_ZOOM,
  mapPadding,
  tileLevelsFor,
  tilesForCamera,
  VIEWPORTS,
  type Camera,
  type LonLat,
  type LonLatBox,
  type Padding,
  type ViewportClass,
} from "../src/lib/map/camera";
import { surveyMinZoom } from "../src/lib/map/mapOptions";
import { CITY_TILE_BOUNDS } from "../src/lib/tiles/bounds";
import { outsideSurvey } from "../src/lib/tiles/validate";
import { lotEntryFromTuple, lotKey, type LotEntry } from "../src/lib/lot/lotIndex";
import { districtLabelText } from "../src/lib/map/overlay";
import { searchCamera } from "../src/lib/map/searchOnMap";
import { createBlockRuleLoader } from "../src/lib/resolver/blockRule";
import { FileGeocodeCache } from "../src/lib/resolver/cache/file";
import { loadCoverageTable } from "../src/lib/resolver/coverage";
import { getDataset } from "../src/lib/resolver/dataset";
import { resolve, type ResolverDeps } from "../src/lib/resolver/resolve";
import type { ResolveResponse } from "../src/lib/resolver/types";
import { upstreamUrl } from "../src/lib/tiles/tms";
import type { AerialLayer, TileAddress } from "../src/lib/tiles/validate";

// ---------- Limits and estimate ----------

/** Req 11.5. */
export const MAX_TILES = 900;
/** Req 11.5: 12 MB, taken as 12,000,000 bytes (the stricter reading of "MB"). */
export const MAX_BYTES = 12_000_000;
/** Same cap as the Tile_Proxy's upstream body (Req 10.1). */
export const MAX_TILE_BYTES = 1024 * 1024;

/**
 * No raw upstream tile size has been measured (no session may call api.nyc.gov). The typical figure is an assumption
 * for 256 × 256 GeoWebCache JPEGs of aerial photographs; the high figure is the Tone_Map output cap (Req 9.2), used as a
 * pessimistic bound. Real mode checks the real bytes against MAX_BYTES before writing anything.
 */
export const ESTIMATE = {
  typical_bytes_per_tile: 20 * 1024,
  high_bytes_per_tile: 45 * 1024,
  basis:
    "Assumed: no raw upstream tile has been measured. Typical 20 KB per 256 x 256 aerial JPEG; high 45 KB per tile " +
    "(the Tone_Map output cap, Req 9.2). Real mode checks the downloaded bytes against the 12,000,000-byte limit " +
    "before writing anything.",
} as const;

// ---------- Inputs ----------

export type AreaId = "home" | "eastVillage" | "sanJuanHill" | "landmarkFixture" | "screens" | "city";

/**
 * The whole-city camera (nyc-map task 25): the 1951 survey's City_Tile_Bounds centred, at the zoom-out limit of each
 * Viewport. The `map-city` Screenshot_Set entry jumps here (its camera action asks for zoom 8.5; the island stops at
 * `surveyMinZoom`).
 */
export const CITY_CAMERA = Object.freeze({ lon: -73.979506, lat: 40.697142 });

/** The committed positions the plan is computed from (no geocoder call). */
export interface PlanInputs {
  /** 74 E 7th St, from the committed Census geocode cache. */
  pin74E7: LonLat;
  /** 331 E 6th St, from the committed Lot_Index centroid (the post_1950 scenario's geocode is task 12.3). */
  pin331E6: LonLat;
  /** The bbox of ED 31-533 in the committed Manhattan outlines. */
  ed31533: LonLatBox;
  /** The bboxes of the erased_w63 candidates that have a geometry, from the committed Fixture_Scenario. */
  w63Candidates: LonLatBox[];
  /** The Point of `COMPARE_LANDMARK` in the committed Landmark_Fixture. */
  compareLandmark: LonLat;
  /** The erased_w63 District_Labels as the app places them (interior point and ED), for the label fit. */
  w63Labels: { at: LonLat; ed: string }[];
  /** The camera of the `map-explore-z16` `east-village` screen in `app/e2e/screens.json` (task 19.2). */
  exploreEastVillage: Camera;
  /** The resolver's answers for `SCREEN_SCENARIOS`, from the committed data with no network (task 19.2). */
  scenarioResolves: { id: string; response: ResolveResponse }[];
}

/** The Fixture_Scenarios whose Search lands where no other camera of the plan looks (task 19.2). */
export const SCREEN_SCENARIOS = ["rate_limited", "address_not_on_map"] as const;

/** The Landmark of the Landmark_Fixture whose Compare_Action camera the E2E_Suite uses, and that camera's zoom. */
export const COMPARE_LANDMARK = { id: "stuyvesant-town", zoom: 16 } as const;

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export interface InputPaths {
  geocodeCache: string;
  lotIndex: string;
  outlines: string;
  scenarios: string;
  landmarkFixture: string;
  /** The Screenshot_Set (`app/e2e/screens.json`). */
  screens: string;
  /** The repository's `data/` directory, which the resolver reads as it is (outlines under `outlines/`, the rest under `ref/`). */
  dataRoot: string;
}

export const DEFAULT_INPUT_PATHS: InputPaths = {
  geocodeCache: path.join(REPO_ROOT, "tests", "fixtures", "geocode_cache.json"),
  lotIndex: path.join(REPO_ROOT, "data", "ref", "lot_index.json"),
  outlines: path.join(REPO_ROOT, "data", "outlines", "manhattan.geojson"),
  scenarios: path.join(REPO_ROOT, "app", "tests", "fixtures", "ui", "scenarios.json"),
  landmarkFixture: path.join(REPO_ROOT, "app", "tests", "fixtures", "map", "landmarks_fixture.json"),
  screens: path.join(REPO_ROOT, "app", "e2e", "screens.json"),
  dataRoot: path.join(REPO_ROOT, "data"),
};

export const DEFAULT_PLAN_PATH = path.join(REPO_ROOT, "tests", "results", "tmp", "tile-plan.json");
export const DEFAULT_OUT_DIR = path.join(REPO_ROOT, "app", "tests", "fixtures", "map-tiles");

type Json = unknown;
const readJson = (p: string): Json => JSON.parse(readFileSync(p, "utf8"));

/** The bbox of every coordinate of a Polygon or MultiPolygon. */
export function geometryBox(g: { type: string; coordinates: unknown }): LonLatBox {
  const pts: number[][] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v) && typeof v[0] === "number") pts.push(v as number[]);
    else if (Array.isArray(v)) v.forEach(walk);
  };
  walk(g.coordinates);
  if (pts.length === 0) throw new Error("record-tiles: geometry with no coordinate");
  return [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1])),
  ];
}

/**
 * The resolver's answer for each of `SCREEN_SCENARIOS`, as Fixture_Mode gives it: the real resolver over the committed
 * data and the committed Census geocode cache (read only), with a geocoder that is never called.
 */
export async function resolveScreenScenarios(paths: InputPaths = DEFAULT_INPUT_PATHS): Promise<PlanInputs["scenarioResolves"]> {
  const scenarios = readJson(paths.scenarios) as { scenarios: { id: string; address?: string; city?: string }[] };
  const deps: ResolverDeps = {
    dataset: () => getDataset({ dataRoot: paths.dataRoot }),
    coverage: () => loadCoverageTable(path.join(paths.dataRoot, "ref", "coverage.json")),
    blockRule: createBlockRuleLoader({ dataRoot: paths.dataRoot }),
    cache: new FileGeocodeCache({ path: paths.geocodeCache, readOnly: true }),
    fetchGeocode: () => Promise.reject(new Error("record-tiles: the plan makes no geocoder request")),
  };
  const out: PlanInputs["scenarioResolves"] = [];
  for (const id of SCREEN_SCENARIOS) {
    const s = scenarios.scenarios.find((e) => e.id === id);
    if (!s?.address || !s.city) throw new Error(`record-tiles: the ${id} scenario has no address`);
    const response = await resolve({ address: s.address, city: s.city }, deps);
    if (searchCamera(response, VIEWPORTS.desktop) === null) throw new Error(`record-tiles: the ${id} scenario lands nowhere`);
    out.push({ id, response });
  }
  return out;
}

/** The camera of the `map-explore-z16` `east-village` screen (its `camera` action). */
export function exploreCameraOf(screensPath: string): Camera {
  const screens = readJson(screensPath) as { screen: string; state: string; actions?: { do: string; lon?: number; lat?: number; zoom?: number }[] }[];
  const e = screens.find((x) => x.screen === "map-explore-z16" && x.state === "east-village");
  const a = e?.actions?.find((x) => x.do === "camera");
  if (!a || typeof a.lon !== "number" || typeof a.lat !== "number" || typeof a.zoom !== "number") {
    throw new Error("record-tiles: the map-explore-z16 east-village screen has no camera action");
  }
  return { lon: a.lon, lat: a.lat, zoom: a.zoom };
}

/** Reads the committed positions and resolves the screen scenarios offline. Throws naming the missing one. */
export async function loadPlanInputs(paths: InputPaths = DEFAULT_INPUT_PATHS): Promise<PlanInputs> {
  return { ...loadCommittedPositions(paths), exploreEastVillage: exploreCameraOf(paths.screens), scenarioResolves: await resolveScreenScenarios(paths) };
}

function loadCommittedPositions(paths: InputPaths): Omit<PlanInputs, "exploreEastVillage" | "scenarioResolves"> {
  const cache = readJson(paths.geocodeCache) as { entries: Record<string, { matches?: { lat: number; lon: number }[] }> };
  const g = cache.entries["74 E 7TH ST|NEW YORK|NY|"]?.matches?.[0];
  if (!g) throw new Error("record-tiles: 74 E 7th St is not in the committed geocode cache");

  const index = readJson(paths.lotIndex) as Record<string, unknown>;
  const key = lotKey("331", "E 6th St");
  const lot: LotEntry | null = key !== null && Object.hasOwn(index, key) ? lotEntryFromTuple(index[key]) : null;
  if (!lot) throw new Error("record-tiles: 331 E 6th St is not in the committed Lot_Index");

  const outlines = readJson(paths.outlines) as {
    features: { properties: { ed: string }; geometry: { type: string; coordinates: unknown } | null }[];
  };
  const ed = outlines.features.find((f) => f.properties.ed === "31-533" && f.geometry !== null);
  if (!ed?.geometry) throw new Error("record-tiles: ED 31-533 has no committed outline");

  const scenarios = readJson(paths.scenarios) as {
    scenarios: { id: string; resolve?: { candidates?: { ed: string; geometry: { type: string; coordinates: unknown } | null }[] } }[];
  };
  const w63 = scenarios.scenarios.find((s) => s.id === "erased_w63");
  const boxes = (w63?.resolve?.candidates ?? []).flatMap((c) => (c.geometry ? [geometryBox(c.geometry)] : []));
  if (boxes.length === 0) throw new Error("record-tiles: the erased_w63 scenario has no candidate geometry");

  const fixture = readJson(paths.landmarkFixture) as { landmarks: { id: string; geometry: { coordinates: number[] } | null }[] };
  const lm = fixture.landmarks.find((e) => e.id === COMPARE_LANDMARK.id)?.geometry?.coordinates;
  if (!lm) throw new Error(`record-tiles: ${COMPARE_LANDMARK.id} has no Point in the committed Landmark_Fixture`);
  return {
    pin74E7: [g.lon, g.lat],
    pin331E6: [lot.lon, lot.lat],
    ed31533: geometryBox(ed.geometry),
    w63Candidates: boxes,
    compareLandmark: [lm[0], lm[1]],
    w63Labels: (w63?.resolve?.candidates ?? []).flatMap((c) => {
      const ring = c.geometry?.type === "Polygon" ? (c.geometry.coordinates as LonLat[][])[0] : undefined;
      return ring && ring.length >= 4 ? [{ at: labelPoint(ring), ed: c.ed }] : [];
    }),
  };
}

// ---------- Plan ----------

export interface PlannedCamera {
  id: string;
  area: AreaId;
  viewport: ViewportClass;
  layers: AerialLayer[];
  camera: Camera;
  padding: Padding;
  levels: number[];
  /** Distinct XYZ tiles of this camera (per layer). */
  tile_count: number;
}

export interface TilePlan {
  cameras: PlannedCamera[];
  counts: {
    total: number;
    by_layer: Record<string, number>;
    by_layer_zoom: Record<string, Record<string, number>>;
    /** Distinct tiles each area needs; a tile shared by two areas counts in both. */
    by_area: Record<string, number>;
  };
  estimate: {
    basis: string;
    typical_bytes_per_tile: number;
    typical_total_bytes: number;
    high_bytes_per_tile: number;
    high_total_bytes: number;
  };
  limits: { max_tiles: number; max_bytes: number };
  within_limits: { tiles: boolean; typical_bytes: boolean; high_bytes: boolean };
  /** Every Tile_Address of the plan, as `<layer>/<z>/<x>/<y>`, sorted. */
  tiles: string[];
  /** The Landmark_Fixture camera tiles that no other camera of the plan needs (Req 11.9), sorted, with their estimate. */
  landmark_fixture: { tiles: string[]; count: number; typical_bytes: number; high_bytes: number };
  notes: string[];
}

const HOME_LAYERS: AerialLayer[] = ["1951"];
const LANDING_LAYERS: AerialLayer[] = ["1924", "1951"];
/** Several districts: `landingCamera()` picks the largest zoom from 16 down to 14 (design section 5.1). */
const SEVERAL_MAX_ZOOM = 16;

export const tileKey = (a: TileAddress): string => `${a.layer}/${a.z}/${a.x}/${a.y}`;

export function parseTileKey(k: string): TileAddress {
  const m = /^(1951|1924|today)\/(\d+)\/(\d+)\/(\d+)$/.exec(k);
  if (!m) throw new Error(`record-tiles: bad tile key ${JSON.stringify(k)}`);
  return { layer: m[1] as AerialLayer, z: Number(m[2]), x: Number(m[3]), y: Number(m[4]) };
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const VIEWPORT_ORDER: ViewportClass[] = ["mobile", "desktop"];

/** The cameras of Req 11.4, in a fixed order. */
export function planCameras(inputs: PlanInputs): Omit<PlannedCamera, "levels" | "tile_count">[] {
  const out: Omit<PlannedCamera, "levels" | "tile_count">[] = [];
  for (const vc of VIEWPORT_ORDER) {
    const v = VIEWPORTS[vc];
    const half = mapPadding(v, "half");
    out.push({ id: `home-${vc}`, area: "home", viewport: vc, layers: HOME_LAYERS, camera: HOME_CAMERA[vc], padding: homePadding(v) });
    out.push({
      id: `74-e-7th-st-${vc}`,
      area: "eastVillage",
      viewport: vc,
      layers: LANDING_LAYERS,
      camera: landingCamera(inputs.ed31533, inputs.pin74E7, v, half),
      padding: half,
    });
    out.push({
      id: `331-e-6th-st-${vc}`,
      area: "eastVillage",
      viewport: vc,
      layers: LANDING_LAYERS,
      camera: landingCamera(inputs.ed31533, inputs.pin331E6, v, half),
      padding: half,
    });
    out.push({
      id: `san-juan-hill-frame-${vc}`,
      area: "sanJuanHill",
      viewport: vc,
      layers: LANDING_LAYERS,
      camera: fitCamera(DEMO_AREAS.sanJuanHill, v, half),
      padding: half,
    });
    const labels = inputs.w63Labels.map((l) => ({ at: l.at, width: districtLabelWidth(districtLabelText(l.ed, true, v.width)) }));
    const w63 = landingCamera(inputs.w63Candidates, null, v, half, { minZoom: LANDING_ZOOM.severalMin, labels });
    out.push({
      id: `200-w-63rd-st-${vc}`,
      area: "sanJuanHill",
      viewport: vc,
      layers: LANDING_LAYERS,
      camera: { ...w63, zoom: Math.min(w63.zoom, SEVERAL_MAX_ZOOM) },
      padding: half,
    });
    out.push({
      id: `${COMPARE_LANDMARK.id}-compare-${vc}`,
      area: "landmarkFixture",
      viewport: vc,
      layers: HOME_LAYERS,
      camera: { lon: inputs.compareLandmark[0], lat: inputs.compareLandmark[1], zoom: COMPARE_LANDMARK.zoom },
      padding: half,
    });
    // nyc-map task 25: the whole city at the zoom-out limit (the `map-city` screen), Map_Home's `peek` padding.
    out.push({
      id: `city-${vc}`,
      area: "city",
      viewport: vc,
      layers: HOME_LAYERS,
      camera: { ...CITY_CAMERA, zoom: surveyMinZoom("1951", v) },
      padding: mapPadding(v, "peek"),
    });
    // Task 19.2: the screens no camera above covers. The explore camera is a jump on Map_Home, whose padding is the
    // controller's starting sheet (`peek`; the desktop panel padding does not depend on it).
    out.push({
      id: `explore-z16-east-village-${vc}`,
      area: "screens",
      viewport: vc,
      layers: HOME_LAYERS,
      camera: inputs.exploreEastVillage,
      padding: mapPadding(v, "peek"),
    });
    for (const { id, response } of inputs.scenarioResolves) {
      const camera = searchCamera(response, v);
      if (camera === null) continue;
      out.push({ id: `scenario-${id.replace(/_/g, "-")}-${vc}`, area: "screens", viewport: vc, layers: HOME_LAYERS, camera, padding: half });
    }
  }
  return out;
}

/** The Fixture_Tile_Set plan of Req 11.4. Pure given its inputs; deterministic. */
export function buildPlan(inputs: PlanInputs): TilePlan {
  const all = new Set<string>();
  const perArea = new Map<AreaId, Set<string>>();
  const cameras: PlannedCamera[] = planCameras(inputs).map((c) => {
    const levels = tileLevelsFor(c.camera.zoom);
    // The 1951 survey covers the whole city (nyc-map task 25); a 1924 tile off Manhattan is the ink ground with no fixture.
    const xyz = tilesForCamera(c.camera, VIEWPORTS[c.viewport], levels, c.padding, CITY_TILE_BOUNDS);
    const area = perArea.get(c.area) ?? new Set<string>();
    perArea.set(c.area, area);
    for (const layer of c.layers) {
      for (const t of xyz) {
        if (outsideSurvey({ layer, ...t })) continue;
        const k = tileKey({ layer, ...t });
        all.add(k);
        area.add(k);
      }
    }
    return { ...c, levels, tile_count: xyz.length };
  });
  const tiles = [...all].sort(byCodeUnit);
  const by_layer: Record<string, number> = {};
  const by_layer_zoom: Record<string, Record<string, number>> = {};
  for (const k of tiles) {
    const { layer, z } = parseTileKey(k);
    by_layer[layer] = (by_layer[layer] ?? 0) + 1;
    by_layer_zoom[layer] ??= {};
    by_layer_zoom[layer][String(z)] = (by_layer_zoom[layer][String(z)] ?? 0) + 1;
  }
  const by_area: Record<string, number> = {};
  for (const [a, s] of perArea) by_area[a] = s.size;
  const others = new Set<string>();
  for (const [a, set] of perArea) if (a !== "landmarkFixture") for (const k of set) others.add(k);
  const lf = [...(perArea.get("landmarkFixture") ?? [])].filter((k) => !others.has(k)).sort(byCodeUnit);
  const typical = tiles.length * ESTIMATE.typical_bytes_per_tile;
  const high = tiles.length * ESTIMATE.high_bytes_per_tile;
  return {
    cameras,
    counts: { total: tiles.length, by_layer, by_layer_zoom, by_area },
    estimate: {
      basis: ESTIMATE.basis,
      typical_bytes_per_tile: ESTIMATE.typical_bytes_per_tile,
      typical_total_bytes: typical,
      high_bytes_per_tile: ESTIMATE.high_bytes_per_tile,
      high_total_bytes: high,
    },
    limits: { max_tiles: MAX_TILES, max_bytes: MAX_BYTES },
    within_limits: { tiles: tiles.length <= MAX_TILES, typical_bytes: typical <= MAX_BYTES, high_bytes: high <= MAX_BYTES },
    tiles,
    landmark_fixture: {
      tiles: lf,
      count: lf.length,
      typical_bytes: lf.length * ESTIMATE.typical_bytes_per_tile,
      high_bytes: lf.length * ESTIMATE.high_bytes_per_tile,
    },
    notes: [
      "74 E 7th St: pin from the committed Census geocode cache (tests/fixtures/geocode_cache.json).",
      "331 E 6th St: pin from the committed Lot_Index centroid (BBL 1004480040); the post_1950 scenario's geocode is task 12.3.",
      "200 W 63rd St: no lot and no cached geocode; the erased_w63 scenario has no position, so its Landing_Camera frames the " +
        "candidate outlines with no pin, at most zoom 16 (several districts, design section 5.1).",
      "San Juan Hill: the Map_Exhibition's static camera on the Frame_Box (DEMO_AREAS.sanJuanHill), Bottom_Sheet at half below 900 px.",
      "No Pin_Tag box is passed to landingCamera(); a wide Pin_Tag could lower a landing zoom.",
      "Upstream 404 (no imagery, e.g. 1924 at some zooms) is recorded in manifest.json `missing`, not as a tile.",
      "Screens (task 19.2): the map-explore-z16 east-village camera from app/e2e/screens.json, and the Search landings of the " +
        "rate_limited and address_not_on_map scenarios, resolved offline from the committed data and geocode cache.",
    ],
  };
}

// ---------- Deterministic JSON ----------

/** JSON with every object's keys sorted by code unit, 2-space indent, trailing newline. No timestamp anywhere. */
export function stableJson(v: unknown): string {
  const sortDeep = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sortDeep);
    if (x && typeof x === "object") {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(x).sort(byCodeUnit)) o[k] = sortDeep((x as Record<string, unknown>)[k]);
      return o;
    }
    return x;
  };
  return `${JSON.stringify(sortDeep(v), null, 2)}\n`;
}

// ---------- Real mode ----------

export const README_TEXT = `# Fixture_Tile_Set (map tiles)

Raw, unmodified 256 x 256 JPEG tiles from the NYC GeoServer Tile Services (TMS), recorded once by
\`app/scripts/record-tiles.ts\` for the Component_Tests and the E2E_Suite in Fixture_Mode (nyc-map Req 11).

Layout: \`<layer>/<z>/<x>/<y>.jpg\` with XYZ \`y\` counted from the top. Layers: \`1951\` (photo:1951)
and \`1924\` (photo:1924). \`manifest.json\` lists every tile with its byte size and SHA-256,
and under \`missing\` the addresses where the service has no imagery (HTTP 404).

Attribution: aerial imagery © City of New York, licensed under the Creative Commons Attribution 4.0
International licence (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/ .
Source: NYC GeoServer Tile Services, https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/ .
The tiles are unchanged; the app tones them when it serves them.
`;

export interface FetchLike {
  (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect: "error" }): Promise<{
    status: number;
    headers: { get(name: string): string | null };
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
}

export interface RecordDeps {
  fetch: FetchLike;
  /** NYC_API_KEY; used only in the request header. */
  apiKey: string;
  /** The Fixture_Tile_Set directory; must be absent or empty. */
  outDir: string;
  log?: (line: string) => void;
  concurrency?: number;
  timeoutMs?: number;
  /** Attempts per tile for network errors and HTTP 5xx/429. */
  attempts?: number;
  retryDelayMs?: number;
  maxTiles?: number;
  maxBytes?: number;
}

export type RecordResult =
  | { ok: true; written: string[]; tiles: number; missing: string[]; bytes: number }
  | { ok: false; reason: "too_many_tiles" | "too_many_bytes" | "out_dir_not_empty" | "upstream_error"; message: string };

class UpstreamError extends Error {}

const isJpeg = (b: Uint8Array): boolean => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** Removes every occurrence of the key from a line, so no message can carry it. */
function redact(line: string, key: string): string {
  return key.length > 0 ? line.split(key).join("[redacted]") : line;
}

async function fetchTile(a: TileAddress, d: Required<Omit<RecordDeps, "log">>): Promise<Uint8Array | null> {
  const k = tileKey(a);
  for (let attempt = 1; ; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), d.timeoutMs);
    let retry: string;
    try {
      // A redirect would carry the key header to another URL: refuse it, as the Tile_Proxy does.
      const res = await d.fetch(upstreamUrl(a), {
        headers: { "Ocp-Apim-Subscription-Key": d.apiKey },
        signal: ac.signal,
        redirect: "error",
      });
      if (res.status === 404) return null;
      if (res.status === 200) {
        const type = (res.headers.get("content-type") ?? "").toLowerCase();
        const body = new Uint8Array(await res.arrayBuffer());
        if (!type.startsWith("image/jpeg") || !isJpeg(body)) throw new UpstreamError(`${k}: not a JPEG (${type || "no type"})`);
        if (body.byteLength > MAX_TILE_BYTES) throw new UpstreamError(`${k}: over ${MAX_TILE_BYTES} bytes`);
        return body;
      }
      if (res.status !== 429 && res.status < 500) throw new UpstreamError(`${k}: upstream HTTP ${res.status}`);
      retry = `upstream HTTP ${res.status}`;
    } catch (e) {
      if (e instanceof UpstreamError) throw e;
      // Only the error's name: a message could echo request details.
      retry = e instanceof Error ? e.name : "network error";
    } finally {
      clearTimeout(timer);
    }
    if (attempt >= d.attempts) throw new UpstreamError(`${k}: ${retry} after ${attempt} attempts`);
    await new Promise((r) => setTimeout(r, d.retryDelayMs * attempt));
  }
}

/**
 * Downloads `addresses` into memory, checks the limits, then writes the tiles, `manifest.json` and `README.md`.
 * Writes nothing unless every tile succeeded (or was a 404) and both limits hold.
 */
export async function recordTiles(addresses: readonly TileAddress[], deps: RecordDeps): Promise<RecordResult> {
  const d: Required<Omit<RecordDeps, "log">> = {
    concurrency: 4,
    timeoutMs: 15_000,
    attempts: 3,
    retryDelayMs: 1000,
    maxTiles: MAX_TILES,
    maxBytes: MAX_BYTES,
    ...deps,
  };
  const log = (line: string): void => deps.log?.(redact(line, d.apiKey));
  const fail = (reason: Exclude<RecordResult, { ok: true }>["reason"], message: string): RecordResult => {
    const m = redact(message, d.apiKey);
    log(`record-tiles: ${m} Nothing written.`);
    return { ok: false, reason, message: m };
  };

  const keys = [...new Set(addresses.map(tileKey))].sort(byCodeUnit);
  if (keys.length > d.maxTiles) return fail("too_many_tiles", `${keys.length} tiles, over the ${d.maxTiles}-tile limit.`);
  let existing: string[] = [];
  try {
    existing = await readdir(d.outDir);
  } catch {
    existing = [];
  }
  if (existing.length > 0) return fail("out_dir_not_empty", `${d.outDir} is not empty; remove it first.`);

  const got = new Map<string, Uint8Array>();
  const missing: string[] = [];
  let next = 0;
  let done = 0;
  let error: string | null = null;
  const worker = async (): Promise<void> => {
    while (error === null && next < keys.length) {
      const k = keys[next++];
      try {
        const body = await fetchTile(parseTileKey(k), d);
        if (body === null) missing.push(k);
        else got.set(k, body);
      } catch (e) {
        error ??= e instanceof UpstreamError ? e.message : `${k}: unexpected error`;
      }
      done++;
      if (done % 50 === 0) log(`record-tiles: ${done}/${keys.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, d.concurrency) }, worker));
  if (error !== null) return fail("upstream_error", error);

  let bytes = 0;
  for (const b of got.values()) bytes += b.byteLength;
  if (bytes > d.maxBytes) return fail("too_many_bytes", `${bytes} bytes, over the ${d.maxBytes}-byte limit.`);

  const tiles: Record<string, { bytes: number; sha256: string }> = {};
  const written: string[] = [];
  for (const k of [...got.keys()].sort(byCodeUnit)) {
    const body = got.get(k)!;
    const { layer, z, x, y } = parseTileKey(k);
    const file = path.join(d.outDir, layer, String(z), String(x), `${y}.jpg`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
    written.push(file);
    tiles[k] = { bytes: body.byteLength, sha256: createHash("sha256").update(body).digest("hex") };
  }
  await mkdir(d.outDir, { recursive: true });
  const manifest = path.join(d.outDir, "manifest.json");
  await writeFile(manifest, stableJson({ missing: missing.sort(byCodeUnit), tiles }));
  const readme = path.join(d.outDir, "README.md");
  await writeFile(readme, README_TEXT);
  written.push(manifest, readme);
  log(`record-tiles: wrote ${got.size} tiles (${bytes} bytes), ${missing.length} missing (HTTP 404).`);
  return { ok: true, written, tiles: got.size, missing, bytes };
}

// ---------- CLI ----------

export interface MainOptions {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fetch?: FetchLike;
  inputs?: PlanInputs;
  planPath?: string;
  outDir?: string;
  log?: (line: string) => void;
  error?: (line: string) => void;
  recordOptions?: Partial<Omit<RecordDeps, "fetch" | "apiKey" | "outDir" | "log">>;
}

export function summarize(plan: TilePlan): string[] {
  const kb = (n: number): string => `${(n / 1_000_000).toFixed(2)} MB`;
  const lines = [`record-tiles: ${plan.counts.total} tiles (limit ${plan.limits.max_tiles})`];
  for (const [layer, zs] of Object.entries(plan.counts.by_layer_zoom).sort(([a], [b]) => byCodeUnit(a, b))) {
    const detail = Object.entries(zs)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([z, n]) => `z${z} ${n}`)
      .join(", ");
    lines.push(`  ${layer}: ${plan.counts.by_layer[layer]} (${detail})`);
  }
  lines.push(`  by area: ${Object.entries(plan.counts.by_area).map(([a, n]) => `${a} ${n}`).join(", ")}`);
  for (const c of plan.cameras) {
    lines.push(`  ${c.id}: zoom ${c.camera.zoom}, levels ${c.levels.join("/")}, ${c.tile_count} tiles x ${c.layers.join(",")}`);
  }
  lines.push(
    `  landmark_fixture: ${plan.landmark_fixture.count} tiles no other camera needs, ` +
      `${kb(plan.landmark_fixture.typical_bytes)} typical, ${kb(plan.landmark_fixture.high_bytes)} high`,
  );
  lines.push(
    `  estimate: ${kb(plan.estimate.typical_total_bytes)} typical, ${kb(plan.estimate.high_total_bytes)} high ` +
      `(limit ${kb(plan.limits.max_bytes)})`,
  );
  return lines;
}

export async function main(o: MainOptions): Promise<number> {
  const log = o.log ?? ((l: string) => console.log(l));
  const error = o.error ?? ((l: string) => console.error(l));
  const args = [...o.argv];
  const dry = args.includes("--dry");
  const unknown = args.filter((a) => a !== "--dry");
  if (unknown.length > 0) {
    error("usage: record-tiles.ts [--dry]");
    return 1;
  }
  const plan = buildPlan(o.inputs ?? (await loadPlanInputs()));

  if (dry) {
    const planPath = o.planPath ?? DEFAULT_PLAN_PATH;
    mkdirSync(path.dirname(planPath), { recursive: true });
    writeFileSync(planPath, stableJson(plan));
    summarize(plan).forEach((l) => log(l));
    log(`wrote ${path.relative(REPO_ROOT, planPath) || planPath}`);
    if (!plan.within_limits.tiles) {
      error(`record-tiles: the plan has ${plan.counts.total} tiles, over the ${MAX_TILES}-tile limit.`);
      return 1;
    }
    return 0;
  }

  const apiKey = o.env.NYC_API_KEY;
  if (typeof apiKey !== "string" || apiKey.trim() === "") {
    error("record-tiles: NYC_API_KEY is not set in the environment. Nothing written.");
    return 1;
  }
  const result = await recordTiles(
    plan.tiles.map(parseTileKey),
    {
      ...o.recordOptions,
      fetch: o.fetch ?? (globalThis.fetch as unknown as FetchLike),
      apiKey,
      outDir: o.outDir ?? DEFAULT_OUT_DIR,
      log,
    },
  );
  if (!result.ok) {
    error(`record-tiles: failed (${result.reason}).`);
    return 1;
  }
  return 0;
}

// Runs only when this file is the entry point (`tsx scripts/record-tiles.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main({ argv: process.argv.slice(2), env: process.env }).then((code) => {
    process.exitCode = code;
  });
}
