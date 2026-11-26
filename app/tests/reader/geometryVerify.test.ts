// Offline geometry verification (page-reader task 24.16, design 23.1 and 23.2, Req 20.1-20.5, 20.10, 20.12).
// Part 1 runs verifyGeometryPages on the committed list and the local page cache (`failed` fails, `incomplete` is logged,
// so a fresh clone without the cache stays green). Part 2 runs it on generated pages in a temp cache under
// tests/results/tmp/. No network and no model call (the money guard is installed for every test run); the Answer_Keys,
// Recorded_Responses and baselines are hashed before and after.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_CACHE_DIR,
  DEFAULT_LIST_PATH,
  SHEET7,
  YARDSTICK,
  checkA,
  checkB,
  confidenceMisses,
  decodeGrayFile,
  edIndexFromNara,
  formatFailure,
  formatReport,
  parseArgs,
  readPageList,
  stateOfFile,
  verifyGeometryPages,
} from "../../scripts/verify-geometry";
import { decodeGray } from "../../src/lib/reader/geometryOps";
import {
  GEOMETRY_CONSTANTS,
  calibratedGeometry,
  computeGeometry,
  gridBands,
  type GeometryDiagnostics,
  type GrayImage,
  type PageGeometry,
} from "../../src/lib/reader/lineGeometry";
import { blankPage, drawSyntheticPage, ruleSubset } from "./helpers/syntheticPage";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const TMP_ROOT = path.join(REPO, "tests", "results", "tmp");

// ---- hashes of everything that must stay untouched (Req 20.10) ----
function protectedFiles(): string[] {
  const out: string[] = [];
  for (const dir of [path.join(REPO, "tests", "baselines"), path.join(REPO, "tests", "fixtures")]) {
    for (const name of readdirSync(dir).sort()) {
      // The page list is this task's own file and not an answer key.
      if (name.endsWith(".json") && name !== "geometry_pages.json") out.push(path.join(dir, name));
    }
  }
  return out;
}
const hashAll = (): Record<string, string> =>
  Object.fromEntries(protectedFiles().map((f) => [path.relative(REPO, f), createHash("sha256").update(readFileSync(f)).digest("hex")]));
let hashesBefore: Record<string, string> = {};

let scratch = "";
beforeAll(() => {
  hashesBefore = hashAll();
  mkdirSync(TMP_ROOT, { recursive: true });
  scratch = mkdtempSync(path.join(TMP_ROOT, "verify-geometry-test-"));
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  expect(hashAll()).toEqual(hashesBefore);
});

describe("answer keys, recordings and baselines are only read", () => {
  it("are hashed (the check is not vacuous)", () => {
    const names = Object.keys(hashesBefore);
    expect(names).toContain("tests/fixtures/house_numbers_key.json");
    expect(names).toContain("tests/fixtures/households_key.json");
    expect(names).toContain("tests/baselines/reader_baseline.json");
    expect(names).toContain("tests/baselines/pages_haiku_nyc_boston.json");
    expect(names).not.toContain("tests/fixtures/geometry_pages.json");
  });
});

// ---- the committed list ----
describe("tests/fixtures/geometry_pages.json (design 23.1)", () => {
  const list = readPageList(DEFAULT_LIST_PATH);
  const raw = JSON.parse(readFileSync(DEFAULT_LIST_PATH, "utf8"));

  it("has schema_version 1 and at least 10 distinct pages, sheet 7 first", () => {
    expect(raw.schema_version).toBe(1);
    expect(Object.keys(raw).sort()).toEqual(["pages", "schema_version"]);
    expect(list.length).toBeGreaterThanOrEqual(10);
    expect(new Set(list.map((p) => p.file)).size).toBe(list.length);
    expect(list[0]).toMatchObject({ ed: SHEET7.ed, file: SHEET7.file });
    for (const p of raw.pages) expect(Object.keys(p).sort()).toEqual(["ed", "file", "note"]);
  });

  it("covers the pages the task names, in order, and at least 6 New York or Massachusetts pages", () => {
    const files = list.map((p) => p.file);
    expect(files.slice(1, 4)).toEqual([
      "43290879-Illinois-157517-0002.jpg",
      "43290879-Michigan-099750-0002.jpg",
      "43290879-Michigan-099750-0005.jpg",
    ]);
    expect(files[4]).toBe("43290879-Massachusetts-170358-0011.jpg");
    const states = list.map((p) => stateOfFile(p.file));
    for (const s of ["New_York", "Massachusetts", "Illinois", "Michigan"]) expect(states.slice(5)).toContain(s);
    expect(states.filter((s) => s === "New_York" || s === "Massachusetts").length).toBeGreaterThanOrEqual(6);
    expect(list.length - 5 - 4).toBeGreaterThanOrEqual(2); // two or more pages besides the nine named ones
  });

  it("names the three households_key.json pages as the NARA metadata does (image index n is files[n])", () => {
    const naraDir = path.join(REPO, "data", "nara");
    if (!existsSync(naraDir)) {
      console.info("data/nara is absent: the key-page file names are not re-resolved");
      return;
    }
    const pageKey = JSON.parse(readFileSync(path.join(REPO, "tests/fixtures/house_numbers_key.json"), "utf8"));
    const households = JSON.parse(readFileSync(path.join(REPO, "tests/fixtures/households_key.json"), "utf8"));
    const stateFile: Record<string, string> = { il: "il", mi: "mi" };
    const docs = new Map<string, ReturnType<typeof JSON.parse>>(); // each state's metadata (30 MB) is parsed once, not once per sheet
    const naraDoc = (st: string) => {
      if (!docs.has(st)) docs.set(st, JSON.parse(readFileSync(path.join(naraDir, `${st}.json`), "utf8")));
      return docs.get(st);
    };
    const expected = Object.keys(households).map((sheet) => {
      const { ed, idx } = pageKey[sheet] as { ed: string; idx: number };
      const doc = naraDoc(stateFile[sheet.slice(0, 2)]);
      for (const c of doc["county/city"]) for (const e of c.enumeration) if (e.ed === ed) return { ed, file: e.schedule_image.files[idx] as string };
      throw new Error(`ED ${ed} not in the metadata`);
    });
    expect(expected).toHaveLength(3);
    for (const e of expected) expect(list).toContainEqual(expect.objectContaining(e));
    // And the ED of every listed page is the ED the metadata gives for that file.
    const eds = edIndexFromNara(naraDir);
    for (const p of list) expect(eds.get(p.file)).toBe(p.ed);
  });

  it("names only files that are in the page cache (when the cache is present)", () => {
    if (!existsSync(DEFAULT_CACHE_DIR)) {
      console.info("data/cache/pages is absent: list files not checked");
      return;
    }
    const missing = list.filter((p) => !existsSync(path.join(DEFAULT_CACHE_DIR, p.file))).map((p) => p.file);
    // A partial cache is allowed (the run reports `incomplete`); a list entry that nobody could ever have cached is not.
    if (missing.length) console.info(`not in the local cache: ${missing.join(", ")}`);
    expect(list.filter((p) => !/^43290879-[A-Za-z_]+-\d{6}-\d{4}\.jpg$/.test(p.file))).toEqual([]);
  });
});

// ---- the committed list on the local cache ----
describe("committed list on the local page cache", () => {
  it("is not failed (incomplete is logged, not failed)", async () => {
    const result = await verifyGeometryPages({ listPath: DEFAULT_LIST_PATH, cacheDir: DEFAULT_CACHE_DIR });
    for (const line of formatReport(result)) console.info(line);
    if (result.status === "incomplete") console.info(`geometry verification incomplete: ${result.verified} verified, ${result.skipped.length} skipped`);
    expect(result.failures.map(formatFailure)).toEqual([]);
    expect(result.status).not.toBe("failed");
    // Skipped pages are in neither count.
    const counted = Object.values(result.perState).reduce((n, s) => n + s.detected + s.calibrated, 0);
    expect(counted).toBe(result.verified);
    expect(result.verified + result.skipped.length).toBe(result.pages.length);
    if (result.status === "passed") expect(result.verified).toBeGreaterThanOrEqual(YARDSTICK.minVerified);
  }, 180_000);
});

// ---- generated pages in a temp cache ----
// The default synthetic page is drawn once and its JPEG encoded once: many cases write that same page (the encoder is
// deterministic, so the bytes are the ones a fresh encode would give). Every written file is still decoded by the run.
const jpegOf = new WeakMap<GrayImage, Promise<Buffer>>();
let defaultImage: GrayImage | undefined;
const defaultPage = (): GrayImage => (defaultImage ??= drawSyntheticPage().image);
async function writeJpeg(dir: string, file: string, img: GrayImage): Promise<void> {
  let out = jpegOf.get(img);
  if (out === undefined) {
    out = sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 1 } }).jpeg({ quality: 92 }).toBuffer();
    jpegOf.set(img, out);
  }
  writeFileSync(path.join(dir, file), await out);
}
function newDir(name: string): string {
  const d = path.join(scratch, name);
  mkdirSync(d, { recursive: true });
  return d;
}
function writeList(dir: string, pages: { ed: string; file: string }[]): string {
  const p = path.join(dir, "list.json");
  writeFileSync(p, JSON.stringify({ schema_version: 1, pages: pages.map((q) => ({ ...q, note: "generated" })) }));
  return p;
}
const NY = (n: number) => `43290879-New_York-${String(900000 + n).slice(-6)}-0001.jpg`;
const IL = (n: number) => `43290879-Illinois-${String(900000 + n).slice(-6)}-0001.jpg`;

describe("verifyGeometryPages on generated pages", () => {
  it("passes Check A and B on a grid at the hand-measured positions, and reports it as detected", async () => {
    const cache = newDir("pass");
    await writeJpeg(cache, SHEET7.file, defaultPage());
    const result = await verifyGeometryPages({ listPath: writeList(cache, [{ ed: SHEET7.ed, file: SHEET7.file }]), cacheDir: cache });
    expect(result.failures.map(formatFailure)).toEqual([]);
    expect(result.pages[0]).toMatchObject({ outcome: "verified", source: "detected", state: "New_York" });
    expect(result.perState).toEqual({ New_York: { detected: 1, calibrated: 0 } });
    // One verified page is fewer than 10: incomplete, never passed.
    expect(result.status).toBe("incomplete");
  });

  it("gives a failure line for a deliberately wrong geometry on sheet 7 (Check A), continues, and ends failed", async () => {
    const cache = newDir("wrong");
    // A regular grid with line 1 at 33.0%: detected and inside the confidence range, but 4.5 points from the hand measurement.
    await writeJpeg(cache, SHEET7.file, drawSyntheticPage({ line1Pct: 33.0 }).image);
    await writeJpeg(cache, NY(1), defaultPage());
    const result = await verifyGeometryPages({
      listPath: writeList(cache, [
        { ed: SHEET7.ed, file: SHEET7.file },
        { ed: "31-1", file: NY(1) },
      ]),
      cacheDir: cache,
    });
    expect(result.status).toBe("failed");
    const aFails = result.failures.filter((f) => f.check.startsWith("A.computed"));
    expect(aFails.length).toBeGreaterThanOrEqual(14); // every one of lines 1-14 is off by 4.5 points
    const first = aFails.find((f) => f.line === 1 && f.check === "A.computed.centre")!;
    expect(first.ed).toBe(SHEET7.ed);
    expect(first.file).toBe(SHEET7.file);
    expect(Number(first.found)).toBeCloseTo(33.0, 0);
    expect(first.expected).toContain("28.500");
    expect(formatFailure(first)).toMatch(/^FAIL ED 31-533 43290879-New_York-009353-0008\.jpg check A\.computed\.centre line 1 expected 28\.500 \+- 0\.4 found 3[23]\.\d+$/);
    // The calibrated geometry passes Check A, and the second page was still checked.
    expect(result.failures.filter((f) => f.check.startsWith("A.calibrated"))).toEqual([]);
    expect(result.pages[1].outcome).toBe("verified");
    // The 33.0% page is inside the confidence range, so Check B does not fail it.
    expect(result.failures.filter((f) => f.check.startsWith("B."))).toEqual([]);
  });

  it("fails Check B with the line, expected and found value for a wrong pitch or an out-of-order band", async () => {
    const cache = newDir("pitch");
    await writeJpeg(cache, NY(2), defaultPage());
    const list = writeList(cache, [{ ed: "31-2", file: NY(2) }]);
    const tooWide: PageGeometry = { v: 1, version: "x", source: "calibrated", bands: gridBands(28.5, 1.45, 0.78) };
    const r1 = await verifyGeometryPages({ listPath: list, cacheDir: cache, compute: () => ({ geometry: tooWide, rules: 0, diagnostics: null }) });
    expect(r1.status).toBe("failed");
    const pitch = r1.failures.filter((f) => f.check === "B.pitch");
    expect(pitch).toHaveLength(29);
    expect(pitch[0]).toMatchObject({ ed: "31-2", file: NY(2), line: 2, found: "1.450" });
    expect(pitch[0].expected).toContain("1.155..1.411");
    // line 1 of that page is also checked: 28.5 is fine, so only the pitch fails.
    expect(r1.failures.filter((f) => f.check === "B.line1")).toEqual([]);

    const swapped = calibratedGeometry();
    [swapped.bands[4], swapped.bands[5]] = [swapped.bands[5], swapped.bands[4]];
    const r2 = await verifyGeometryPages({ listPath: list, cacheDir: cache, compute: () => ({ geometry: swapped, rules: 0, diagnostics: null }) });
    expect(r2.failures.some((f) => f.check === "B.order" && f.line === 6)).toBe(true);
  });

  it("fails an undecodable image as a Check B failure and goes on with the next page", async () => {
    const cache = newDir("undecodable");
    writeFileSync(path.join(cache, NY(3)), Buffer.from("this is not a jpeg"));
    await writeJpeg(cache, NY(4), defaultPage());
    const result = await verifyGeometryPages({
      listPath: writeList(cache, [
        { ed: "31-3", file: NY(3) },
        { ed: "31-4", file: NY(4) },
      ]),
      cacheDir: cache,
    });
    expect(result.status).toBe("failed");
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ ed: "31-3", file: NY(3), check: "B.decode", line: null });
    expect(result.pages.map((p) => p.outcome)).toEqual(["undecodable", "verified"]);
    expect(result.perState).toEqual({ New_York: { detected: 1, calibrated: 0 } });
  });

  it("skips a missing page by name, never counts it, and makes no request", async () => {
    const cache = newDir("missing");
    await writeJpeg(cache, SHEET7.file, defaultPage());
    const gone = "43290879-Michigan-099999-0003.jpg";
    const result = await verifyGeometryPages({
      listPath: writeList(cache, [
        { ed: SHEET7.ed, file: SHEET7.file },
        { ed: "85-1", file: gone },
      ]),
      cacheDir: cache,
    });
    expect(result.skipped).toEqual([gone]);
    expect(result.pages[1].outcome).toBe("skipped");
    expect(result.perState).toEqual({ New_York: { detected: 1, calibrated: 0 } }); // nothing for Michigan
    expect(result.verified).toBe(1);
    expect(result.failures).toEqual([]);
    expect(result.status).toBe("incomplete");
    const text = formatReport(result).join("\n");
    expect(text).toContain(gone);
    expect(text).toMatch(/Status: incomplete/);
    expect(existsSync(path.join(cache, gone))).toBe(false); // nothing was fetched
  });

  it("is incomplete when sheet 7 is not among the verified pages, even with 10 or more verified", async () => {
    const cache = newDir("nosheet7");
    const pages: { ed: string; file: string }[] = [];
    const img = defaultPage();
    for (let i = 0; i < 10; i++) {
      await writeJpeg(cache, NY(100 + i), img);
      pages.push({ ed: `31-${i}`, file: NY(100 + i) });
    }
    const result = await verifyGeometryPages({ listPath: writeList(cache, pages), cacheDir: cache });
    expect(result.failures).toEqual([]);
    expect(result.verified).toBe(10);
    expect(result.checkAMissing).toBe(true);
    expect(result.status).toBe("incomplete");
  }, 60_000);

  it("is passed with 10 verified pages and sheet 7; reports the shares, the warning and the fallback reasons", async () => {
    const cache = newDir("rates");
    const pages: { ed: string; file: string }[] = [{ ed: SHEET7.ed, file: SHEET7.file }];
    await writeJpeg(cache, SHEET7.file, defaultPage());
    // 4 more detected New York pages, 2 calibrated Illinois pages (a blank page and a page with 17 rules), 3 detected Michigan pages.
    for (let i = 0; i < 4; i++) {
      await writeJpeg(cache, NY(200 + i), drawSyntheticPage({ line1Pct: 25 + i }).image);
      pages.push({ ed: `31-${i}`, file: NY(200 + i) });
    }
    await writeJpeg(cache, IL(1), blankPage());
    await writeJpeg(cache, IL(2), drawSyntheticPage({ rules: ruleSubset(17) }).image);
    pages.push({ ed: "103-1", file: IL(1) }, { ed: "103-2", file: IL(2) });
    for (let i = 0; i < 3; i++) {
      const f = `43290879-Michigan-${String(800000 + i)}-0002.jpg`;
      await writeJpeg(cache, f, drawSyntheticPage({ pitchPct: 1.2 + 0.03 * i }).image);
      pages.push({ ed: `85-${i}`, file: f });
    }
    const result = await verifyGeometryPages({ listPath: writeList(cache, pages), cacheDir: cache });
    expect(result.failures.map(formatFailure)).toEqual([]);
    expect(result.status).toBe("passed");
    expect(result.verified).toBe(10);
    expect(result.perState).toEqual({
      New_York: { detected: 5, calibrated: 0 },
      Illinois: { detected: 0, calibrated: 2 },
      Michigan: { detected: 3, calibrated: 0 },
    });
    expect(result.rates.target).toEqual({ detected: 8, verified: 10, share: 0.8 });
    expect(result.rates.product).toEqual({ detected: 5, verified: 5, share: 1 });
    expect(result.rates.otherTarget).toEqual({ detected: 3, verified: 5, share: 0.6 });
    expect(result.warnings).toHaveLength(1); // 80% is below the 90% target: a warning, not a failure
    expect(result.warnings[0]).toMatch(/^WARNING: detected share 80\.0% \(8\/10\)/);
    const blank = result.pages.find((p) => p.file === IL(1))!;
    const few = result.pages.find((p) => p.file === IL(2))!;
    expect(blank.reasons[0]).toMatch(/no rule profile or no fit/);
    expect(few.reasons.join(";")).toMatch(/rules \d+ \(needs >= 18\)/);
    // Detected pages with line 1 more than 3 points from 28.5 are listed, not failed.
    expect(result.pages.find((p) => p.file === NY(200))!.outsideHandRange).toBe(true);
    const text = formatReport(result).join("\n");
    expect(text).toContain("Product, New York + Massachusetts: detected 5 of 5 (100.0%)");
    expect(text).toContain("Fallback reasons (2 calibrated pages");
  }, 60_000);

  it("--all mode verifies every .jpg of the cache, names an unknown ED '?', and ignores the list", async () => {
    const cache = newDir("all");
    await writeJpeg(cache, NY(300), defaultPage());
    await writeJpeg(cache, IL(300), blankPage());
    writeFileSync(path.join(cache, "notes.txt"), "not an image");
    const result = await verifyGeometryPages({ listPath: path.join(cache, "does-not-exist.json"), cacheDir: cache, all: true, naraDir: path.join(cache, "no-nara") });
    expect(result.pages.map((p) => p.file)).toEqual([IL(300), NY(300)]);
    expect(result.pages.every((p) => p.ed === "?")).toBe(true);
    expect(result.perState).toEqual({ Illinois: { detected: 0, calibrated: 1 }, New_York: { detected: 1, calibrated: 0 } });
    expect(result.status).toBe("incomplete");
  });
});

// ---- the checks themselves ----
function passingDiagnostics(): GeometryDiagnostics {
  const C = GEOMETRY_CONSTANTS.confidence;
  return {
    rules: C.minRules,
    pitchPct: C.pitchMinPct,
    line1Pct: C.line1MaxPct,
    maxResidual: C.maxResidualPitch,
    slope: 0,
    tiltPitch: C.maxTiltPitch,
    interior: C.minInterior,
    exterior: C.maxExterior,
    margin: C.minMargin,
    edgeStrength: C.minEdgeStrength,
    edgePosPitch: C.edgePosMaxPitch,
    edgeRivalRatio: C.maxRivalRatio,
  };
}

describe("confidence re-check from the diagnostics (Req 19.4 via GEOMETRY_CONSTANTS.confidence)", () => {
  it("accepts every value exactly at its threshold", () => {
    expect(confidenceMisses(passingDiagnostics())).toEqual([]);
    const C = GEOMETRY_CONSTANTS.confidence;
    expect(confidenceMisses({ ...passingDiagnostics(), pitchPct: C.pitchMaxPct, line1Pct: C.line1MinPct, edgePosPitch: C.edgePosMinPitch })).toEqual([]);
  });

  it("names each condition that fails, one at a time", () => {
    const C = GEOMETRY_CONSTANTS.confidence;
    const cases: [keyof GeometryDiagnostics, number, string][] = [
      ["rules", C.minRules - 1, "rules"],
      ["interior", C.minInterior - 0.01, "interior"],
      ["exterior", C.maxExterior + 0.01, "exterior"],
      ["margin", C.minMargin - 0.001, "margin"],
      ["maxResidual", C.maxResidualPitch + 0.01, "residual"],
      ["pitchPct", C.pitchMinPct - 0.001, "pitch"],
      ["pitchPct", C.pitchMaxPct + 0.001, "pitch"],
      ["line1Pct", C.line1MinPct - 0.01, "line1"],
      ["line1Pct", C.line1MaxPct + 0.01, "line1"],
      ["edgeStrength", C.minEdgeStrength - 0.01, "edgeStrength"],
      ["edgePosPitch", C.edgePosMinPitch - 0.01, "edgePos"],
      ["edgePosPitch", C.edgePosMaxPitch + 0.01, "edgePos"],
      ["edgeRivalRatio", C.maxRivalRatio + 0.01, "edgeRival"],
      ["tiltPitch", C.maxTiltPitch + 0.01, "tilt"],
    ];
    for (const [field, value, name] of cases) {
      const misses = confidenceMisses({ ...passingDiagnostics(), [field]: value });
      expect(misses.map((m) => m.name), `${field}=${value}`).toEqual([name]);
    }
    expect(confidenceMisses({ ...passingDiagnostics(), interior: Number.NaN }).map((m) => m.name)).toEqual(["interior"]);
  });

  it("Check B turns a detected page whose diagnostics fail into failure lines, and a calibrated page needs none", () => {
    const detected: PageGeometry = { v: 1, version: "x", source: "detected", bands: gridBands(26, 1.3, 0.79) };
    expect(checkB("1-1", "f.jpg", detected, passingDiagnostics())).toEqual([]);
    const bad = checkB("1-1", "f.jpg", detected, { ...passingDiagnostics(), interior: 0.3, tiltPitch: 0.9 });
    expect(bad.map((f) => f.check)).toEqual(["B.confidence.interior", "B.confidence.tilt"]);
    expect(checkB("1-1", "f.jpg", detected, null).map((f) => f.check)).toEqual(["B.confidence"]);
    expect(checkB("1-1", "f.jpg", calibratedGeometry(), null)).toEqual([]);
  });

  it("Check B holds a calibrated page to 28.5 +- 3.0 and a detected page to 22.0-35.0 for line 1", () => {
    const shifted = (source: "detected" | "calibrated", c1: number): PageGeometry => ({ v: 1, version: "x", source, bands: gridBands(c1, 1.283, 0.78) });
    expect(checkB("1-1", "f.jpg", shifted("calibrated", 31.4), null)).toEqual([]);
    expect(checkB("1-1", "f.jpg", shifted("calibrated", 31.6), null).map((f) => f.check)).toEqual(["B.line1"]);
    expect(checkB("1-1", "f.jpg", shifted("detected", 22.9), passingDiagnostics())).toEqual([]);
    expect(checkB("1-1", "f.jpg", shifted("detected", 21.9), passingDiagnostics()).map((f) => f.check)).toEqual(["B.line1"]);
    expect(checkB("1-1", "f.jpg", shifted("detected", 35.1), passingDiagnostics()).map((f) => f.check)).toEqual(["B.line1"]);
  });

  it("Check A accepts the hand-measured grid and the calibrated geometry, and rejects a line 1 top above 27.0%", () => {
    expect(checkA("31-533", "f.jpg", "calibrated", calibratedGeometry())).toEqual([]);
    expect(checkA("31-533", "f.jpg", "computed", { v: 1, version: "x", source: "detected", bands: gridBands(28.4, 1.283, 0.78) })).toEqual([]);
    // Centres right (within 0.4) but a band so tall that line 1 reaches up into the headings.
    const tall: PageGeometry = { v: 1, version: "x", source: "detected", bands: gridBands(28.3, 1.283, 1.5) };
    const fails = checkA("31-533", "f.jpg", "computed", tall);
    expect(fails.map((f) => f.check)).toEqual(["A.computed.top"]);
    expect(fails[0]).toMatchObject({ line: 1, expected: ">= 27" });
  });
});

describe("the script's reading of an image is the route's", () => {
  it("decodeGrayFile gives the raster that decodeGray (geometryOps) gives, and computeGeometry agrees", async () => {
    const cache = newDir("parity");
    await writeJpeg(cache, NY(400), defaultPage());
    const a = await decodeGrayFile(path.join(cache, NY(400)));
    const b = await decodeGray(readFileSync(path.join(cache, NY(400))));
    expect({ w: a.width, h: a.height }).toEqual({ w: b.width, h: b.height });
    expect(Buffer.compare(Buffer.from(a.data), Buffer.from(b.data))).toBe(0);
    expect(computeGeometry(a)).toEqual(computeGeometry(b));
  });
});

describe("command line and source", () => {
  it("parses --all, --list, --cache and --nara, and rejects anything else", () => {
    expect(parseArgs([]).all).toBe(false);
    expect(parseArgs(["--all"]).all).toBe(true);
    expect(parseArgs(["--list", "x.json", "--cache", "c"])).toMatchObject({ listPath: path.resolve("x.json"), cacheDir: path.resolve("c") });
    expect(() => parseArgs(["--bogus"])).toThrow(/usage/);
    expect(() => parseArgs(["--list"])).toThrow(/usage/);
  });

  it("stateOfFile reads the state from the file name", () => {
    expect(stateOfFile("43290879-New_York-009353-0008.jpg")).toBe("New_York");
    expect(stateOfFile("43290879-District_of_Columbia-017884-0028.jpg")).toBe("District_of_Columbia");
    expect(stateOfFile("odd.jpg")).toBe("unknown");
  });

  it("the script reads no environment, makes no request and names no model client", () => {
    const src = readFileSync(path.resolve(HERE, "../../scripts/verify-geometry.ts"), "utf8");
    for (const banned of ["process.env", "dotenv", "loadEnvConfig", "fetch(", "https:", "anthropic", "Anthropic"]) expect(src).not.toContain(banned);
  });

  it("package.json has the verify:geometry script", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(HERE, "../../package.json"), "utf8"));
    expect(pkg.scripts["verify:geometry"]).toBe("tsx scripts/verify-geometry.ts");
  });
});
