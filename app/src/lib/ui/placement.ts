// Which of the "address could not be placed" screens a finished Search shows (experience Req 15). Pure: no DOM.
import type { Candidate, Match, ResolveResponse } from "../resolver/types";
import type { SearchState } from "./orchestrator";

export type InvalidField = "address" | "city" | "zip";

export type PlacementScreen =
  /** Req 15.1 (`district` null) and 15.2 (the one Candidate whose pages did not hold the address). */
  | { kind: "not_placed"; message: string; district: { ed: string; sides: string[] } | null }
  /** Req 15.3. */
  | { kind: "not_covered" }
  /** Req 24.7: Fixture_Mode only, the address is not among the recorded ones. */
  | { kind: "fixture_miss" }
  /** Req 15.5. */
  | { kind: "disambiguate"; matches: Match[] }
  /** Req 15.4: not a screen. The Address_Form shows an inline error on each field and keeps its input. */
  | { kind: "invalid"; fields: InvalidField[] };

/** The screen of a finished Search, or null (a record, a District_Picker, a Service_State or a running Search). */
export function placementOf(state: Pick<SearchState, "phase" | "result" | "resolve"> | null): PlacementScreen | null {
  if (state === null || state.phase !== "done" || state.resolve === null) return null;
  return placementFor(state.result?.outcome ?? null, (state.result?.matches.length ?? 0) > 0, state.resolve);
}

export function placementFor(outcome: string | null, hasMatches: boolean, resolve: ResolveResponse): PlacementScreen | null {
  if (resolve.fixture_miss === true) return { kind: "fixture_miss" };
  switch (resolve.status) {
    case "not_placed":
      return { kind: "not_placed", message: resolve.message, district: null };
    case "not_covered":
      return { kind: "not_covered" };
    case "needs_disambiguation":
      return { kind: "disambiguate", matches: resolve.matches ?? [] };
    case "invalid_request":
      return { kind: "invalid", fields: resolve.invalid_fields ?? [] };
    default: {
      // Req 15.2: every page of the one Candidate's ED was read and nothing matched.
      if (outcome === "not_found" && !hasMatches && resolve.candidates.length === 1) {
        const c: Candidate = resolve.candidates[0]!;
        return { kind: "not_placed", message: "", district: { ed: c.ed, sides: c.sides } };
      }
      return null;
    }
  }
}

/** The screens that replace Home's hero or the Record (every kind but `invalid`). */
export const isFullScreen = (p: PlacementScreen | null): p is Exclude<PlacementScreen, { kind: "invalid" }> =>
  p !== null && p.kind !== "invalid";
