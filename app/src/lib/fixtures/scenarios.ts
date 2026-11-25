// Fixture_Scenarios (experience Req 24.4, 24.6; design section 15): the committed list in
// `tests/fixtures/ui/scenarios.json`, its validation, and the canned `/api/resolve` answers.
//
// A scenario names a fixed address that makes one screen or state reachable in Fixture_Mode. This module only reads
// and checks the list. It opens no answer key, no reader baseline and no network connection.
//
//   - `resolve` (optional): a complete ResolveResponse that `/api/resolve` returns for that address without a geocode
//     lookup. Without it the real resolver runs over the committed geocode cache.
//   - `eds`: the EDs whose pages the fixture cache seeds as "scanned, no entries" when no recording holds the page
//     (Req 24.4).
//
// Task 3.4 provides the loader and the matching rule (the HTTP answer is in `resolve.ts`). Task 7.1 adds the remaining scenarios.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ResolveResponse } from "../resolver/types";
import type { FixtureWorld } from "./mode";

export const SCENARIOS_FILE = ["tests", "fixtures", "ui", "scenarios.json"] as const;

/** One suppressed line of a world. */
export interface WorldSuppression {
  ed: string;
  file: string;
  line: number;
}

/** A page of the fixture data: where it sits in its ED. */
export interface ScenarioPage {
  ed: string;
  file: string;
}

export interface Scenario {
  id: string;
  world: FixtureWorld;
  address: string;
  city: string;
  eds: string[];
  /** A canned ResolveResponse. Absent: the real resolver answers. */
  resolve?: ResolveResponse;
  [extra: string]: unknown;
}

export interface ScenarioFile {
  v: 1;
  pages: ScenarioPage[];
  worlds: Record<FixtureWorld, { suppress: WorldSuppression[] }>;
  scenarios: Scenario[];
}

const WORLDS: readonly FixtureWorld[] = ["main", "calibrated", "withheld"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string" && v !== "";

function parseSuppress(v: unknown): WorldSuppression[] | null {
  if (!Array.isArray(v)) return null;
  const out: WorldSuppression[] = [];
  for (const s of v) {
    if (!isRecord(s) || !isString(s.ed) || !isString(s.file)) return null;
    if (typeof s.line !== "number" || !Number.isInteger(s.line) || s.line < 1 || s.line > 30) return null;
    out.push({ ed: s.ed, file: s.file, line: s.line });
  }
  return out;
}

/** The scenario file in a typed shape, or null when it does not have the expected shape. */
export function parseScenarioFile(raw: unknown): ScenarioFile | null {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.pages) || !isRecord(raw.worlds) || !Array.isArray(raw.scenarios)) {
    return null;
  }
  const pages: ScenarioPage[] = [];
  for (const p of raw.pages) {
    if (!isRecord(p) || !isString(p.ed) || !isString(p.file)) return null;
    pages.push({ ed: p.ed, file: p.file });
  }
  const worlds = {} as ScenarioFile["worlds"];
  for (const w of WORLDS) {
    const entry = raw.worlds[w];
    const suppress = isRecord(entry) ? parseSuppress(entry.suppress) : null;
    if (suppress === null) return null;
    worlds[w] = { suppress };
  }
  const scenarios: Scenario[] = [];
  const ids = new Set<string>();
  for (const s of raw.scenarios) {
    if (!isRecord(s) || !isString(s.id) || ids.has(s.id)) return null;
    if (!WORLDS.includes(s.world as FixtureWorld)) return null;
    if (!isString(s.address) || !isString(s.city)) return null;
    if (!Array.isArray(s.eds) || !s.eds.every(isString)) return null;
    if (s.resolve !== undefined && (!isRecord(s.resolve) || typeof s.resolve.status !== "string")) return null;
    ids.add(s.id);
    scenarios.push(s as unknown as Scenario);
  }
  return { v: 1, pages, worlds, scenarios };
}

let loaded: Promise<ScenarioFile> | null = null;

/** The committed scenario file, read once per process from `<cwd>/tests/fixtures/ui/scenarios.json`. */
export function loadScenarios(): Promise<ScenarioFile> {
  if (loaded === null) {
    const attempt = (async () => {
      const text = await readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), ...SCENARIOS_FILE), "utf8");
      const file = parseScenarioFile(JSON.parse(text) as unknown);
      if (file === null) throw new Error("fixture scenarios file is not valid");
      return file;
    })();
    loaded = attempt;
    attempt.catch(() => {
      if (loaded === attempt) loaded = null;
    });
  }
  return loaded;
}

/** The EDs of every scenario, sorted, without repeats. */
export function scenarioEds(file: ScenarioFile): string[] {
  return [...new Set(file.scenarios.flatMap((s) => s.eds))].sort();
}

const fold = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The scenario with a canned `resolve` that a request body asks for: same address and same city text, compared
 * without case and without extra spaces. Null for anything else, so the real resolver answers.
 */
export function cannedScenarioFor(file: ScenarioFile, body: unknown): Scenario | null {
  if (!isRecord(body) || typeof body.address !== "string") return null;
  const city = typeof body.city === "string" ? fold(body.city) : "";
  const address = fold(body.address);
  return file.scenarios.find((s) => s.resolve !== undefined && fold(s.address) === address && fold(s.city) === city) ?? null;
}
