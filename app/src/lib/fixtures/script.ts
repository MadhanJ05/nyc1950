// Scripted reader answers of Fixture_Mode (experience Req 24.6; design section 15, "Fixture_Scenarios").
//
// Recorded data and a null model cannot produce some states honestly (a street that could not be confirmed, a page that
// could not be checked, a spent budget, an unavailable reader or image store). A scenario with a `script` therefore makes
// the three reader routes answer with fixed steps:
//
//   lookup   a request whose house number and street are the scenario's gets `script.lookup` and a Lookup_Id of the form
//            `scripted-<scenario id>`. Nothing is stored and nothing is counted.
//   scan     a request with such a Lookup_Id gets the next step of `script.scan`.
//   read     the same, from `script.read`.
//
// Every other request, and any scenario without a `script`, goes to the real reader over the seeded fixture cache.
// This module makes no network request and no model call, reads no environment variable, and opens only the scenario
// file through `loadScenarios`.
import { loadScenarios, type Scenario, type ScenarioFile, type ScriptStep } from "./scenarios";

export type ScriptRoute = "lookup" | "scan" | "read";

/** The Lookup_Id of a scripted lookup: the prefix and the scenario id. */
export const SCRIPT_ID_PREFIX = "scripted-";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } as const;

const fold = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** How many requests of each route a scripted lookup has had; on `globalThis` because each route may bundle its own copy. */
const CURSOR_KEY = Symbol.for("previous-occupants.fixtures.scriptCursor");
function cursors(): Map<string, number> {
  const holder = globalThis as unknown as Record<symbol, Map<string, number> | undefined>;
  return (holder[CURSOR_KEY] ??= new Map<string, number>());
}

/** Forgets the position of every scripted lookup. For tests. */
export function resetScriptCursors(): void {
  cursors().clear();
}

/** The scenario with a `script` whose house number and street a lookup request names, or null. */
export function scriptedScenarioForLookup(file: ScenarioFile, body: unknown): Scenario | null {
  if (!isRecord(body) || typeof body.house_number !== "string" || typeof body.street !== "string") return null;
  const house = fold(body.house_number);
  const street = fold(body.street);
  return file.scenarios.find((s) => s.script?.lookup !== undefined && fold(String(s.house_number)) === house && fold(String(s.street)) === street) ?? null;
}

function stepResponse(step: ScriptStep, lookupId: string): Response {
  const body = step.status >= 200 && step.status < 300 ? { lookup_id: lookupId, ...step.body } : step.body;
  return new Response(JSON.stringify(body), { status: step.status, headers: JSON_HEADERS });
}

/**
 * The fixed answer for a request to a reader route, or null when the real reader must answer. Call it only while
 * Fixture_Mode is on. The request is cloned, so the real handler can still read its body.
 */
export async function scriptedReaderResponse(route: ScriptRoute, req: Request): Promise<Response | null> {
  let body: unknown;
  try {
    body = JSON.parse(await req.clone().text()) as unknown;
  } catch {
    return null;
  }
  const file = await loadScenarios();
  if (route === "lookup") {
    const scenario = scriptedScenarioForLookup(file, body);
    const step = scenario?.script?.lookup;
    if (scenario === undefined || scenario === null || step === undefined) return null;
    const id = `${SCRIPT_ID_PREFIX}${scenario.id}`;
    for (const r of ["scan", "read"] as const) cursors().delete(`${id}:${r}`);
    return stepResponse(step, id);
  }
  if (!isRecord(body) || typeof body.lookup_id !== "string" || !body.lookup_id.startsWith(SCRIPT_ID_PREFIX)) return null;
  const id = body.lookup_id;
  const steps = file.scenarios.find((s) => `${SCRIPT_ID_PREFIX}${s.id}` === id)?.script?.[route];
  if (steps === undefined || steps.length === 0) return null;
  const key = `${id}:${route}`;
  const n = cursors().get(key) ?? 0;
  cursors().set(key, n + 1);
  return stepResponse(steps[Math.min(n, steps.length - 1)]!, id);
}
