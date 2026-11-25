// When the District_Picker is shown (experience Req 14.1) and what it says (Req 14.3, 14.4). Pure: no DOM.
import type { LookupResult } from "../reader/types";
import type { Candidate, ResolveResponse } from "../resolver/types";
import { PICKER_TEXT } from "./messages";
import { parseAddress, type SearchState } from "./orchestrator";

export interface PickerModel {
  kind: "not_found" | "incomplete";
  candidates: Candidate[];
  /** The EDs this Search read (its Lookup's candidates), in the order of `candidates`. */
  read: string[];
  /** The EDs that have unchecked Pages in the result: they get "Try reading again". */
  uncheckedEds: Set<string>;
  uncheckedCount: number;
  why: string;
}

/**
 * The picker of a finished Search, or null. It needs Lookup_Outcome `not_found` or `incomplete` with no match to lay
 * out as a record, and 2 to 4 Candidates in the Resolve_Response. A result with matches is a Record_Page, never a picker.
 */
export function pickerOf(state: Pick<SearchState, "phase" | "input" | "result" | "resolve"> | null): PickerModel | null {
  if (state === null || state.phase !== "done") return null;
  return pickerFor(state.input.address, state.result, state.resolve);
}

export function pickerFor(address: string, result: LookupResult | null, resolve: ResolveResponse | null): PickerModel | null {
  if (result === null || resolve === null) return null;
  if (result.outcome !== "not_found" && result.outcome !== "incomplete") return null;
  if (result.matches.length > 0) return null;
  const n = resolve.candidates.length;
  if (n < 2 || n > 4 || resolve.city === null) return null;
  const parsed = parseAddress(address);
  const candidates = resolve.candidates;
  const read = result.candidate_eds.length > 0 ? candidates.map((c) => c.ed).filter((ed) => result.candidate_eds.includes(ed)) : candidates.map((c) => c.ed);
  return {
    kind: result.outcome,
    candidates,
    read,
    uncheckedEds: new Set(result.unchecked_pages.map((p) => p.ed)),
    uncheckedCount: result.unchecked_pages.length,
    why:
      result.outcome === "not_found"
        ? PICKER_TEXT.notFound(parsed?.house ?? address, parsed?.street ?? address, read)
        : PICKER_TEXT.incomplete(result.unchecked_pages.length),
  };
}
