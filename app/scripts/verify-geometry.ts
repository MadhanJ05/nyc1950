// Offline Line_Geometry verification on the cached Page images (page-reader task 24.16, design 23.2, Req 20.1-20.5, 20.12).
// FREE AND OFFLINE: no network, no model call, no environment variable. Reads the committed page list
// (tests/fixtures/geometry_pages.json) and the cached images under data/cache/pages/, nothing else.
//
//     npm --prefix app run verify:geometry            # the committed list
//     npm --prefix app run verify:geometry -- --all   # every page in the cache (per-state report only widens; both checks still run)
//     options: --list <path>  --cache <dir>  --nara <dir>
//
// Check A (Req 20.1), on sheet 7 of ED 31-533, on the computeGeometry result and on the Calibrated_Geometry:
//   lines 1-14 centred within 0.4 points of 28.5 + (n - 1) * 1.283, line 1 top at or below 27.0%.
// Check B (Req 20.2), on every present page: 30 ordered bands inside the page, 29 pitches in 1.155-1.411%, line 1 centre
//   in range, and the Geometry_Confidence test (Req 19.4) re-checked from the diagnostics when the source is `detected`.
//   An image that cannot be decoded counts as failed.
// A missing page is skipped and named, never counted as passed. A failure line names the ED, file, check, line, expected
// and found value; the run continues; the exit status is non-zero.
//
// Importing this module has no side effects; main() runs only when this file is the entry point.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  GEOMETRY_CONSTANTS,
  LINE_COUNT,
  calibratedGeometry,
  computeGeometry,
  type GeometryDiagnostics,
  type GrayImage,
  type PageGeometry,
} from "../src/lib/reader/lineGeometry";

const APP_ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPO_ROOT = path.resolve(APP_ROOT, "..");
export const DEFAULT_LIST_PATH = path.join(REPO_ROOT, "tests", "fixtures", "geometry_pages.json");
export const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, "data", "cache", "pages");
export const DEFAULT_NARA_DIR = path.join(REPO_ROOT, "data", "nara");

/** The page of Check A: Manhattan ED 31-533, sheet 7 (the coordinator's hand measurement, Req 20.1). */
export const SHEET7 = { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" } as const;

/**
 * The numbers of Requirements 20.1 and 20.2 that are the coordinator's own measurement, written out here on purpose, so
 * that a change of the detector's constants cannot move the yardstick it is measured with. The pitch range of Check B
 * and the Geometry_Confidence thresholds are read from `GEOMETRY_CONSTANTS.confidence` (not retyped): Req 20.2 uses the
 * same 1.155%-1.411% as Req 19.4, and Check B re-applies the confidence test.
 */
export const YARDSTICK = {
  handLine1Pct: 28.5,
  handPitchPct: 1.283,
  checkALines: 14,
  checkATolerancePct: 0.4,
  checkALine1TopMinPct: 27.0,
  line1TolerancePct: 3.0,
  minVerified: 10,
  detectedTargetShare: 0.9,
} as const;

const EPS = 1e-9;
/** States of the four target cities (Manhattan, Boston, Chicago, Detroit), by the state in the file name. */
export const TARGET_STATES = ["New_York", "Massachusetts", "Illinois", "Michigan"] as const;
export const PRODUCT_STATES = ["New_York", "Massachusetts"] as const;
export const OTHER_TARGET_STATES = ["Illinois", "Michigan"] as const;

export interface ListedPage {
  ed: string;
  file: string;
  note?: string;
}

export interface Failure {
  ed: string;
  file: string;
  check: string;
  /** Line number 1-30, or null when the check is about the whole page. */
  line: number | null;
  expected: string;
  found: string;
}

export interface PageReport {
  ed: string;
  file: string;
  state: string;
  outcome: "verified" | "skipped" | "undecodable";
  source?: "detected" | "calibrated";
  line1Pct?: number;
  pitchPct?: number;
  /** Why a calibrated page fell back: the confidence conditions that failed (from the diagnostics). */
  reasons: string[];
  /** A `detected` page whose line 1 is further than 3.0 points from 28.5% (legitimate inside the 22.0-35.0% confidence range). */
  outsideHandRange?: boolean;
}

export interface Rate {
  detected: number;
  verified: number;
  /** detected / verified, or null when no page was verified. */
  share: number | null;
}

export type VerifyStatus = "passed" | "incomplete" | "failed";

export interface VerifyResult {
  pages: PageReport[];
  perState: Record<string, { detected: number; calibrated: number }>;
  skipped: string[];
  failures: Failure[];
  verified: number;
  /** Check A could not run because sheet 7 is not among the verified pages. */
  checkAMissing: boolean;
  status: VerifyStatus;
  rates: { target: Rate; product: Rate; otherTarget: Rate };
  warnings: string[];
}

export interface VerifyOptions {
  listPath: string;
  cacheDir: string;
  /** Verify every .jpg in `cacheDir` instead of the list. */
  all?: boolean;
  /** Directory of the NARA metadata (`*.json`), used only to name the ED of a page in `all` mode. Optional. */
  naraDir?: string;
  /** Replaces computeGeometry (a test seam: the default is the real detector). */
  compute?: (img: GrayImage) => { geometry: PageGeometry; rules: number; diagnostics: GeometryDiagnostics | null };
}

/** `43290879-New_York-009353-0008.jpg` gives `New_York`. */
export function stateOfFile(file: string): string {
  const m = /^\d+-(.+)-\d{6}-\d{4}\.[A-Za-z]+$/.exec(file);
  return m ? m[1] : "unknown";
}

export function readPageList(listPath: string): ListedPage[] {
  const raw = JSON.parse(readFileSync(listPath, "utf8")) as { schema_version?: unknown; pages?: unknown };
  if (raw.schema_version !== 1 || !Array.isArray(raw.pages)) throw new Error(`${listPath}: expected {schema_version: 1, pages: [...]}`);
  return raw.pages.map((p, i) => {
    const e = p as Partial<ListedPage>;
    if (typeof e.ed !== "string" || typeof e.file !== "string" || !e.ed || !e.file) throw new Error(`${listPath}: page ${i} needs "ed" and "file"`);
    return { ed: e.ed, file: e.file, note: typeof e.note === "string" ? e.note : undefined };
  });
}

/** file name -> ED ID, from the NARA metadata. Empty when the directory is absent. */
export function edIndexFromNara(naraDir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(naraDir)) return out;
  for (const name of readdirSync(naraDir).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const doc = JSON.parse(readFileSync(path.join(naraDir, name), "utf8")) as {
        "county/city"?: { enumeration?: { ed?: string; schedule_image?: { files?: string[] } }[] }[];
      };
      for (const c of doc["county/city"] ?? []) {
        for (const e of c.enumeration ?? []) for (const f of e.schedule_image?.files ?? []) if (e.ed) out.set(f, e.ed);
      }
    } catch {
      // A damaged metadata file only costs the ED label of --all output.
    }
  }
  return out;
}

/**
 * Decodes an image the way the route does (`decodeGray` in src/lib/reader/geometryOps.ts: removeAlpha, grayscale, raw,
 * one channel). Kept here so that this script does not import the cache or the model code; geometryVerify.test.ts checks
 * that both give the same raster.
 */
export async function decodeGrayFile(file: string): Promise<GrayImage> {
  const { data, info } = await sharp(readFileSync(file)).removeAlpha().grayscale().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 1 || info.width < 1 || info.height < 1 || data.length !== info.width * info.height) {
    throw new Error("not a single-channel raster");
  }
  return { width: info.width, height: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

const centrePct = (b: { top: number; bottom: number }): number => ((b.top + b.bottom) / 2) * 100;
const f3 = (v: number): string => (Number.isFinite(v) ? v.toFixed(3) : String(v));

/** One confidence condition that does not hold, from the diagnostics (Req 19.4). */
export interface ConfidenceMiss {
  name: string;
  expected: string;
  found: string;
}

/**
 * Re-applies the Geometry_Confidence test (Req 19.4, design 22.3 step 7) to the diagnostics. The thresholds are
 * GEOMETRY_CONSTANTS.confidence, the same numbers computeGeometry uses. Returns the conditions that do not hold.
 */
export function confidenceMisses(d: GeometryDiagnostics): ConfidenceMiss[] {
  const C = GEOMETRY_CONSTANTS.confidence;
  const out: ConfidenceMiss[] = [];
  const num = (v: number): string => (Number.isInteger(v) ? String(v) : f3(v));
  const atLeast = (name: string, v: number, min: number) => {
    if (!(v >= min)) out.push({ name, expected: `>= ${min}`, found: num(v) });
  };
  const atMost = (name: string, v: number, max: number) => {
    if (!(v <= max)) out.push({ name, expected: `<= ${max}`, found: f3(v) });
  };
  const between = (name: string, v: number, min: number, max: number) => {
    if (!(v >= min && v <= max)) out.push({ name, expected: `${min}..${max}`, found: f3(v) });
  };
  atLeast("rules", d.rules, C.minRules);
  atLeast("interior", d.interior, C.minInterior);
  atMost("exterior", d.exterior, C.maxExterior);
  atLeast("margin", d.margin, C.minMargin);
  atMost("residual", d.maxResidual, C.maxResidualPitch);
  between("pitch", d.pitchPct, C.pitchMinPct, C.pitchMaxPct);
  between("line1", d.line1Pct, C.line1MinPct, C.line1MaxPct);
  atLeast("edgeStrength", d.edgeStrength, C.minEdgeStrength);
  between("edgePos", d.edgePosPitch, C.edgePosMinPitch, C.edgePosMaxPitch);
  atMost("edgeRival", d.edgeRivalRatio, C.maxRivalRatio);
  atMost("tilt", d.tiltPitch, C.maxTiltPitch);
  return out;
}

const describeMiss = (m: ConfidenceMiss): string => `${m.name} ${m.found} (needs ${m.expected})`;

/** Check A (Req 20.1) on one geometry. `label` names which geometry: `computed` or `calibrated`. */
export function checkA(ed: string, file: string, label: "computed" | "calibrated", geometry: PageGeometry): Failure[] {
  const Y = YARDSTICK;
  const out: Failure[] = [];
  const fail = (check: string, line: number | null, expected: string, found: string) => out.push({ ed, file, check: `A.${label}.${check}`, line, expected, found });
  if (!Array.isArray(geometry.bands) || geometry.bands.length < Y.checkALines) {
    fail("bands", null, `${LINE_COUNT} bands`, `${geometry.bands?.length ?? 0} bands`);
    return out;
  }
  for (let n = 1; n <= Y.checkALines; n++) {
    const want = Y.handLine1Pct + (n - 1) * Y.handPitchPct;
    const got = centrePct(geometry.bands[n - 1]);
    if (!(Math.abs(got - want) <= Y.checkATolerancePct + EPS)) fail("centre", n, `${f3(want)} +- ${Y.checkATolerancePct}`, f3(got));
  }
  const top = geometry.bands[0].top * 100;
  if (!(top >= Y.checkALine1TopMinPct - EPS)) fail("top", 1, `>= ${Y.checkALine1TopMinPct}`, f3(top));
  return out;
}

/** Check B (Req 20.2) on the bands and, for a detected page, on the diagnostics. */
export function checkB(ed: string, file: string, geometry: PageGeometry, diagnostics: GeometryDiagnostics | null): Failure[] {
  const Y = YARDSTICK;
  const { pitchMinPct, pitchMaxPct } = GEOMETRY_CONSTANTS.confidence;
  const out: Failure[] = [];
  const fail = (check: string, line: number | null, expected: string, found: string) => out.push({ ed, file, check: `B.${check}`, line, expected, found });
  const bands = geometry.bands;
  if (!Array.isArray(bands) || bands.length !== LINE_COUNT) {
    fail("bands", null, `${LINE_COUNT} bands`, `${Array.isArray(bands) ? bands.length : "no"} bands`);
    return out;
  }
  const inside = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
  bands.forEach((b, i) => {
    const ok = inside(b.left) && inside(b.right) && inside(b.top) && inside(b.bottom) && b.left < b.right && b.top < b.bottom;
    if (!ok) fail("inside", i + 1, "0 <= left < right <= 1 and 0 <= top < bottom <= 1", JSON.stringify(b));
  });
  const centres = bands.map(centrePct);
  for (let n = 1; n < LINE_COUNT; n++) {
    const gap = centres[n] - centres[n - 1];
    if (!(gap > 0)) fail("order", n + 1, `centre of line ${n + 1} below line ${n}`, `${f3(centres[n])} after ${f3(centres[n - 1])}`);
    else if (!(gap >= pitchMinPct - 1e-6 && gap <= pitchMaxPct + 1e-6)) {
      fail("pitch", n + 1, `${pitchMinPct}..${pitchMaxPct} (line ${n} to line ${n + 1})`, f3(gap));
    }
  }
  // Line 1 centre. A calibrated page must be within 3.0 points of 28.5%. A detected page may start anywhere in the
  // Geometry_Confidence range (Req 19.4: 22.0%-35.0%); the 89 verified cached pages go from 22.9% to 32.8%.
  const c1 = centres[0];
  if (geometry.source === "detected") {
    const C = GEOMETRY_CONSTANTS.confidence;
    if (!(c1 >= C.line1MinPct - 1e-6 && c1 <= C.line1MaxPct + 1e-6)) fail("line1", 1, `${C.line1MinPct}..${C.line1MaxPct} (detected)`, f3(c1));
  } else if (!(Math.abs(c1 - Y.handLine1Pct) <= Y.line1TolerancePct + EPS)) {
    fail("line1", 1, `${Y.handLine1Pct} +- ${Y.line1TolerancePct} (calibrated)`, f3(c1));
  }
  if (geometry.source === "detected") {
    if (diagnostics === null) fail("confidence", null, "diagnostics of a detected page", "none");
    else for (const m of confidenceMisses(diagnostics)) fail(`confidence.${m.name}`, null, m.expected, m.found);
  }
  return out;
}

function rateOver(pages: PageReport[], states: readonly string[]): Rate {
  const set = new Set(states);
  const mine = pages.filter((p) => p.outcome === "verified" && set.has(p.state));
  const detected = mine.filter((p) => p.source === "detected").length;
  return { detected, verified: mine.length, share: mine.length === 0 ? null : detected / mine.length };
}

/**
 * Verifies the listed pages (or, with `all`, every image of the cache). Never throws for a bad image (that is a failure
 * line); throws only for an unreadable list file or an unreadable cache directory.
 */
export async function verifyGeometryPages(opts: VerifyOptions): Promise<VerifyResult> {
  const compute = opts.compute ?? computeGeometry;
  let entries: ListedPage[];
  if (opts.all) {
    const eds = edIndexFromNara(opts.naraDir ?? DEFAULT_NARA_DIR);
    const files = existsSync(opts.cacheDir) ? readdirSync(opts.cacheDir).filter((n) => /\.jpe?g$/i.test(n)).sort() : [];
    entries = files.map((file) => ({ ed: eds.get(file) ?? "?", file }));
  } else {
    entries = readPageList(opts.listPath);
  }

  const pages: PageReport[] = [];
  const failures: Failure[] = [];
  const skipped: string[] = [];
  let checkARan = false;

  for (const entry of entries) {
    const report: PageReport = { ed: entry.ed, file: entry.file, state: stateOfFile(entry.file), outcome: "skipped", reasons: [] };
    pages.push(report);
    const full = path.join(opts.cacheDir, entry.file);
    if (!existsSync(full)) {
      skipped.push(entry.file);
      continue;
    }
    let gray: GrayImage;
    try {
      gray = await decodeGrayFile(full);
    } catch (e) {
      report.outcome = "undecodable";
      failures.push({ ed: entry.ed, file: entry.file, check: "B.decode", line: null, expected: "a decodable image", found: e instanceof Error ? e.message : "undecodable" });
      continue;
    }
    const result = compute(gray);
    const geometry = result.geometry;
    report.outcome = "verified";
    report.source = geometry.source;
    if (Array.isArray(geometry.bands) && geometry.bands.length === LINE_COUNT) {
      report.line1Pct = centrePct(geometry.bands[0]);
      report.pitchPct = centrePct(geometry.bands[1]) - centrePct(geometry.bands[0]);
    }
    if (geometry.source === "calibrated") {
      report.reasons = result.diagnostics === null ? ["no rule profile or no fit (no diagnostics)"] : confidenceMisses(result.diagnostics).map(describeMiss);
      if (result.diagnostics !== null && report.reasons.length === 0) report.reasons = ["no confidence condition failed (diagnostics disagree with the source)"];
    } else if (report.line1Pct !== undefined && Math.abs(report.line1Pct - YARDSTICK.handLine1Pct) > YARDSTICK.line1TolerancePct + EPS) {
      report.outsideHandRange = true;
    }
    if (entry.file === SHEET7.file) {
      checkARan = true;
      failures.push(...checkA(entry.ed, entry.file, "computed", geometry));
      failures.push(...checkA(entry.ed, entry.file, "calibrated", calibratedGeometry()));
    }
    failures.push(...checkB(entry.ed, entry.file, geometry, result.diagnostics));
  }

  const verifiedPages = pages.filter((p) => p.outcome === "verified");
  const perState: VerifyResult["perState"] = {};
  for (const p of verifiedPages) {
    const s = (perState[p.state] ??= { detected: 0, calibrated: 0 });
    if (p.source === "detected") s.detected++;
    else s.calibrated++;
  }
  const rates = { target: rateOver(pages, TARGET_STATES), product: rateOver(pages, PRODUCT_STATES), otherTarget: rateOver(pages, OTHER_TARGET_STATES) };
  const warnings: string[] = [];
  if (rates.target.share !== null && rates.target.share < YARDSTICK.detectedTargetShare) {
    warnings.push(
      `WARNING: detected share ${pct(rates.target.share)} (${rates.target.detected}/${rates.target.verified}) on the Manhattan, Boston, Chicago and Detroit pages is below the ${pct(YARDSTICK.detectedTargetShare)} target (design 22.3; a warning, not a failure)`,
    );
  }
  const checkAMissing = !checkARan;
  let status: VerifyStatus;
  if (failures.length > 0) status = "failed";
  else if (verifiedPages.length < YARDSTICK.minVerified || checkAMissing) status = "incomplete";
  else status = "passed";
  return { pages, perState, skipped, failures, verified: verifiedPages.length, checkAMissing, status, rates, warnings };
}

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;

export function formatFailure(f: Failure): string {
  return `FAIL ED ${f.ed} ${f.file} check ${f.check} line ${f.line ?? "-"} expected ${f.expected} found ${f.found}`;
}

function rateLine(label: string, r: Rate): string {
  return r.share === null ? `  ${label}: no verified pages` : `  ${label}: detected ${r.detected} of ${r.verified} (${pct(r.share)})`;
}

/** The text the CLI prints. */
export function formatReport(result: VerifyResult, opts: { all?: boolean } = {}): string[] {
  const out: string[] = [];
  out.push(opts.all ? `Geometry verification, every cached page (${result.pages.length} files)` : `Geometry verification, committed page list (${result.pages.length} pages)`);
  for (const p of result.pages) {
    if (p.outcome === "verified") {
      const extra = p.source === "detected" && p.outsideHandRange ? "  [line 1 outside 28.5 +- 3.0, inside the 22.0-35.0 confidence range]" : "";
      out.push(`  ${p.source!.padEnd(10)} ${p.state.padEnd(20)} ED ${p.ed.padEnd(10)} ${p.file}  line1 ${f3(p.line1Pct ?? NaN)}% pitch ${f3(p.pitchPct ?? NaN)}%${extra}`);
    } else if (p.outcome === "undecodable") {
      out.push(`  UNDECODABLE ${p.state.padEnd(18)} ED ${p.ed.padEnd(10)} ${p.file}`);
    } else {
      out.push(`  skipped    ${p.state.padEnd(20)} ED ${p.ed.padEnd(10)} ${p.file}  (not in the cache; not counted as passed)`);
    }
  }
  if (result.skipped.length) {
    out.push(`Skipped (${result.skipped.length}), absent from the cache, no network request made:`);
    for (const f of result.skipped) out.push(`  ${f}`);
  }
  out.push("Per state (verified pages):");
  for (const s of Object.keys(result.perState).sort()) out.push(`  ${s.padEnd(22)} detected ${String(result.perState[s].detected).padStart(3)}  calibrated ${String(result.perState[s].calibrated).padStart(3)}`);
  out.push("Detected share (verified pages):");
  out.push(rateLine("Manhattan + Boston + Chicago + Detroit (New York, Massachusetts, Illinois, Michigan)", result.rates.target));
  out.push(rateLine("Product, New York + Massachusetts", result.rates.product));
  out.push(rateLine("Illinois + Michigan", result.rates.otherTarget));
  for (const w of result.warnings) out.push(w);
  const cal = result.pages.filter((p) => p.outcome === "verified" && p.source === "calibrated");
  if (cal.length) {
    out.push(`Fallback reasons (${cal.length} calibrated pages, from the diagnostics):`);
    for (const p of cal) out.push(`  ${p.state} ED ${p.ed} ${p.file}: ${p.reasons.join("; ")}`);
  }
  const wide = result.pages.filter((p) => p.outsideHandRange);
  if (wide.length) {
    out.push(`Detected pages with line 1 more than 3.0 points from 28.5% (${wide.length}; legitimate, inside the 22.0%-35.0% range of Req 19.4):`);
    for (const p of wide) out.push(`  ${p.state} ED ${p.ed} ${p.file}: line 1 centre ${f3(p.line1Pct ?? NaN)}%`);
  }
  for (const f of result.failures) out.push(formatFailure(f));
  if (result.checkAMissing) out.push("Check A did not run: sheet 7 of ED 31-533 (" + SHEET7.file + ") is not among the verified pages.");
  if (result.status === "incomplete") {
    out.push(`Status: incomplete (${result.verified} pages verified, at least ${YARDSTICK.minVerified} and sheet 7 are needed); exit status 0`);
  } else {
    out.push(`Status: ${result.status} (${result.verified} pages verified, ${result.failures.length} failures)`);
  }
  return out;
}

/** `--all`, `--list <path>`, `--cache <dir>`, `--nara <dir>`; anything else is an error. */
export function parseArgs(argv: string[]): { all: boolean; listPath: string; cacheDir: string; naraDir: string } {
  const out = { all: false, listPath: DEFAULT_LIST_PATH, cacheDir: DEFAULT_CACHE_DIR, naraDir: DEFAULT_NARA_DIR };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") out.all = true;
    else if ((a === "--list" || a === "--cache" || a === "--nara") && argv[i + 1]) {
      const v = path.resolve(argv[++i]);
      if (a === "--list") out.listPath = v;
      else if (a === "--cache") out.cacheDir = v;
      else out.naraDir = v;
    } else throw new Error(`usage: verify-geometry [--all] [--list <path>] [--cache <dir>] [--nara <dir>] (got ${argv.join(" ")})`);
  }
  return out;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  let result: VerifyResult;
  try {
    result = await verifyGeometryPages(args);
  } catch (e) {
    console.error(`verify-geometry: ${(e as Error).message}`);
    return 2;
  }
  for (const line of formatReport(result, { all: args.all })) console.log(line);
  return result.status === "failed" ? 1 : 0;
}

// Runs only when this file is the entry point (`tsx scripts/verify-geometry.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
