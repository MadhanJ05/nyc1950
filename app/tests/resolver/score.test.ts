import { describe, expect, it } from "vitest";
import {
  score,
  type BaselineLike,
  type CheckName,
  type FixtureResult,
  type ScoredResponse,
} from "../../src/lib/resolver/eval/score";

const ok = (
  truth: string,
  over: Partial<ScoredResponse> = {},
  extra: string[] = [],
): ScoredResponse => ({
  status: "candidates",
  tie_break: "none",
  candidates: [{ ed: truth }, ...extra.map((ed) => ({ ed }))],
  ...over,
});

function hitRow(group: "manhattan" | "boston", id: string): FixtureResult {
  const truth = `${group === "manhattan" ? "31" : "15"}-${id}`;
  return { id, group, truth_ed: truth, outcome: "ok", response: ok(truth), truth_reason: null };
}

function outRow(id: string): FixtureResult {
  return {
    id,
    group: "out_of_scope",
    truth_ed: "1-1",
    outcome: "ok",
    response: { status: "not_covered", tie_break: "none", candidates: [] },
    truth_reason: null,
  };
}

/** 17 Manhattan + 18 Boston hits, 29 out-of-scope `not_covered`; ids man00.., bos00.., out00.. */
function world(): FixtureResult[] {
  const rows: FixtureResult[] = [];
  // 17 Manhattan ids, including the vanished fixtures man10 and man19.
  const manIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19];
  for (const i of manIdx) rows.push(hitRow("manhattan", `man${String(i).padStart(2, "0")}`));
  for (let i = 0; i < 18; i++) rows.push(hitRow("boston", `bos${String(i).padStart(2, "0")}`));
  for (let i = 0; i < 29; i++) rows.push(outRow(`out${String(i).padStart(2, "0")}`));
  return rows;
}

function miss(rows: FixtureResult[], id: string, reason: FixtureResult["truth_reason"] = null) {
  const r = rows.find((x) => x.id === id)!;
  r.response = ok("99-9999");
  r.truth_reason = reason;
}

function baselineOf(rows: FixtureResult[]): BaselineLike {
  const results: BaselineLike["results"] = {};
  for (const r of rows) {
    results[r.id] = {
      hit: r.group === "out_of_scope" ? null : r.response!.candidates.some((c) => c.ed === r.truth_ed),
    };
  }
  return { results };
}

const checks = (rows: FixtureResult[], base: BaselineLike) =>
  score(rows, base).failed_checks.map((f) => f.check);

describe("score: clean run", () => {
  it("passes when all fixtures hit and the Baseline holds", () => {
    const rows = world();
    const rep = score(rows, baselineOf(rows));
    expect(rep.pass).toBe(true);
    expect(rep.failed_checks).toEqual([]);
    expect(rep.manhattan).toMatchObject({ hits: 17, total: 17, hits_le4: 17, misses: [] });
    expect(rep.boston).toMatchObject({ hits: 18, total: 18 });
    expect(rep.out_of_scope).toEqual({ total: 29, not_covered: 29, failures: [] });
    expect(rep.boston_target.met).toBe(true);
    expect(rep.vanished).toEqual({ man10: "yes", man19: "yes" });
  });
});

describe("score: per-city counts (20.4)", () => {
  it("counts confident, confident hits, side_point groups, hits_le4 and per-miss reasons", () => {
    const rows = world();
    const byId = (id: string) => rows.find((r) => r.id === id)!;
    byId("man00").response = ok("31-man00", { status: "confident", tie_break: "side_point" });
    byId("man01").response = ok("31-man01", { tie_break: "side_point" });
    byId("man02").response = ok("31-man02", { tie_break: "side_point_conflict" });
    byId("man03").response = ok("31-man03", {}, ["a", "b", "c", "d"]); // 5 candidates
    miss(rows, "bos00", "street_vanished");
    miss(rows, "bos01", "no_outline");
    miss(rows, "bos02");
    const rep = score(rows, { results: {} });
    expect(rep.manhattan).toMatchObject({
      confident: 1,
      confident_hits: 1,
      confident_wrong: 0,
      side_point: 2,
      side_point_conflict: 1,
      side_point_confident: 1,
      hits: 17,
      hits_le4: 16,
    });
    expect(rep.boston.hits).toBe(15);
    expect(rep.boston.misses).toEqual([
      { id: "bos00", reason: "street_vanished" },
      { id: "bos01", reason: "no_outline" },
      { id: "bos02", reason: null },
    ]);
  });
});

describe("score: one example per failed-check type", () => {
  it("floor_manhattan: 14 of 17 fails and lists the missed ids", () => {
    const rows = world();
    for (const id of ["man00", "man01", "man02"]) miss(rows, id);
    const rep = score(rows, { results: {} });
    expect(rep.floors.manhattan).toMatchObject({ hits: 14, required: 15, pass: false });
    expect(rep.failed_checks).toEqual([
      expect.objectContaining({ check: "floor_manhattan", ids: ["man00", "man01", "man02"] }),
    ]);
    expect(rep.pass).toBe(false);
  });

  it("floor_manhattan: exactly 15 of 17 passes", () => {
    const rows = world();
    miss(rows, "man00");
    miss(rows, "man01");
    const rep = score(rows, { results: {} });
    expect(rep.floors.manhattan.pass).toBe(true);
    expect(rep.pass).toBe(true);
  });

  it("floor_boston: 6 of 18 fails, 7 of 18 passes", () => {
    const rows = world();
    for (let i = 0; i < 12; i++) miss(rows, `bos${String(i).padStart(2, "0")}`);
    const rep = score(rows, { results: {} });
    expect(rep.boston.hits).toBe(6);
    expect(rep.failed_checks.map((f) => f.check)).toEqual(["floor_boston"]);
    expect(rep.failed_checks[0]!.ids).toHaveLength(12);

    const rows7 = world();
    for (let i = 0; i < 11; i++) miss(rows7, `bos${String(i).padStart(2, "0")}`);
    expect(score(rows7, { results: {} }).pass).toBe(true);
  });

  it("confident_wrong fails even when the floors hold", () => {
    const rows = world();
    const r = rows.find((x) => x.id === "bos05")!;
    r.response = ok("15-WRONG", { status: "confident" });
    const rep = score(rows, { results: {} });
    expect(rep.boston.confident_wrong).toBe(1);
    expect(rep.floors.boston.pass).toBe(true);
    expect(rep.failed_checks).toEqual([
      expect.objectContaining({ check: "confident_wrong", ids: ["bos05"] }),
    ]);
  });

  it("a confident answer that is the true ED is not confident_wrong", () => {
    const rows = world();
    rows.find((x) => x.id === "bos05")!.response = ok("15-bos05", { status: "confident" });
    expect(score(rows, { results: {} }).pass).toBe(true);
  });

  it("baseline_regression fails when a Baseline hit is now a miss, floors still met", () => {
    const rows = world();
    const base = baselineOf(rows);
    miss(rows, "man04");
    const rep = score(rows, base);
    expect(rep.floors.manhattan.pass).toBe(true);
    expect(rep.failed_checks).toEqual([
      expect.objectContaining({ check: "baseline_regression", ids: ["man04"] }),
    ]);
  });

  it("baseline_regression ignores Baseline misses that are still misses, and new hits", () => {
    const rows = world();
    miss(rows, "man04");
    const base = baselineOf(rows);
    base.results["man05"] = { hit: false };
    expect(score(rows, base).pass).toBe(true);
  });

  it("baseline_regression counts a Baseline hit with no row in this run", () => {
    const rows = world().filter((r) => r.id !== "man04");
    const base = baselineOf(world());
    expect(checks(rows, base)).toContain("baseline_regression");
  });

  it("not_cached fails and counts the in-scope address as a miss", () => {
    const rows = world();
    const r = rows.find((x) => x.id === "man03")!;
    r.outcome = "not_cached";
    r.response = null;
    const rep = score(rows, { results: {} });
    expect(rep.manhattan.hits).toBe(16);
    expect(rep.failed_checks).toEqual([expect.objectContaining({ check: "not_cached", ids: ["man03"] })]);
  });

  it("error fails and counts the in-scope address as a miss", () => {
    const rows = world();
    const r = rows.find((x) => x.id === "bos03")!;
    r.outcome = "error";
    r.response = null;
    const rep = score(rows, { results: {} });
    expect(rep.boston.hits).toBe(17);
    expect(rep.failed_checks).toEqual([expect.objectContaining({ check: "error", ids: ["bos03"] })]);
  });

  it("out_of_scope fails for a non-not_covered status, a confident answer, not_cached and error", () => {
    const rows = world();
    rows.find((x) => x.id === "out00")!.response = {
      status: "confident",
      tie_break: "none",
      candidates: [{ ed: "31-1" }],
    };
    rows.find((x) => x.id === "out01")!.response = {
      status: "not_placed",
      tie_break: "none",
      candidates: [],
    };
    const r2 = rows.find((x) => x.id === "out02")!;
    r2.outcome = "not_cached";
    r2.response = null;
    const r3 = rows.find((x) => x.id === "out03")!;
    r3.outcome = "error";
    r3.response = null;
    const rep = score(rows, { results: {} });
    expect(rep.out_of_scope).toMatchObject({
      total: 29,
      not_covered: 25,
      failures: ["out00", "out01", "out02", "out03"],
    });
    const names = rep.failed_checks.map((f) => f.check);
    expect(names).toEqual(["not_cached", "error", "out_of_scope"]);
    expect(rep.failed_checks.find((f) => f.check === "out_of_scope")!.ids).toEqual([
      "out00",
      "out01",
      "out02",
      "out03",
    ]);
    // Out-of-scope rows never touch the city counts.
    expect(rep.manhattan.total).toBe(17);
    expect(rep.boston.total).toBe(18);
  });

  it("lists several failed checks together, each with its ids", () => {
    const rows = world();
    const base = baselineOf(rows);
    for (const id of ["man00", "man01", "man02"]) miss(rows, id);
    rows.find((x) => x.id === "bos00")!.response = ok("15-WRONG", { status: "confident" });
    const names: CheckName[] = score(rows, base).failed_checks.map((f) => f.check);
    expect(names).toEqual(["floor_manhattan", "confident_wrong", "baseline_regression"]);
    const reg = score(rows, base).failed_checks.find((f) => f.check === "baseline_regression")!;
    expect(reg.ids).toEqual(["man00", "man01", "man02", "bos00"]);
  });
});

describe("score: reported-only items never change the verdict (21.3, 21.8)", () => {
  it("Boston target not met (7 hits) does not fail the run", () => {
    const rows = world();
    for (let i = 0; i < 11; i++) miss(rows, `bos${String(i).padStart(2, "0")}`);
    const rep = score(rows, { results: {} });
    expect(rep.boston.hits).toBe(7);
    expect(rep.boston_target).toMatchObject({ required: 13, hits: 7, met: false });
    expect(rep.failed_checks).toEqual([]);
    expect(rep.pass).toBe(true);
  });

  it("Boston target is met at 13 and not met at 12", () => {
    const at = (hits: number) => {
      const rows = world();
      for (let i = 0; i < 18 - hits; i++) miss(rows, `bos${String(i).padStart(2, "0")}`);
      return score(rows, { results: {} }).boston_target.met;
    };
    expect(at(13)).toBe(true);
    expect(at(12)).toBe(false);
  });

  it("missing man10 and man19 is reported as `no` and does not change the verdict", () => {
    const rows = world();
    const clean = score(rows, { results: {} });
    miss(rows, "man10", "street_vanished");
    miss(rows, "man19", "no_outline");
    const rep = score(rows, { results: {} });
    expect(rep.vanished).toEqual({ man10: "no", man19: "no" });
    expect(rep.manhattan.hits).toBe(15);
    expect(rep.pass).toBe(clean.pass);
    expect(rep.failed_checks).toEqual([]);
  });

  it("vanished fixtures hit one by one are reported `yes` and `no` independently", () => {
    const rows = world();
    miss(rows, "man19");
    expect(score(rows, { results: {} }).vanished).toEqual({ man10: "yes", man19: "no" });
  });
});

describe("score: determinism", () => {
  it("returns equal reports for equal inputs", () => {
    const rows = world();
    miss(rows, "bos04", "city_limits_unresolved");
    const a = score(rows, baselineOf(world()));
    const b = score(rows, baselineOf(world()));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe("score: block-rule agreement report (16.9)", () => {
  const mark = (rows: FixtureResult[], id: string, v: FixtureResult["block_rule"]) => {
    rows.find((r) => r.id === id)!.block_rule = v;
  };

  it("reports agreeing, evaluated, percent, disagreeing ids and the excluded count", () => {
    const rows = world();
    for (const id of ["man01", "man04", "man07"]) mark(rows, id, "agree");
    mark(rows, "man14", "disagree");
    mark(rows, "man00", "excluded");
    mark(rows, "man02", "excluded");
    mark(rows, "man03", null); // does not apply
    const rep = score(rows, { results: {} });
    expect(rep.block_rule).toEqual({
      agreeing: 3,
      evaluated: 4,
      percent: 75,
      disagreeing: ["man14"],
      excluded: ["man00", "man02"],
      excluded_count: 2,
    });
  });

  it("is empty with a null percent when nothing was evaluated, and ignores non-Manhattan rows", () => {
    const rows = world();
    mark(rows, "bos00", "agree");
    expect(score(rows, { results: {} }).block_rule).toEqual({
      agreeing: 0,
      evaluated: 0,
      percent: null,
      disagreeing: [],
      excluded: [],
      excluded_count: 0,
    });
  });

  it("rounds the percentage to one decimal", () => {
    const rows = world();
    for (const id of ["man00", "man01"]) mark(rows, id, "agree");
    mark(rows, "man02", "disagree");
    expect(score(rows, { results: {} }).block_rule.percent).toBe(66.7);
  });

  it("is reported only: a disagreement never changes the verdict", () => {
    const rows = world();
    const clean = score(rows, baselineOf(rows));
    mark(rows, "man01", "disagree");
    const rep = score(rows, baselineOf(rows));
    expect(rep.block_rule.disagreeing).toEqual(["man01"]);
    expect(rep.pass).toBe(clean.pass);
    expect(rep.failed_checks).toEqual([]);
  });
});
