// Which of the "address could not be placed" screens a finished Search shows (experience Req 15). Pure: no DOM.
import type { LookupResult, SearchReport } from "../reader/types";
import type { ResolveResponse } from "../resolver/types";
import type { SearchState } from "./orchestrator";

export type InvalidField = "address" | "city" | "zip";

export type PlacementScreen =
  /** Req 15.1 and 36.5 (an unknown resolver status): the resolver's message, or the default reason. */
  | { kind: "not_placed"; message: string }
  /** Req 15.3. */
  | { kind: "not_covered" }
  /** Req 24.7: Fixture_Mode only, the address is not among the recorded ones. */
  | { kind: "fixture_miss" }
  /** Req 37: every page was read and the number was not found. One answer, no choice. */
  | { kind: "not_found"; report: SearchReport }
  /** Req 38: some pages could not be read. One answer, a retry that starts a new Search. */
  | { kind: "partial"; report: SearchReport }
  /** Req 15.4: not a screen. The Address_Form shows an inline error on each field and keeps its input. */
  | { kind: "invalid"; fields: InvalidField[] };

/** The screen of a finished Search, or null (a record, a Service_State or a running Search). */
export function placementOf(state: Pick<SearchState, "phase" | "result" | "resolve"> | null): PlacementScreen | null {
  if (state === null || state.phase !== "done" || state.resolve === null) return null;
  return placementFor(state.result, state.resolve);
}

/** Statuses of the resolver that start a Lookup (district-resolver Req 10.13 after the zero-choice amendment). */
const LOOKUP_STATUSES = new Set(["confident", "candidates", "multi_place", "street_position"]);

export function placementFor(result: Pick<LookupResult, "outcome" | "matches" | "search_report"> | null, resolve: ResolveResponse): PlacementScreen | null {
  if (resolve.fixture_miss === true) return { kind: "fixture_miss" };
  const status: string = resolve.status;
  if (status === "not_placed") return { kind: "not_placed", message: resolve.message };
  if (status === "not_covered") return { kind: "not_covered" };
  if (status === "invalid_request") return { kind: "invalid", fields: resolve.invalid_fields ?? [] };
  if (status === "geocoder_unavailable") return null; // a Service_State, not a screen
  if (!LOOKUP_STATUSES.has(status)) {
    // Req 36.5: a status this build does not know is an honest "not placed", never a choice.
    console.info(JSON.stringify({ code: "unexpected_status", status }));
    return { kind: "not_placed", message: "" };
  }
  if (result === null || result.matches.length > 0) return null;
  const report = result.search_report;
  if (report === undefined) return null;
  if (result.outcome === "not_found") return { kind: "not_found", report };
  if (result.outcome === "partial") return { kind: "partial", report };
  return null;
}

/** The screens that replace Home's hero or the Record (every kind but `invalid`). */
export const isFullScreen = (p: PlacementScreen | null): p is Exclude<PlacementScreen, { kind: "invalid" }> =>
  p !== null && p.kind !== "invalid";
