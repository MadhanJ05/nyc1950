// Evaluation_Harness: runs the 64 Fixture_Set addresses through the real Runtime_Resolver,
// offline, against the committed Outline_Dataset and the Geocode_Cache, and scores the result.
// Spec: .kiro/specs/district-resolver/design.md section 5; requirements 20.1-20.11, 21.6, 21.7, 21.10.
//
//     npm --prefix app run eval:resolver                       # offline, free
//     npm --prefix app run eval:resolver -- --update-baseline  # explicit: rewrite the Baseline
//
// Run order (design section 5):
//   1. Block the network (fetch, http, https, net.Socket#connect). Any attempt names the fixture id.
//   2. Check the SHA-256 of both fixture files against the Baseline. A mismatch stops the run before
//      any address. A missing or unparseable Baseline is a failed check; it is never created here.
//      The addresses still run in that case, so the numbers are visible (task 7.4 needs them).
//   3. Check the dataset (and the Coverage_Table). A load failure or zero outlines runs no address.
//   4. Run the addresses one by one with a read-only FileGeocodeCache and a per-address timeout.
//   5. Score with the pure `score()`, write tests/results/resolver_eval.json and
//      resolver_eval_summary.txt, print the summary table.
//   6. Exit 0 when every check passed, 1 when any failed, 2 on a harness crash.
//
// Only `--update-baseline` ever writes tests/baselines/resolver_runtime.json. This file never
// imports the Geocode_Refresh_Command and makes no network request (20.14).
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blockAgreement, createBlockRuleLoader, type BlockAgreement, type BlockRule } from "../src/lib/resolver/blockRule";
import { FileGeocodeCache } from "../src/lib/resolver/cache/file";
import { coverageDecision, loadCoverageTable, type CoverageTable } from "../src/lib/resolver/coverage";
import { createDatasetLoader, type Dataset } from "../src/lib/resolver/dataset";
import {
  score,
  type BaselineLike,
  type FixtureResult,
  type Group,
  type Report,
} from "../src/lib/resolver/eval/score";
import { flipFilter, requestedDirection } from "../src/lib/resolver/geocoder";
import { cacheKey } from "../src/lib/resolver/geocodeCache";
import { resolve, type ResolverDeps } from "../src/lib/resolver/resolve";
import type { ReasonCode, ResolveResponse, Status, TieBreak } from "../src/lib/resolver/types";
import { validate } from "../src/lib/resolver/validate";

export const EXPECTED_FIXTURE_COUNT = 64;
export const ADDRESS_TIMEOUT_MS = 10_000;
export const BASELINE_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------------------------
// Paths and options

export interface HarnessPaths {
  /** Fixture hashes in the Baseline are keyed by path relative to this directory. */
  repoRoot: string;
  /** `[id, state, city, truth_ed, address, "City, ST"]` rows; every row is an in-scope address. */
  inScopeFixtures: string;
  /** Same row format; every row is out of scope (must come back `not_covered`). */
  outOfScopeFixtures: string;
  geocodeCache: string;
  baseline: string;
  /** Directory holding `outlines/{manhattan,boston}.geojson` (or the files directly). */
  dataRoot: string;
  coverage: string;
  resultsDir: string;
}

export function defaultPaths(repoRoot: string): HarnessPaths {
  return {
    repoRoot,
    inScopeFixtures: path.join(repoRoot, "tests", "fixtures", "resolver_addresses_nyc_boston.json"),
    outOfScopeFixtures: path.join(repoRoot, "tests", "fixtures", "resolver_addresses_round1.json"),
    geocodeCache: path.join(repoRoot, "tests", "fixtures", "geocode_cache.json"),
    baseline: path.join(repoRoot, "tests", "baselines", "resolver_runtime.json"),
    dataRoot: path.join(repoRoot, "data"),
    coverage: path.join(repoRoot, "data", "ref", "coverage.json"),
    resultsDir: path.join(repoRoot, "tests", "results"),
  };
}

export type ResolveFn = (req: unknown, deps: ResolverDeps) => Promise<ResolveResponse>;

export interface HarnessOptions {
  paths: HarnessPaths;
  /** Rewrite the Baseline from this run. The only way the Baseline or its hashes change. */
  updateBaseline?: boolean;
  /** Per-address limit (20.10). Default 10 s. */
  timeoutMs?: number;
  /** When set, a different number of fixture rows stops the run before any address. */
  expectedFixtureCount?: number;
  /** Injectable for tests. Default: the real `resolve`. */
  resolveFn?: ResolveFn;
  /** Receives every printed line. Default: console.log. */
  log?: (line: string) => void;
}

// ---------------------------------------------------------------------------------------------
// Network block (20.1)

export class NetworkAttempt extends Error {
  readonly fixtureId: string | null;
  readonly via: string;
  constructor(fixtureId: string | null, via: string) {
    super(`network attempt blocked (${via}) while resolving fixture ${fixtureId ?? "(none: before the first address)"}`);
    this.name = "NetworkAttempt";
    this.fixtureId = fixtureId;
    this.via = via;
  }
}

export interface NetworkGuard {
  /** Name the fixture being resolved, so an attempt can be attributed to it. */
  setCurrent(id: string | null): void;
  /** Attempts seen so far, in order. */
  readonly attempts: { fixtureId: string | null; via: string }[];
  /** Records an attempt and returns the error to throw. */
  record(via: string): NetworkAttempt;
  /** Puts the original functions back. */
  restore(): void;
}

/**
 * Replaces `fetch`, `http.request`/`get`, `https.request`/`get` and `net.Socket#connect` with
 * functions that record the attempt and throw `NetworkAttempt`. Call `restore()` when done.
 */
export function installNetworkGuard(): NetworkGuard {
  let current: string | null = null;
  const attempts: { fixtureId: string | null; via: string }[] = [];
  const record = (via: string): NetworkAttempt => {
    attempts.push({ fixtureId: current, via });
    return new NetworkAttempt(current, via);
  };

  type Loose = Record<string, unknown>;
  const patches: { target: Loose; key: string; original: unknown }[] = [];
  const patch = (target: object, key: string, via: string) => {
    const t = target as Loose;
    patches.push({ target: t, key, original: t[key] });
    t[key] = () => {
      throw record(via);
    };
  };

  patch(globalThis, "fetch", "fetch");
  patch(http, "request", "http.request");
  patch(http, "get", "http.get");
  patch(https, "request", "https.request");
  patch(https, "get", "https.get");
  patch(net.Socket.prototype, "connect", "net.Socket.connect");

  return {
    setCurrent(id) {
      current = id;
    },
    attempts,
    record,
    restore() {
      for (const p of patches.reverse()) p.target[p.key] = p.original;
      patches.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Fixtures

export interface Fixture {
  id: string;
  group: Group;
  state: string;
  city: string;
  truthEd: string;
  address: string;
  cityState: string;
}

function parseFixtureRows(raw: unknown, source: string, kind: "in_scope" | "out_of_scope"): Fixture[] {
  if (!Array.isArray(raw)) throw new Error(`${source}: expected a JSON array`);
  return raw.map((row, i) => {
    const ok = Array.isArray(row) && row.length === 6 && row.every((c) => typeof c === "string" && c.trim() !== "");
    if (!ok) throw new Error(`${source}: row ${i} is not [id, state, city, truth_ed, address, "City, ST"]`);
    const [id, state, , truthEd, address, cityState] = row as string[];
    if (!/^[^,]+,\s*[A-Za-z]{2}$/.test(cityState)) {
      throw new Error(`${source}: row ${i} (${id}) has a malformed "City, ST" field`);
    }
    let group: Group;
    if (kind === "out_of_scope") group = "out_of_scope";
    else if (state === "NY") group = "manhattan";
    else if (state === "MA") group = "boston";
    else throw new Error(`${source}: row ${i} (${id}) has state ${state}, expected NY or MA`);
    const i2 = cityState.lastIndexOf(",");
    return {
      id,
      group,
      state,
      city: cityState.slice(0, i2).trim(),
      truthEd,
      address,
      cityState,
    };
  });
}

/** The cache key for a fixture: street = address, city and state from "City, ST", no ZIP. */
export function fixtureCacheKey(f: Fixture): string {
  const i = f.cityState.lastIndexOf(",");
  return cacheKey({
    street: f.address,
    city: f.cityState.slice(0, i).trim(),
    state: f.cityState.slice(i + 1).trim().toUpperCase(),
    zip: null,
  });
}

// ---------------------------------------------------------------------------------------------
// Baseline

export interface ResultRow {
  id: string;
  group: Group;
  address: string;
  truth_ed: string;
  outcome: FixtureResult["outcome"];
  status: Status | null;
  tie_break: TieBreak | null;
  candidates: string[];
  /** null for out-of-scope fixtures */
  hit: boolean | null;
  truth_reason: ReasonCode | "no_outline" | null;
  /** Error text or cache shape for `error` and `not_cached`; otherwise null. */
  detail: string | null;
  /** 16.9: Block_Rule agreement for a Manhattan fixture that geocodes today on a numbered street; else null. */
  block_rule: BlockAgreement | null;
}

interface BaselineEntry {
  hit: boolean | null;
  status: Status | null;
  candidates: string[];
  tie_break: TieBreak | null;
}

export interface BaselineDoc {
  schema_version: 1;
  fixture_hashes: Record<string, string>;
  results: Record<string, BaselineEntry>;
  counts: { manhattan: { hits: number; total: number }; boston: { hits: number; total: number } };
}

type BaselineRead = { ok: true; baseline: BaselineDoc } | { ok: false; reason: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseBaseline(text: string): BaselineRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  if (!isRecord(raw)) return { ok: false, reason: "top level is not an object" };
  if (raw.schema_version !== BASELINE_SCHEMA_VERSION) return { ok: false, reason: "unsupported schema_version" };
  const hashes = raw.fixture_hashes;
  if (!isRecord(hashes) || !Object.values(hashes).every((h) => typeof h === "string")) {
    return { ok: false, reason: "fixture_hashes is not an object of strings" };
  }
  const results = raw.results;
  if (!isRecord(results)) return { ok: false, reason: "results is not an object" };
  for (const [id, e] of Object.entries(results)) {
    if (!isRecord(e) || !(e.hit === null || typeof e.hit === "boolean")) {
      return { ok: false, reason: `results.${id}.hit must be true, false or null` };
    }
  }
  return { ok: true, baseline: raw as unknown as BaselineDoc };
}

async function readBaseline(file: string): Promise<BaselineRead> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === "ENOENT" ? "file is missing" : `cannot be read (${code ?? "error"})` };
  }
  return parseBaseline(text);
}

function sha256(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function relName(paths: HarnessPaths, file: string): string {
  return path.relative(paths.repoRoot, file).split(path.sep).join("/");
}

// ---------------------------------------------------------------------------------------------
// Results

export type HarnessCheckName =
  | "fixture_hash"
  | "fixture_count"
  | "baseline_unavailable"
  | "dataset"
  | "city_state_coverage"
  | "network"
  | "results_write"
  | "baseline_write";

/** A failed check of the harness itself (not of the resolver's accuracy, which `score()` covers). */
export interface HarnessCheck {
  check: HarnessCheckName;
  ids: string[];
  detail: string;
}

export interface HarnessResult {
  exitCode: 0 | 1;
  /** Harness-level failed checks. The scoring checks are in `report.failed_checks`. */
  checks: HarnessCheck[];
  /** null when the run stopped before any address. */
  report: Report | null;
  rows: ResultRow[];
  addressesRun: number;
  networkAttempts: { fixtureId: string | null; via: string }[];
  baselineWritten: boolean;
  resultsWritten: boolean;
  /** The text printed (and written to resolver_eval_summary.txt). */
  summary: string;
}

class TimeoutError extends Error {}

/**
 * `cityStateCoverage` (10.18): runs `coverageDecision` on every fixture's `"City, ST"` text, with no network
 * and no cache. An in-scope fixture must give its city (NY: manhattan, MA: boston), an out-of-scope fixture none.
 * Returns the ids that disagree.
 */
export function cityStateCoverage(fixtures: readonly Fixture[], table: CoverageTable): string[] {
  const bad: string[] = [];
  for (const f of fixtures) {
    const d = coverageDecision(
      { address: f.address, house_number: "1", street: f.address, city: f.cityState, zip: null },
      table,
    );
    const want = f.group === "manhattan" ? "manhattan" : f.group === "boston" ? "boston" : null;
    const got = d.covered ? d.city : null;
    if (got !== want) bad.push(f.id);
  }
  return bad;
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms} ms`)), ms);
  });
  work.catch(() => {}); // a late rejection after the timeout must not become unhandled
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function truthReason(ds: Dataset, f: Fixture): ReasonCode | "no_outline" | null {
  if (f.group === "out_of_scope") return null;
  const o = ds.cities[f.group].byEd.get(f.truthEd);
  return o === undefined ? "no_outline" : o.reason;
}

// ---------------------------------------------------------------------------------------------
// Summary text

function pad(s: string, n: number, left = false): string {
  return left ? s.padEnd(n) : s.padStart(n);
}

export function formatSummary(report: Report | null, checks: readonly HarnessCheck[]): string {
  const out: string[] = [];
  if (report !== null) {
    const cols = ["hits", "total", "confident", "conf_hits", "conf_wrong", "side_point", "sp_conflict", "sp_confident", "hits<=4"];
    out.push(["group".padEnd(13), ...cols.map((c) => c.padStart(Math.max(c.length, 5)))].join(" "));
    for (const g of ["manhattan", "boston"] as const) {
      const r = report[g];
      const vals = [r.hits, r.total, r.confident, r.confident_hits, r.confident_wrong, r.side_point, r.side_point_conflict, r.side_point_confident, r.hits_le4];
      out.push([g.padEnd(13), ...vals.map((v, i) => pad(String(v), Math.max(cols[i].length, 5)))].join(" "));
    }
    const o = report.out_of_scope;
    const dashes = cols.slice(2).map((c) => pad("-", Math.max(c.length, 5)));
    out.push(
      ["out_of_scope".padEnd(13), pad("-", 5), pad(String(o.total), 5), ...dashes].join(" ") +
        `   (${o.not_covered}/${o.total} not_covered)`,
    );
    const f = report.floors;
    const t = report.boston_target;
    out.push(
      `floors: manhattan ${f.manhattan.hits}>=${f.manhattan.required} ${f.manhattan.pass ? "PASS" : "FAIL"}` +
        ` | boston ${f.boston.hits}>=${f.boston.required} ${f.boston.pass ? "PASS" : "FAIL"}` +
        ` | boston target ${t.required}: ${t.met ? "MET" : "NOT MET"}`,
    );
    out.push(`vanished addresses (reported only): man10 ${report.vanished.man10} | man19 ${report.vanished.man19}`);
    const br = report.block_rule;
    out.push(
      `block rule agreement (16.9, reported only): ${br.agreeing}/${br.evaluated} agree` +
        (br.percent === null ? "" : ` (${br.percent}%)`) +
        ` | disagreeing: ${br.disagreeing.length > 0 ? br.disagreeing.join(", ") : "none"}` +
        ` | excluded (no rule entry): ${br.excluded_count}${br.excluded.length > 0 ? ` (${br.excluded.join(", ")})` : ""}`,
    );
    for (const g of ["manhattan", "boston"] as const) {
      const misses = report[g].misses;
      if (misses.length > 0) out.push(`misses ${g}: ${misses.map((m) => `${m.id} (${m.reason ?? "exact outline"})`).join(", ")}`);
    }
  } else {
    out.push("no address was run");
  }
  const lines = [
    ...checks.map((c) => `${c.check}${c.ids.length > 0 ? ` [${c.ids.join(", ")}]` : ""}: ${c.detail}`),
    ...(report?.failed_checks ?? []).map((c) => `${c.check} [${c.ids.join(", ")}]: ${c.detail}`),
  ];
  if (lines.length === 0) {
    out.push("RESULT: PASS");
  } else {
    out.push("FAILED CHECKS:");
    for (const l of lines) out.push(`  ${l}`);
    out.push("RESULT: FAIL");
  }
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// The harness

/**
 * Runs the whole harness. Returns the exit code and what was done; throws only for a harness
 * crash (unreadable or malformed fixture files), which `main` maps to exit code 2.
 */
export async function runHarness(opts: HarnessOptions): Promise<HarnessResult> {
  const { paths } = opts;
  const log = opts.log ?? ((line: string) => console.log(line));
  const timeoutMs = opts.timeoutMs ?? ADDRESS_TIMEOUT_MS;
  const resolveFn = opts.resolveFn ?? resolve;
  const update = opts.updateBaseline === true;
  const started = performance.now();

  const checks: HarnessCheck[] = [];
  const rows: ResultRow[] = [];
  let report: Report | null = null;
  let addressesRun = 0;
  let baselineWritten = false;
  let resultsWritten = false;

  // 1. Network block, before anything else.
  const guard = installNetworkGuard();
  try {
    // 2a. Fixture bytes and hashes.
    const fixtureFiles = [paths.inScopeFixtures, paths.outOfScopeFixtures];
    const hashes: Record<string, string> = {};
    const texts: string[] = [];
    for (const file of fixtureFiles) {
      let bytes: Buffer;
      try {
        bytes = await readFile(file);
      } catch {
        throw new Error(`cannot read fixture file ${file}`);
      }
      hashes[relName(paths, file)] = sha256(bytes);
      texts.push(bytes.toString("utf8"));
    }

    // 2b. Baseline. Read only; created only by --update-baseline.
    const read = await readBaseline(paths.baseline);
    let baselineForScoring: BaselineLike = { results: {} };
    if (update) {
      // The Baseline is about to be replaced: nothing to compare with and nothing to check.
    } else if (!read.ok) {
      checks.push({
        check: "baseline_unavailable",
        ids: [],
        detail: `Baseline ${relName(paths, paths.baseline)} is unavailable (${read.reason}); not created. ` +
          `Hash and regression checks cannot run. After the floors pass, one approved --update-baseline run creates it`,
      });
    } else {
      baselineForScoring = read.baseline;
      const bad = Object.keys(hashes)
        .sort()
        .filter((name) => read.baseline.fixture_hashes[name] !== hashes[name]);
      if (bad.length > 0) {
        for (const name of bad) log(`fixture file changed since the Baseline: ${name}`);
        checks.push({
          check: "fixture_hash",
          ids: bad,
          detail: "fixture file hash differs from the Baseline; no address was run",
        });
        return await finish();
      }
    }

    // Fixtures.
    const fixtures = [
      ...parseFixtureRows(parseJson(texts[0], paths.inScopeFixtures), paths.inScopeFixtures, "in_scope"),
      ...parseFixtureRows(parseJson(texts[1], paths.outOfScopeFixtures), paths.outOfScopeFixtures, "out_of_scope"),
    ];
    if (opts.expectedFixtureCount !== undefined && fixtures.length !== opts.expectedFixtureCount) {
      checks.push({
        check: "fixture_count",
        ids: [],
        detail: `expected ${opts.expectedFixtureCount} fixture addresses, found ${fixtures.length}; no address was run`,
      });
      return await finish();
    }

    // 3. Dataset and Coverage_Table.
    const loadDataset = createDatasetLoader({ dataRoot: paths.dataRoot });
    let ds: Dataset;
    let coverage: Awaited<ReturnType<typeof loadCoverageTable>>;
    try {
      ds = await loadDataset();
      coverage = await loadCoverageTable(paths.coverage);
    } catch (e) {
      checks.push({
        check: "dataset",
        ids: [],
        detail: `${e instanceof Error ? e.message : "cannot load the dataset"}; no address was run`,
      });
      return await finish();
    }
    const outlineCount = ds.cities.manhattan.indexed.length + ds.cities.boston.indexed.length;
    if (outlineCount === 0) {
      checks.push({
        check: "dataset",
        ids: [],
        detail: "the Outline_Dataset contains no outlines; no address was run",
      });
      return await finish();
    }

    // 3b. City text with a state ("New York, NY") must be covered, without any network or cache (10.18).
    const cityStateBad = cityStateCoverage(fixtures, coverage);
    if (cityStateBad.length > 0) {
      checks.push({
        check: "city_state_coverage",
        ids: cityStateBad,
        detail: `coverageDecision on the "City, ST" text disagrees with the fixture scope for ${cityStateBad.length} fixture(s)`,
      });
    }

    // 4. Run the addresses, one at a time.
    const cache = new FileGeocodeCache({ path: paths.geocodeCache, readOnly: true });
    const loadBlockRule = createBlockRuleLoader({ dataRoot: paths.dataRoot });
    const deps: ResolverDeps = {
      dataset: loadDataset,
      coverage: async () => coverage,
      blockRule: loadBlockRule,
      cache,
      fetchGeocode: async () => {
        throw guard.record("geocoder fetch");
      },
    };
    const results: FixtureResult[] = [];
    for (const f of fixtures) {
      guard.setCurrent(f.id);
      const row: ResultRow = {
        id: f.id,
        group: f.group,
        address: f.address,
        truth_ed: f.truthEd,
        outcome: "ok",
        status: null,
        tie_break: null,
        candidates: [],
        hit: null,
        truth_reason: null,
        detail: null,
        block_rule: null,
      };
      let response: ResolveResponse | null = null;
      try {
        const shape = await cache.shapeOf(fixtureCacheKey(f));
        if (shape !== "geographies") {
          row.outcome = "not_cached";
          row.detail = shape === "missing" ? "no cache entry" : "cache entry is not a geographies response";
        } else {
          response = await withTimeout(
            resolveFn({ address: f.address, city: f.city }, deps),
            timeoutMs,
          );
        }
      } catch (e) {
        row.outcome = "error";
        row.detail = e instanceof Error ? e.message : "unknown error";
      }
      if (response !== null) {
        row.status = response.status;
        row.tie_break = response.tie_break;
        row.candidates = response.candidates.map((c) => c.ed);
      }
      if (f.group === "manhattan" && row.outcome === "ok") {
        row.block_rule = await blockRuleCheck(f, cache, await loadBlockRule());
      }
      if (f.group !== "out_of_scope") {
        row.hit = row.outcome === "ok" && row.candidates.includes(f.truthEd);
        row.truth_reason = row.hit ? null : truthReason(ds, f);
      }
      rows.push(row);
      results.push({
        id: f.id,
        group: f.group,
        truth_ed: f.truthEd,
        outcome: row.outcome,
        response:
          response === null
            ? null
            : { status: response.status, tie_break: response.tie_break, candidates: response.candidates.map((c) => ({ ed: c.ed })) },
        truth_reason: row.truth_reason,
        block_rule: row.block_rule,
      });
      addressesRun++;
    }
    guard.setCurrent(null);

    if (guard.attempts.length > 0) {
      const ids = [...new Set(guard.attempts.map((a) => a.fixtureId ?? "(none)"))];
      checks.push({
        check: "network",
        ids,
        detail: `outbound network attempt blocked (${[...new Set(guard.attempts.map((a) => a.via))].join(", ")})`,
      });
    }

    // 5. Score.
    report = score(results, baselineForScoring);

    // Baseline update, only on request and only from a complete, network-free run.
    if (update) {
      const complete =
        results.every((r) => r.outcome === "ok") && guard.attempts.length === 0;
      if (!complete) {
        checks.push({
          check: "baseline_write",
          ids: results.filter((r) => r.outcome !== "ok").map((r) => r.id),
          detail: "Baseline not updated: the run was incomplete (not_cached, error or network attempt)",
        });
      } else {
        try {
          await writeBaseline(paths.baseline, buildBaseline(hashes, rows, report));
          baselineWritten = true;
        } catch (e) {
          checks.push({
            check: "baseline_write",
            ids: [],
            detail: `cannot write ${relName(paths, paths.baseline)}: ${e instanceof Error ? e.message : "error"}`,
          });
        }
      }
    }
    return await finish();
  } finally {
    guard.restore();
  }

  /** Writes the results (when a run happened), prints the summary and builds the result. */
  async function finish(): Promise<HarnessResult> {
    if (report !== null) {
      try {
        await mkdir(paths.resultsDir, { recursive: true });
        const json = JSON.stringify({ schema_version: 1, checks, report, rows }, null, 2) + "\n";
        await writeFile(path.join(paths.resultsDir, "resolver_eval.json"), json, "utf8");
        await writeFile(
          path.join(paths.resultsDir, "resolver_eval_summary.txt"),
          formatSummary(report, checks),
          "utf8",
        );
        resultsWritten = true;
      } catch (e) {
        checks.push({
          check: "results_write",
          ids: [],
          detail: `cannot write results to ${paths.resultsDir}: ${e instanceof Error ? e.message : "error"}`,
        });
      }
    }
    const summary = formatSummary(report, checks);
    log(summary.trimEnd());
    log(`${addressesRun} address(es) in ${((performance.now() - started) / 1000).toFixed(1)} s`);
    const failed = checks.length > 0 || (report !== null && !report.pass);
    return {
      exitCode: failed ? 1 : 0,
      checks,
      report,
      rows,
      addressesRun,
      networkAttempts: [...guard.attempts],
      baselineWritten,
      resultsWritten,
      summary,
    };
  }
}

/**
 * 16.9 for one Manhattan fixture: the geocoded point is the first match left by the flip filter, as the
 * resolver uses it. Null when the address does not geocode today or is not on a numbered E/W street.
 */
async function blockRuleCheck(f: Fixture, cache: FileGeocodeCache, br: BlockRule | null): Promise<BlockAgreement | null> {
  const v = validate({ address: f.address, city: f.city });
  if (!v.ok) return null;
  const entry = await cache.get(fixtureCacheKey(f));
  if (entry === null) return null;
  const m = flipFilter(entry.matches, requestedDirection(v.request.street))[0];
  if (m === undefined) return null;
  return blockAgreement(br, v.request.street, v.request.house_number, { lat: m.lat, lon: m.lon });
}

function parseJson(text: string, source: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${source}: not valid JSON`);
  }
}

function buildBaseline(hashes: Record<string, string>, rows: readonly ResultRow[], report: Report): BaselineDoc {
  const sortedHashes: Record<string, string> = {};
  for (const k of Object.keys(hashes).sort()) sortedHashes[k] = hashes[k];
  const results: Record<string, BaselineEntry> = {};
  for (const r of rows) {
    results[r.id] = { hit: r.hit, status: r.status, candidates: r.candidates, tie_break: r.tie_break };
  }
  return {
    schema_version: BASELINE_SCHEMA_VERSION,
    fixture_hashes: sortedHashes,
    results,
    counts: {
      manhattan: { hits: report.manhattan.hits, total: report.manhattan.total },
      boston: { hits: report.boston.hits, total: report.boston.total },
    },
  };
}

async function writeBaseline(file: string, doc: BaselineDoc): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(doc, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

// ---------------------------------------------------------------------------------------------
// Command line

/** `--data-root <dir>`: evaluate outlines (and block rule) from another directory, e.g. a rebuild under
 *  tests/results/tmp/, instead of data/. `--results-dir <dir>`: write resolver_eval.* there. Neither writes data/. */
export function parseArgs(
  argv: readonly string[],
): { updateBaseline: boolean; dataRoot?: string; resultsDir?: string } | string {
  const out: { updateBaseline: boolean; dataRoot?: string; resultsDir?: string } = { updateBaseline: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--update-baseline") out.updateBaseline = true;
    else if (a === "--data-root" || a === "--results-dir") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return `${a} needs a directory`;
      if (a === "--data-root") out.dataRoot = v;
      else out.resultsDir = v;
    } else return `unknown argument(s): ${a}. Supported: --update-baseline, --data-root <dir>, --results-dir <dir>`;
  }
  return out;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    console.error(args);
    return 2;
  }
  if (args.updateBaseline && args.dataRoot !== undefined) {
    console.error("--update-baseline cannot be combined with --data-root (the Baseline describes data/outlines)");
    return 2;
  }
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  try {
    const paths = defaultPaths(repoRoot);
    if (args.dataRoot !== undefined) paths.dataRoot = path.resolve(args.dataRoot);
    if (args.resultsDir !== undefined) paths.resultsDir = path.resolve(args.resultsDir);
    const result = await runHarness({
      paths,
      updateBaseline: args.updateBaseline,
      expectedFixtureCount: EXPECTED_FIXTURE_COUNT,
    });
    return result.exitCode;
  } catch (e) {
    console.error(`harness crashed: ${e instanceof Error ? e.message : "unknown error"}`);
    return 2;
  }
}

// Runs only when this file is the entry point (`tsx scripts/eval-resolver.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`harness crashed: ${e instanceof Error ? e.message : "unknown error"}`);
      process.exitCode = 2;
    },
  );
}
