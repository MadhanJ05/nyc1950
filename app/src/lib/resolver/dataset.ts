// Outline_Dataset loader and index.
// Spec: .kiro/specs/district-resolver/design.md sections 3.5, 3.9 and "Data Models"
// (requirements 9.8, 9.10, 19.3, 19.10).
//
// - Loads data/outlines/{manhattan,boston}.geojson once per loader (instance).
// - Supports schema_version [1]; any other or missing version throws DatasetError.
// - Builds, per city, a Flatbush index of the bounding boxes of non-null Outlines,
//   each expanded by 60 m, the union bbox of those Outlines, and the `sides` index
//   (Street_Key string -> ED ids, unresolved Features included).
// - A failed load is not cached: the next call retries.
import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import Flatbush from "flatbush";
import { format, normalize } from "./streetKey";
import type { Candidate, CoveredCity, QualityFlag, ReasonCode } from "./types";

export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [1];
export const INDEX_EXPAND_M = 60;
export const CITIES: readonly CoveredCity[] = ["manhattan", "boston"];

const M_PER_DEG_LAT = 111_320;
const QUALITIES: readonly QualityFlag[] = ["exact", "approximate", "unresolved"];

/** [minLon, minLat, maxLon, maxLat] */
export type Bbox = readonly [number, number, number, number];
export type PolygonGeometry = NonNullable<Candidate["geometry"]>;

export interface HouseNumberRange {
  street: string;
  low: number;
  high: number;
}

export interface Outline {
  ed: string;
  city: CoveredCity;
  quality: QualityFlag;
  reason: ReasonCode | null;
  sides: string[];
  house_number_ranges: HouseNumberRange[];
  notes: string[];
  /** null iff quality is "unresolved" */
  geometry: PolygonGeometry | null;
  /** Tight bbox of the geometry (not expanded); null iff geometry is null */
  bbox: Bbox | null;
}

export interface CityDataset {
  city: CoveredCity;
  /** Every Feature of the file, ED-ordered (unresolved ones included). */
  outlines: readonly Outline[];
  /** Non-null Outlines only, ED-ordered. This is what the index holds. */
  indexed: readonly Outline[];
  byEd: ReadonlyMap<string, Outline>;
  /** Union bbox of the non-null Outlines; null when there are none. */
  bbox: Bbox | null;
  /** Street_Key string (format(normalize(side))) -> ED ids in ED order. */
  sides: ReadonlyMap<string, readonly string[]>;
  /** Non-null Outlines whose 60 m-expanded bbox intersects the box, in ED order. */
  outlinesInBox(minLon: number, minLat: number, maxLon: number, maxLat: number): Outline[];
}

export interface Dataset {
  cities: Readonly<Record<CoveredCity, CityDataset>>;
}

export class DatasetError extends Error {
  readonly file: string;
  /** The offending schema_version as found in the file; undefined when it was missing or not the problem. */
  readonly version?: unknown;
  constructor(file: string, message: string, options?: { version?: unknown; cause?: unknown }) {
    super(`Outline_Dataset ${file}: ${message}`, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "DatasetError";
    this.file = file;
    if (options && "version" in options) this.version = options.version;
  }
}

export type ReadText = (filePath: string) => Promise<string>;

export interface DatasetOptions {
  /** Directory holding the files, flat or with an `outlines/` subfolder. Default: <cwd>/data. */
  dataRoot?: string;
  /** Injectable for tests (read counter, failures). Default: fs.readFile utf-8. */
  readText?: ReadText;
}

/** Street_Key string for a side name, or null when the name is invalid. */
export function streetKeyString(name: string): string | null {
  const k = normalize(name);
  return k === null ? null : format(k);
}

/** ED ordering: (int(prefix), int(number), rest by code point), as the builder sorts Features. */
export function compareEd(a: string, b: string): number {
  const pa = edParts(a);
  const pb = edParts(b);
  return pa[0] - pb[0] || pa[1] - pb[1] || (pa[2] < pb[2] ? -1 : pa[2] > pb[2] ? 1 : 0) || (a < b ? -1 : a > b ? 1 : 0);
}

function edParts(ed: string): [number, number, string] {
  const m = /^(\d+)-(\d+)(.*)$/s.exec(ed);
  return m ? [Number(m[1]), Number(m[2]), m[3]] : [Infinity, Infinity, ed];
}

const defaultReadText: ReadText = (p) => fsReadFile(p, "utf-8");

function fileName(city: CoveredCity): string {
  return `${city}.geojson`;
}

async function readCityFile(city: CoveredCity, root: string, readText: ReadText): Promise<string> {
  const name = fileName(city);
  const tried = [path.join(root, name), path.join(root, "outlines", name)];
  let lastErr: unknown;
  for (const p of tried) {
    try {
      return await readText(p);
    } catch (err) {
      lastErr = err;
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw new DatasetError(name, `cannot read ${p}: ${(err as Error)?.message ?? String(err)}`, { cause: err });
      }
    }
  }
  throw new DatasetError(name, `file not found (looked in ${tried.join(", ")})`, { cause: lastErr });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseRing(file: string, ed: string, geometry: unknown): { geometry: PolygonGeometry; bbox: Bbox } {
  const bad = (why: string): never => {
    throw new DatasetError(file, `Feature ${ed}: ${why}`);
  };
  if (!isRecord(geometry) || geometry.type !== "Polygon" || !Array.isArray(geometry.coordinates)) {
    return bad("geometry must be a Polygon");
  }
  const rings = geometry.coordinates as unknown[];
  const ring = rings[0];
  if (!Array.isArray(ring) || ring.length < 4) return bad("polygon needs an outer ring of at least 4 positions");
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pos of ring) {
    if (!Array.isArray(pos) || pos.length < 2 || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) {
      return bad("ring position is not a finite [lon, lat]");
    }
    const [x, y] = pos as number[];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { geometry: geometry as unknown as PolygonGeometry, bbox: [minX, minY, maxX, maxY] };
}

function parseFeature(file: string, city: CoveredCity, f: unknown, i: number): Outline {
  if (!isRecord(f) || !isRecord(f.properties)) {
    throw new DatasetError(file, `Feature #${i} has no properties object`);
  }
  const p = f.properties;
  if (typeof p.ed !== "string" || p.ed === "") throw new DatasetError(file, `Feature #${i} has no ed`);
  const ed = p.ed;
  if (!QUALITIES.includes(p.quality as QualityFlag)) {
    throw new DatasetError(file, `Feature ${ed}: invalid quality ${JSON.stringify(p.quality)}`);
  }
  const quality = p.quality as QualityFlag;
  if (!Array.isArray(p.sides) || !p.sides.every((s) => typeof s === "string")) {
    throw new DatasetError(file, `Feature ${ed}: sides must be an array of strings`);
  }
  let geometry: PolygonGeometry | null = null;
  let bbox: Bbox | null = null;
  if (quality === "unresolved") {
    if (f.geometry !== null) throw new DatasetError(file, `Feature ${ed}: unresolved Feature must have null geometry`);
  } else {
    ({ geometry, bbox } = parseRing(file, ed, f.geometry));
  }
  return {
    ed,
    city,
    quality,
    reason: (typeof p.reason === "string" ? p.reason : null) as ReasonCode | null,
    sides: p.sides as string[],
    house_number_ranges: Array.isArray(p.house_number_ranges) ? (p.house_number_ranges as HouseNumberRange[]) : [],
    notes: Array.isArray(p.notes) ? (p.notes as string[]) : [],
    geometry,
    bbox,
  };
}

function expandBbox(b: Bbox, metres: number): Bbox {
  const dLat = metres / M_PER_DEG_LAT;
  // cos is smallest at the highest |latitude|, which gives the widest (conservative) longitude margin.
  const worstLat = Math.max(Math.abs(b[1]), Math.abs(b[3]));
  const dLon = metres / (M_PER_DEG_LAT * Math.cos((worstLat * Math.PI) / 180));
  return [b[0] - dLon, b[1] - dLat, b[2] + dLon, b[3] + dLat];
}

function buildCity(city: CoveredCity, parsed: Outline[]): CityDataset {
  const outlines = [...parsed].sort((a, b) => compareEd(a.ed, b.ed));
  const indexed = outlines.filter((o) => o.bbox !== null);
  const byEd = new Map<string, Outline>();
  for (const o of outlines) if (!byEd.has(o.ed)) byEd.set(o.ed, o);

  let bbox: Bbox | null = null;
  let flat: Flatbush | null = null;
  if (indexed.length > 0) {
    flat = new Flatbush(indexed.length);
    let u: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const o of indexed) {
      const b = o.bbox as Bbox;
      u = [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])];
      const e = expandBbox(b, INDEX_EXPAND_M);
      flat.add(e[0], e[1], e[2], e[3]);
    }
    flat.finish();
    bbox = u;
  }

  const sides = new Map<string, string[]>();
  for (const o of outlines) {
    for (const s of o.sides) {
      const key = streetKeyString(s);
      if (key === null) continue;
      const list = sides.get(key);
      if (list === undefined) sides.set(key, [o.ed]);
      else if (list[list.length - 1] !== o.ed) list.push(o.ed); // outlines are ED-ordered: dedupe by last
    }
  }

  return {
    city,
    outlines,
    indexed,
    byEd,
    bbox,
    sides,
    outlinesInBox(minLon, minLat, maxLon, maxLat) {
      if (flat === null) return [];
      return flat
        .search(minLon, minLat, maxLon, maxLat)
        .sort((a, b) => a - b)
        .map((i) => indexed[i]);
    },
  };
}

async function loadCity(city: CoveredCity, root: string, readText: ReadText): Promise<CityDataset> {
  const name = fileName(city);
  const text = await readCityFile(city, root, readText);
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new DatasetError(name, `invalid JSON (${(err as Error).message})`, { cause: err });
  }
  if (!isRecord(doc)) throw new DatasetError(name, "top level is not a JSON object");
  const version = doc.schema_version;
  if (version === undefined) {
    throw new DatasetError(name, "missing schema_version (supported: 1)", { version: undefined });
  }
  if (typeof version !== "number" || !SUPPORTED_SCHEMA_VERSIONS.includes(version)) {
    throw new DatasetError(name, `unsupported schema_version ${JSON.stringify(version)} (supported: 1)`, { version });
  }
  if (doc.city !== city) {
    throw new DatasetError(name, `city is ${JSON.stringify(doc.city)}, expected "${city}"`);
  }
  if (doc.type !== "FeatureCollection" || !Array.isArray(doc.features)) {
    throw new DatasetError(name, "not a FeatureCollection with a features array");
  }
  const outlines = (doc.features as unknown[]).map((f, i) => parseFeature(name, city, f, i));
  return buildCity(city, outlines);
}

/** One uncached load of both city files. Throws DatasetError on any problem. */
export async function loadDataset(options: DatasetOptions = {}): Promise<Dataset> {
  const root = options.dataRoot ?? path.join(process.cwd(), "data");
  const readText = options.readText ?? defaultReadText;
  const [manhattan, boston] = await Promise.all(CITIES.map((c) => loadCity(c, root, readText)));
  return { cities: { manhattan, boston } };
}

/**
 * A loader that loads at most once while it succeeds (concurrent callers share one load).
 * A failed load is forgotten, so the next call retries (19.10).
 */
export function createDatasetLoader(options: DatasetOptions = {}): () => Promise<Dataset> {
  let pending: Promise<Dataset> | null = null;
  return () => {
    if (pending === null) {
      const attempt = loadDataset(options);
      pending = attempt;
      attempt.catch(() => {
        if (pending === attempt) pending = null;
      });
    }
    return pending;
  };
}

const instanceLoaders = new Map<string, () => Promise<Dataset>>();

/** Per-instance (module-level) dataset for the route handler: loaded once per dataRoot (19.3). */
export function getDataset(options: DatasetOptions = {}): Promise<Dataset> {
  const root = options.dataRoot ?? path.join(process.cwd(), "data");
  let loader = instanceLoaders.get(root);
  if (loader === undefined) {
    loader = createDatasetLoader({ ...options, dataRoot: root });
    instanceLoaders.set(root, loader);
  }
  return loader();
}
