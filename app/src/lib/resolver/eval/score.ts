// Pure scoring for the Evaluation_Harness. Spec: .kiro/specs/district-resolver/design.md section 5
// and Requirements 20.3-20.5, 20.8, 21.1-21.5, 21.8, 21.9.
//
// `score()` does no I/O. The harness command runs the resolver, builds one `FixtureResult` per
// fixture and passes them here together with the committed Baseline. The fixture hash check, the
// network block and the file writes belong to the harness, not to this module.

import type { ReasonCode, ResolveResponse } from "../types";

export const MANHATTAN_FLOOR = 15;
export const BOSTON_FLOOR = 7;
export const BOSTON_TARGET = 13;
export const VANISHED_IDS = ["man10", "man19"] as const;

export type Group = "manhattan" | "boston" | "out_of_scope";

/** How one fixture ended: a resolver response, a missing cache entry, or an error or timeout. */
export type Outcome = "ok" | "not_cached" | "error";

/** The part of a ResolveResponse that scoring reads. */
export type ScoredResponse = Pick<ResolveResponse, "status" | "tie_break"> & {
  candidates: { ed: string }[];
};

export interface FixtureResult {
  id: string;
  group: Group;
  /** True ED from the fixture file. */
  truth_ed: string;
  outcome: Outcome;
  /** Present when `outcome` is `ok`. */
  response: ScoredResponse | null;
  /**
   * Reason_Code of the true ED's Outline: `null` when the Outline is exact, `"no_outline"` when
   * the Outline_Dataset has no Feature for the true ED. Only read for in-scope misses.
   */
  truth_reason: ReasonCode | "no_outline" | null;
  /**
   * 16.9: for a Manhattan fixture that geocodes today on a numbered street, whether the Block_Rule block
   * contains the geocoded point (`agree`, `disagree`), or `excluded` when no rule entry covers it. Absent or
   * `null` when the check does not apply (no geocode match, not a numbered street, or not Manhattan).
   */
  block_rule?: "agree" | "disagree" | "excluded" | null;
}

/** The part of the committed Baseline that scoring reads (design "Baseline" data model). */
export interface BaselineLike {
  results: Record<string, { hit: boolean | null }>;
}

export interface MissRow {
  id: string;
  reason: ReasonCode | "no_outline" | null;
}

export interface CityReport {
  hits: number;
  total: number;
  confident: number;
  confident_hits: number;
  /** `confident` answers whose ED is not the true ED. */
  confident_wrong: number;
  side_point: number;
  side_point_conflict: number;
  /** `side_point` addresses that reached Status `confident`. */
  side_point_confident: number;
  /** Hits whose `candidates` list has 4 or fewer Candidates. */
  hits_le4: number;
  misses: MissRow[];
}

export type CheckName =
  | "floor_manhattan"
  | "floor_boston"
  | "confident_wrong"
  | "baseline_regression"
  | "not_cached"
  | "error"
  | "out_of_scope";

/** 16.9 report. Reported only: it never changes `pass`. */
export interface BlockRuleReport {
  agreeing: number;
  evaluated: number;
  /** 100 * agreeing / evaluated, rounded to 1 decimal; null when nothing was evaluated. */
  percent: number | null;
  /** Fixture ids whose geocoded point is outside the rule's block, in input order. */
  disagreeing: string[];
  /** Fixture ids with no rule entry (or no intersection) for the address, in input order. */
  excluded: string[];
  excluded_count: number;
}

export interface FailedCheck {
  check: CheckName;
  /** Fixture ids that caused the failure, in input order. */
  ids: string[];
  detail: string;
}

export interface Report {
  manhattan: CityReport;
  boston: CityReport;
  out_of_scope: { total: number; not_covered: number; failures: string[] };
  floors: {
    manhattan: { required: number; hits: number; total: number; pass: boolean };
    boston: { required: number; hits: number; total: number; pass: boolean };
  };
  /** Reported only. A "not met" target never changes `pass`. */
  boston_target: { required: number; hits: number; total: number; met: boolean };
  /** Reported only. Never changes `pass`. */
  vanished: Record<(typeof VANISHED_IDS)[number], "yes" | "no">;
  /** Reported only. Never changes `pass`. */
  block_rule: BlockRuleReport;
  failed_checks: FailedCheck[];
  pass: boolean;
}

function isHit(r: FixtureResult): boolean {
  return (
    r.outcome === "ok" &&
    r.response !== null &&
    r.response.candidates.some((c) => c.ed === r.truth_ed)
  );
}

function scoreCity(rows: FixtureResult[]): CityReport {
  const rep: CityReport = {
    hits: 0,
    total: rows.length,
    confident: 0,
    confident_hits: 0,
    confident_wrong: 0,
    side_point: 0,
    side_point_conflict: 0,
    side_point_confident: 0,
    hits_le4: 0,
    misses: [],
  };
  for (const r of rows) {
    const hit = isHit(r);
    if (hit) {
      rep.hits += 1;
      if (r.response!.candidates.length <= 4) rep.hits_le4 += 1;
    } else {
      rep.misses.push({ id: r.id, reason: r.truth_reason });
    }
    const resp = r.outcome === "ok" ? r.response : null;
    if (resp === null) continue;
    const confident = resp.status === "confident";
    if (confident) {
      rep.confident += 1;
      if (hit) rep.confident_hits += 1;
      if (!hit) rep.confident_wrong += 1;
    }
    if (resp.tie_break === "side_point") {
      rep.side_point += 1;
      if (confident) rep.side_point_confident += 1;
    } else if (resp.tie_break === "side_point_conflict") {
      rep.side_point_conflict += 1;
    }
  }
  return rep;
}

/** A `confident` answer is wrong when it names an ED other than the true ED. */
function isConfidentWrong(r: FixtureResult): boolean {
  if (r.outcome !== "ok" || r.response === null || r.response.status !== "confident") return false;
  return !r.response.candidates.some((c) => c.ed === r.truth_ed);
}

/** Out-of-scope fixtures must come back `not_covered`, never `confident`. */
function outOfScopeOk(r: FixtureResult): boolean {
  return r.outcome === "ok" && r.response !== null && r.response.status === "not_covered";
}

function scoreBlockRule(rows: readonly FixtureResult[]): BlockRuleReport {
  const man = rows.filter((r) => r.group === "manhattan");
  const agree = man.filter((r) => r.block_rule === "agree").map((r) => r.id);
  const disagree = man.filter((r) => r.block_rule === "disagree").map((r) => r.id);
  const excluded = man.filter((r) => r.block_rule === "excluded").map((r) => r.id);
  const evaluated = agree.length + disagree.length;
  return {
    agreeing: agree.length,
    evaluated,
    percent: evaluated === 0 ? null : Math.round((1000 * agree.length) / evaluated) / 10,
    disagreeing: disagree,
    excluded,
    excluded_count: excluded.length,
  };
}

export function score(results: readonly FixtureResult[], baseline: BaselineLike): Report {
  const manRows = results.filter((r) => r.group === "manhattan");
  const bosRows = results.filter((r) => r.group === "boston");
  const outRows = results.filter((r) => r.group === "out_of_scope");
  const inScope = [...manRows, ...bosRows];

  const manhattan = scoreCity(manRows);
  const boston = scoreCity(bosRows);

  const outFailures = outRows.filter((r) => !outOfScopeOk(r)).map((r) => r.id);
  const out_of_scope = {
    total: outRows.length,
    not_covered: outRows.filter(outOfScopeOk).length,
    failures: outFailures,
  };

  const floors = {
    manhattan: {
      required: MANHATTAN_FLOOR,
      hits: manhattan.hits,
      total: manhattan.total,
      pass: manhattan.hits >= MANHATTAN_FLOOR,
    },
    boston: {
      required: BOSTON_FLOOR,
      hits: boston.hits,
      total: boston.total,
      pass: boston.hits >= BOSTON_FLOOR,
    },
  };
  const boston_target = {
    required: BOSTON_TARGET,
    hits: boston.hits,
    total: boston.total,
    met: boston.hits >= BOSTON_TARGET,
  };

  const byId = new Map(results.map((r) => [r.id, r] as const));
  const vanished = {} as Report["vanished"];
  for (const id of VANISHED_IDS) {
    const r = byId.get(id);
    vanished[id] = r !== undefined && isHit(r) ? "yes" : "no";
  }

  const failed: FailedCheck[] = [];
  const missIds = (rows: FixtureResult[]) => rows.filter((r) => !isHit(r)).map((r) => r.id);
  if (!floors.manhattan.pass) {
    failed.push({
      check: "floor_manhattan",
      ids: missIds(manRows),
      detail: `Manhattan hits ${manhattan.hits} of ${manhattan.total}, floor ${MANHATTAN_FLOOR}`,
    });
  }
  if (!floors.boston.pass) {
    failed.push({
      check: "floor_boston",
      ids: missIds(bosRows),
      detail: `Boston hits ${boston.hits} of ${boston.total}, floor ${BOSTON_FLOOR}`,
    });
  }
  const wrong = inScope.filter(isConfidentWrong).map((r) => r.id);
  if (wrong.length > 0) {
    failed.push({
      check: "confident_wrong",
      ids: wrong,
      detail: "confident answer names an ED other than the true ED",
    });
  }
  const regressions: string[] = [];
  for (const [id, base] of Object.entries(baseline.results)) {
    if (base.hit !== true) continue;
    const cur = byId.get(id);
    if (cur === undefined || !isHit(cur)) regressions.push(id);
  }
  if (regressions.length > 0) {
    failed.push({
      check: "baseline_regression",
      ids: regressions,
      detail: "hit in the Baseline, miss in this run",
    });
  }
  const notCached = results.filter((r) => r.outcome === "not_cached").map((r) => r.id);
  if (notCached.length > 0) {
    failed.push({
      check: "not_cached",
      ids: notCached,
      detail: "no Geographies_Response in the Geocode_Cache",
    });
  }
  const errors = results.filter((r) => r.outcome === "error").map((r) => r.id);
  if (errors.length > 0) {
    failed.push({ check: "error", ids: errors, detail: "resolver raised an error or timed out" });
  }
  if (outFailures.length > 0) {
    failed.push({
      check: "out_of_scope",
      ids: outFailures,
      detail: "out-of-scope address did not return not_covered",
    });
  }

  return {
    manhattan,
    boston,
    out_of_scope,
    floors,
    boston_target,
    vanished,
    block_rule: scoreBlockRule(results),
    failed_checks: failed,
    pass: failed.length === 0,
  };
}
