// Coverage_Table loading, alias normalization and the coverage decision from the city alias
// and the ZIP (Requirements 10.3 to 10.10, 10.14 to 10.17, 10.19).
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CoveredCity, ResolveResponse } from "./types";
import { emptyResponse, type ValidRequest } from "./validate";

export const COVERED_CITIES: readonly CoveredCity[] = ["manhattan", "boston"];

/** Inclusive ZIP range `[low, high]` or a single ZIP value. */
export type ZipEntry = number | [number, number];

export interface CoveredCityEntry {
  state: string;
  aliases: string[];
  zips: ZipEntry[];
}

export interface CoverageTable {
  cities: Record<CoveredCity, CoveredCityEntry>;
  /** Normalized alias -> Covered_City. Built when the table is parsed. */
  aliasIndex: ReadonlyMap<string, CoveredCity>;
  /**
   * Normalized alias -> the place name the Census_Geocoder knows it by (10.19), from the optional `geocoder_names` of
   * each Covered_City. The committed table maps `Manhattan` to `New York`: the geocoder finds no match under
   * `Manhattan, NY`. Empty when no city lists one.
   */
  geocoderNames: ReadonlyMap<string, string>;
}

/** The Coverage_Table file is missing, unreadable, not valid JSON, or lacks a Covered_City (10.14). */
export class CoverageTableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoverageTableError";
  }
}

export type CoverageDecision =
  /** `fromZip` is true when the ZIP, not a city alias, decided the city (then the geocoder gets no city, 11.1). */
  | { covered: true; city: CoveredCity; state: string; fromZip?: true }
  | { covered: false; conflict?: undefined }
  /** The city alias and the ZIP point to different Covered_Cities (10.7). */
  | { covered: false; conflict: "city_zip" };

/**
 * Normalize a place name for alias comparison (10.4): lowercase, remove punctuation,
 * trim and collapse each run of whitespace to one space.
 */
export function normalizeCity(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A final comma plus a two-letter state code, with an optional period after each letter (10.15). */
const TRAILING_STATE = /,\s*([A-Za-z])\.?\s*([A-Za-z])\.?\s*$/;

/** Result of looking for a Trailing_State on a city (10.15 to 10.17). */
export type TrailingStateResult =
  /** The city does not end with a Trailing_State: compare it as typed (10.4). */
  | { kind: "absent" }
  /** The name before the Trailing_State is an alias and the code is that city's state. */
  | { kind: "accepted"; city: CoveredCity; name: string }
  /** A Trailing_State is present but the name is empty, no alias, or the code is another state (10.16). */
  | { kind: "rejected" };

/**
 * Remove one Trailing_State from the end of a city for the alias comparison (10.15 to 10.17). Pure.
 * Accepted only when the remaining name is an alias of a Covered_City whose Coverage_Table `state` equals
 * the code (case-insensitive, periods ignored). A rejected Trailing_State matches no alias, even when the
 * unstripped text would (`, NY` normalizes to the alias `ny`).
 */
export function stripTrailingState(city: string, table: CoverageTable): TrailingStateResult {
  const trimmed = city.trim();
  const m = TRAILING_STATE.exec(trimmed);
  if (m === null) return { kind: "absent" };
  const name = trimmed.slice(0, m.index).trim();
  const code = (m[1] + m[2]).toUpperCase();
  const matched = normalizeCity(name) === "" ? undefined : table.aliasIndex.get(normalizeCity(name));
  if (matched === undefined || table.cities[matched].state.toUpperCase() !== code) return { kind: "rejected" };
  return { kind: "accepted", city: matched, name };
}

/** The Covered_City named by a city text: `stripTrailingState` first, then the alias index (10.4, 10.15, 10.16). */
export function aliasCity(city: string, table: CoverageTable): CoveredCity | undefined {
  const t = stripTrailingState(city, table);
  if (t.kind === "accepted") return t.city;
  if (t.kind === "rejected") return undefined;
  return table.aliasIndex.get(normalizeCity(city));
}

/**
 * The city text to send to the Census_Geocoder: the name without an accepted Trailing_State (10.17), replaced by its
 * Census place name when the Coverage_Table lists one (10.19: `Manhattan` -> `New York`); otherwise as typed.
 */
export function geocoderCity(city: string, table: CoverageTable): string {
  const t = stripTrailingState(city, table);
  const name = t.kind === "accepted" ? t.name : city;
  return table.geocoderNames.get(normalizeCity(name)) ?? name;
}

function fail(source: string, why: string): never {
  throw new CoverageTableError(`Coverage_Table ${source}: ${why}`);
}

function isZip(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 99999;
}

/** Validate a parsed Coverage_Table and build its alias index. `source` names the file in errors. */
export function parseCoverageTable(raw: unknown, source = "coverage.json"): CoverageTable {
  if (typeof raw !== "object" || raw === null) fail(source, "top level is not an object");
  const cities = (raw as { cities?: unknown }).cities;
  if (typeof cities !== "object" || cities === null) fail(source, 'missing "cities" object');

  const out = {} as Record<CoveredCity, CoveredCityEntry>;
  const aliasIndex = new Map<string, CoveredCity>();
  const geocoderNames = new Map<string, string>();
  for (const city of COVERED_CITIES) {
    const e = (cities as Record<string, unknown>)[city];
    if (typeof e !== "object" || e === null) fail(source, `no entry for city "${city}"`);
    const { state, aliases, zips, geocoder_names: names } = e as Record<string, unknown>;
    if (typeof state !== "string" || state.trim() === "") fail(source, `city "${city}": invalid state`);
    if (!Array.isArray(aliases) || aliases.length === 0 ||
        !aliases.every((a) => typeof a === "string" && normalizeCity(a) !== "")) {
      fail(source, `city "${city}": aliases must be a non-empty array of non-empty strings`);
    }
    if (!Array.isArray(zips) || !zips.every((z) =>
      isZip(z) || (Array.isArray(z) && z.length === 2 && isZip(z[0]) && isZip(z[1]) && z[0] <= z[1]))) {
      fail(source, `city "${city}": zips must be integers or [low, high] ranges`);
    }
    for (const a of aliases as string[]) {
      const k = normalizeCity(a);
      const prev = aliasIndex.get(k);
      if (prev !== undefined && prev !== city) fail(source, `alias "${a}" belongs to both ${prev} and ${city}`);
      aliasIndex.set(k, city);
    }
    // 10.19: optional `{ "<alias>": "<Census place name>" }`; each key must be an alias of this city.
    if (names !== undefined) {
      if (typeof names !== "object" || names === null || Array.isArray(names)) fail(source, `city "${city}": geocoder_names must be an object`);
      for (const [alias, place] of Object.entries(names as Record<string, unknown>)) {
        const k = normalizeCity(alias);
        if (aliasIndex.get(k) !== city) fail(source, `city "${city}": geocoder_names key "${alias}" is not one of its aliases`);
        if (typeof place !== "string" || place.trim() === "") fail(source, `city "${city}": geocoder_names "${alias}" must be a non-empty string`);
        geocoderNames.set(k, place.trim());
      }
    }
    out[city] = { state, aliases: aliases as string[], zips: zips as ZipEntry[] };
  }
  return { cities: out, aliasIndex, geocoderNames };
}

/** Default location of the shipped table: `<cwd>/data/coverage.json` (copied by `copy-data.mjs`). */
export function defaultCoveragePath(): string {
  return path.join(process.cwd(), "data", "coverage.json");
}

/** Read and validate the Coverage_Table. Any failure throws `CoverageTableError` (10.14). */
export async function loadCoverageTable(filePath: string = defaultCoveragePath()): Promise<CoverageTable> {
  let text: string;
  try {
    // The path is `<cwd>/data/coverage.json` (or a test path); next.config.ts traces ./data/** for the route.
    text = await readFile(/* turbopackIgnore: true */ filePath, "utf8");
  } catch (err) {
    throw new CoverageTableError(`Coverage_Table ${filePath}: cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CoverageTableError(`Coverage_Table ${filePath}: not valid JSON`);
  }
  return parseCoverageTable(raw, filePath);
}

/**
 * The Covered_City whose ZIP entries contain the first 5 digits of `zip` (10.6), or null.
 * A ZIP entry is a single value or an inclusive `[low, high]` range.
 */
export function zipCity(zip: string | null, table: CoverageTable): CoveredCity | null {
  if (zip === null) return null;
  const m = /^(\d{5})/.exec(zip);
  if (!m) return null;
  const n = Number(m[1]);
  for (const city of COVERED_CITIES) {
    for (const e of table.cities[city].zips) {
      if (typeof e === "number" ? n === e : n >= e[0] && n <= e[1]) return city;
    }
  }
  return null;
}

/**
 * Coverage decision (10.5 to 10.9):
 * - city alias and ZIP in different Covered_Cities: conflict (10.7), the caller returns `invalid_request`;
 * - city alias matches: that city (10.5), also when the ZIP is in no entry; the ZIP still goes to the geocoder (10.8);
 * - no alias, ZIP in a Covered_City: that city, `fromZip` (10.6);
 * - otherwise not covered (10.9).
 */
export function coverageDecision(req: ValidRequest, table: CoverageTable): CoverageDecision {
  const byCity = req.city !== null ? aliasCity(req.city, table) : undefined;
  const byZip = zipCity(req.zip, table);
  if (byCity !== undefined) {
    if (byZip !== null && byZip !== byCity) return { covered: false, conflict: "city_zip" };
    return { covered: true, city: byCity, state: table.cities[byCity].state };
  }
  if (byZip !== null) return { covered: true, city: byZip, state: table.cities[byZip].state, fromZip: true };
  return { covered: false };
}

/** `invalid_request` for a city and ZIP in different cities: names both fields, no candidates (10.7). */
export function cityZipConflictResponse(): ResolveResponse {
  return {
    ...emptyResponse("invalid_request", "Invalid request: city, zip. The city and the ZIP point to different cities."),
    invalid_fields: ["city", "zip"],
  };
}

/** `not_covered` response: no candidates, no geocoder call (10.9). */
export function notCoveredResponse(): ResolveResponse {
  return emptyResponse("not_covered", "This address isn't covered yet. We cover Manhattan and Boston.");
}
