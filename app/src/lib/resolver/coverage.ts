// Coverage_Table loading, alias normalization and the city-alias coverage decision
// (Requirements 10.3, 10.4, 10.5, 10.9, 10.14).
// The ZIP decision (10.6 to 10.8, 10.10) is added in task 9.6; until then a request with
// no matching city alias is `not_covered`, even when its ZIP is covered.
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
}

/** The Coverage_Table file is missing, unreadable, not valid JSON, or lacks a Covered_City (10.14). */
export class CoverageTableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoverageTableError";
  }
}

export type CoverageDecision =
  | { covered: true; city: CoveredCity; state: string }
  | { covered: false };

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
  for (const city of COVERED_CITIES) {
    const e = (cities as Record<string, unknown>)[city];
    if (typeof e !== "object" || e === null) fail(source, `no entry for city "${city}"`);
    const { state, aliases, zips } = e as Record<string, unknown>;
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
    out[city] = { state, aliases: aliases as string[], zips: zips as ZipEntry[] };
  }
  return { cities: out, aliasIndex };
}

/** Default location of the shipped table: `<cwd>/data/coverage.json` (copied by `copy-data.mjs`). */
export function defaultCoveragePath(): string {
  return path.join(process.cwd(), "data", "coverage.json");
}

/** Read and validate the Coverage_Table. Any failure throws `CoverageTableError` (10.14). */
export async function loadCoverageTable(filePath: string = defaultCoveragePath()): Promise<CoverageTable> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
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

/** City-alias coverage decision (10.5, 10.9). The ZIP decision comes with task 9.6. */
export function coverageDecision(req: ValidRequest, table: CoverageTable): CoverageDecision {
  if (req.city !== null) {
    const city = table.aliasIndex.get(normalizeCity(req.city));
    if (city !== undefined) return { covered: true, city, state: table.cities[city].state };
  }
  return { covered: false };
}

/** `not_covered` response: no candidates, no geocoder call (10.9). */
export function notCoveredResponse(): ResolveResponse {
  return emptyResponse("not_covered", "This address isn't covered yet. We cover Manhattan and Boston.");
}
