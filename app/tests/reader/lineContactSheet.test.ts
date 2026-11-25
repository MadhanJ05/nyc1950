// Line_Contact_Sheet script (page-reader task 24.17, design 23.4, Req 20.7-20.10).
// Runs main() on a copy of the page list with generated pages (JPEG-encoded synthetic rasters) under tests/results/tmp/.
// No network, no model call, no environment variable; scratch only under tests/results/tmp/; the Answer_Keys,
// Recorded_Responses and Reader_Baseline are hashed before and after.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_CACHE_DIR,
  DEFAULT_LINES,
  DEFAULT_LIST_PATH,
  DEFAULT_OUT_DIR,
  JPG_NAME,
  SHEET,
  TXT_NAME,
  labelSvg,
  main,
  parseArgs,
  parseLines,
} from "../../scripts/line-contact-sheet";
import { calibratedGeometry, type GrayImage } from "../../src/lib/reader/lineGeometry";
import { blankPage, drawSyntheticPage } from "./helpers/syntheticPage";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const TMP_ROOT = path.join(REPO, "tests", "results", "tmp");

const PROTECTED = [
  "tests/fixtures/house_numbers_key.json",
  "tests/fixtures/households_key.json",
  "tests/fixtures/house_numbers_key_nyc_boston.json",
  "tests/baselines/reader_baseline.json",
  "tests/baselines/pages_haiku_nyc_boston.json",
];
const hashAll = (): Record<string, string> =>
  Object.fromEntries(PROTECTED.filter((f) => existsSync(path.join(REPO, f))).map((f) => [f, createHash("sha256").update(readFileSync(path.join(REPO, f))).digest("hex")]));
let hashesBefore: Record<string, string> = {};

let scratch = "";
let cache = "";
let listPath = "";
const NY = "43290879-New_York-900001-0001.jpg"; // detected, line 1 at 28.5%
const IL = "43290879-Illinois-900002-0001.jpg"; // blank: calibrated
const MI = "43290879-Michigan-900003-0001.jpg"; // detected, line 1 at 25%
const GONE = "43290879-Massachusetts-900004-0001.jpg"; // never written to the cache
const BAD = "43290879-Minnesota-900005-0001.jpg"; // not an image
const PAGES = [
  { ed: "31-1", file: NY },
  { ed: "103-2", file: IL },
  { ed: "85-3", file: MI },
];

async function writeJpeg(file: string, img: GrayImage): Promise<void> {
  const out = await sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 1 } }).jpeg({ quality: 92 }).toBuffer();
  writeFileSync(path.join(cache, file), out);
}
function writeList(name: string, pages: { ed: string; file: string }[]): string {
  const p = path.join(scratch, name);
  writeFileSync(p, JSON.stringify({ schema_version: 1, pages: pages.map((q) => ({ ...q, note: "generated" })) }));
  return p;
}
let outCounter = 0;
const newOut = (): string => path.join(scratch, `out-${++outCounter}`);
const quiet = { log: (_l: string) => {} };

beforeAll(async () => {
  hashesBefore = hashAll();
  mkdirSync(TMP_ROOT, { recursive: true });
  scratch = mkdtempSync(path.join(TMP_ROOT, "line-contact-sheet-test-"));
  cache = path.join(scratch, "cache");
  mkdirSync(cache);
  await writeJpeg(NY, drawSyntheticPage().image);
  await writeJpeg(IL, blankPage());
  await writeJpeg(MI, drawSyntheticPage({ line1Pct: 25 }).image);
  writeFileSync(path.join(cache, BAD), Buffer.from("this is not a jpeg"));
  listPath = writeList("list.json", PAGES);
}, 60_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  expect(hashAll()).toEqual(hashesBefore);
});

/** Colour classes of the 14 px marker blocks down the left edge of the sheet, top to bottom. */
async function markerSequence(jpg: string): Promise<("detected" | "calibrated")[]> {
  const { data, info } = await sharp(jpg).raw().toBuffer({ resolveWithObject: true });
  const out: ("detected" | "calibrated")[] = [];
  let prev: string | null = null;
  for (let y = 0; y < info.height; y++) {
    const i = (y * info.width + 6) * info.channels;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    // green #15803d against orange-red #c2410c; the white strip and the grey background are neither
    const kind = g > r + 40 && g > b + 40 ? "detected" : r > g + 80 && r > b + 100 ? "calibrated" : null;
    if (kind && kind !== prev) out.push(kind);
    prev = kind;
  }
  return out;
}

describe("--lines (Req 20.7)", () => {
  it("defaults to lines 1, 15 and 30", () => {
    expect([...DEFAULT_LINES]).toEqual([1, 15, 30]);
    expect(parseLines(DEFAULT_LINES)).toEqual([1, 15, 30]);
  });

  it("sorts and de-duplicates integers from 1 to 30", () => {
    expect(parseLines("30,1,15,1,30")).toEqual([1, 15, 30]);
    expect(parseLines("7")).toEqual([7]);
    expect(parseLines("2,3,10,9")).toEqual([2, 3, 9, 10]);
  });

  it.each(["", "0", "31", "-1", "1.5", "a", "1,,2", "1,2,", ",1", "01", " 5", "1 ,2", "+3", "1e1", "1;2", "١"])("rejects %j", (bad) => {
    expect(() => parseLines(bad)).toThrow(/--lines/);
  });

  it("an invalid --lines writes no file and exits non-zero", async () => {
    for (const bad of ["0", "31", "1,x", "", "1,,3", "2.5"]) {
      const out = newOut();
      const r = await main({ listPath, cacheDir: cache, outDir: out, lines: bad, ...quiet });
      expect(r.exitCode, bad).not.toBe(0);
      expect(r.written).toBe(false);
      expect(existsSync(out), bad).toBe(false);
    }
    // An out directory that already exists stays empty too.
    const out = newOut();
    mkdirSync(out);
    expect((await main({ listPath, cacheDir: cache, outDir: out, lines: "99", ...quiet })).exitCode).toBe(2);
    expect(readdirSync(out)).toEqual([]);
  });

  it("the command line takes --lines <list> and --lines=<list> and nothing else", () => {
    expect(parseArgs([])).toEqual({});
    expect(parseArgs(["--lines", "1,2"])).toEqual({ lines: "1,2" });
    expect(parseArgs(["--lines=3,4"])).toEqual({ lines: "3,4" });
    expect(() => parseArgs(["--bogus"])).toThrow(/usage/);
    expect(() => parseArgs(["--lines"])).toThrow(/usage/);
  });
});

describe("rendering generated pages", () => {
  it("renders rows in list order and ascending line order, labelled, and writes exactly the two files", async () => {
    const out = newOut();
    const logged: string[] = [];
    const r = await main({ listPath, cacheDir: cache, outDir: out, lines: "30,1,15", log: (l) => logged.push(l) });
    expect(r.exitCode).toBe(0);
    expect(r.written).toBe(true);
    expect(r.rows).toEqual([
      `31-1|${NY}|1`, `31-1|${NY}|15`, `31-1|${NY}|30`,
      `103-2|${IL}|1`, `103-2|${IL}|15`, `103-2|${IL}|30`,
      `85-3|${MI}|1`, `85-3|${MI}|15`, `85-3|${MI}|30`,
    ]);
    // Only the two files, no temp file left behind.
    expect(readdirSync(out).sort()).toEqual([JPG_NAME, TXT_NAME]);
    expect(logged.join("\n")).toContain(path.join(out, JPG_NAME));

    const meta = await sharp(path.join(out, JPG_NAME)).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(SHEET.cropWidth);
    expect(meta.height).toBeGreaterThan(9 * (SHEET.labelHeight + 40));
    expect(meta.height).toBeLessThan(65_000);
    // The marker of every row: green for detected, orange-red for calibrated (the blank page), top to bottom in list order.
    const kinds = await markerSequence(path.join(out, JPG_NAME));
    expect(kinds).toEqual([...Array(3).fill("detected"), ...Array(3).fill("calibrated"), ...Array(3).fill("detected")]);
  }, 60_000);

  it("the text file has, per page in list order, the source and the 30 centres with 3 decimals", async () => {
    const out = newOut();
    await main({ listPath, cacheDir: cache, outDir: out, ...quiet });
    const txt = readFileSync(path.join(out, TXT_NAME), "utf8");
    const heads = txt.split("\n").filter((l) => l.startsWith("ED "));
    expect(heads).toHaveLength(3);
    expect(heads[0]).toMatch(new RegExp(`^ED 31-1  ${NY}  source detected  version geo-`));
    expect(heads[1]).toMatch(new RegExp(`^ED 103-2  ${IL}  source calibrated  version geo-`));
    expect(heads[2]).toMatch(new RegExp(`^ED 85-3  ${MI}  source detected  version geo-`));
    const centres = txt.split("\n").filter((l) => /^ {2}line \d\d {2}centre /.test(l));
    expect(centres).toHaveLength(90);
    for (const l of centres) expect(l).toMatch(/centre \d+\.\d{3}$/);
    // Line 1 of the calibrated page is the calibrated line 1 centre (28.5), and lines go down the page.
    const cal = calibratedGeometry().bands[0];
    expect(centres[30]).toBe(`  line 01  centre ${(((cal.top + cal.bottom) / 2) * 100).toFixed(3)}`);
    const ny = centres.slice(0, 30).map((l) => Number(l.split("centre ")[1]));
    expect([...ny].sort((a, b) => a - b)).toEqual(ny);
  }, 60_000);

  it("two runs on the same inputs give byte-identical files", async () => {
    const a = newOut();
    const b = newOut();
    await main({ listPath, cacheDir: cache, outDir: a, ...quiet });
    await main({ listPath, cacheDir: cache, outDir: b, ...quiet });
    for (const name of [JPG_NAME, TXT_NAME]) {
      expect(Buffer.compare(readFileSync(path.join(a, name)), readFileSync(path.join(b, name))), name).toBe(0);
    }
    // A second run into the same directory overwrites, and still leaves only the two files.
    await main({ listPath, cacheDir: cache, outDir: a, ...quiet });
    expect(readdirSync(a).sort()).toEqual([JPG_NAME, TXT_NAME]);
    expect(Buffer.compare(readFileSync(path.join(a, JPG_NAME)), readFileSync(path.join(b, JPG_NAME)))).toBe(0);
  }, 90_000);

  it("a sheet taller than the limit goes into several full-size columns instead of one huge image", async () => {
    const out = newOut();
    const r = await main({ listPath, cacheDir: cache, outDir: out, lines: "1,15,30", maxSheetHeight: 400, ...quiet });
    expect(r.exitCode).toBe(0);
    expect(r.columns).toBeGreaterThan(1);
    const meta = await sharp(path.join(out, JPG_NAME)).metadata();
    expect(meta.width).toBe(r.columns * SHEET.cropWidth + (r.columns - 1) * SHEET.columnGap);
    expect(meta.height).toBeLessThanOrEqual(400);
    expect(r.rows).toHaveLength(9); // same rows, same order
  }, 60_000);
});

describe("absent and unreadable pages (Req 20.9)", () => {
  it("renders the others, lists the absent file name and exits non-zero", async () => {
    const out = newOut();
    const logged: string[] = [];
    const list = writeList("absent.json", [PAGES[0], { ed: "15-9", file: GONE }, PAGES[2]]);
    const r = await main({ listPath: list, cacheDir: cache, outDir: out, lines: "1", log: (l) => logged.push(l) });
    expect(r.exitCode).toBe(1);
    expect(r.written).toBe(true);
    expect(r.absent).toEqual([GONE]);
    expect(r.rows).toEqual([`31-1|${NY}|1`, `85-3|${MI}|1`]);
    expect(logged.join("\n")).toContain(GONE);
    expect(readdirSync(out).sort()).toEqual([JPG_NAME, TXT_NAME]);
    expect(readFileSync(path.join(out, TXT_NAME), "utf8")).not.toContain(GONE);
    expect(existsSync(path.join(cache, GONE))).toBe(false); // nothing fetched
  }, 60_000);

  it("when every page is absent writes neither file, names every page and exits non-zero", async () => {
    const out = newOut();
    const logged: string[] = [];
    const other = "43290879-Massachusetts-900006-0001.jpg";
    const list = writeList("allabsent.json", [{ ed: "15-9", file: GONE }, { ed: "15-10", file: other }]);
    const r = await main({ listPath: list, cacheDir: cache, outDir: out, log: (l) => logged.push(l) });
    expect(r.exitCode).toBe(1);
    expect(r.written).toBe(false);
    expect(r.absent).toEqual([GONE, other]);
    const text = logged.join("\n");
    expect(text).toContain(GONE);
    expect(text).toContain(other);
    expect(existsSync(path.join(out, JPG_NAME))).toBe(false);
    expect(existsSync(path.join(out, TXT_NAME))).toBe(false);
  });

  it("an undecodable page is named, the others are rendered and the exit status is non-zero", async () => {
    const out = newOut();
    const list = writeList("bad.json", [PAGES[0], { ed: "43-1", file: BAD }, PAGES[1]]);
    const r = await main({ listPath: list, cacheDir: cache, outDir: out, lines: "1,30", ...quiet });
    expect(r.exitCode).toBe(1);
    expect(r.unreadable).toHaveLength(1);
    expect(r.unreadable[0]).toContain(BAD);
    expect(r.rows).toEqual([`31-1|${NY}|1`, `31-1|${NY}|30`, `103-2|${IL}|1`, `103-2|${IL}|30`]);
    expect(readdirSync(out).sort()).toEqual([JPG_NAME, TXT_NAME]);
  }, 60_000);
});

describe("labels", () => {
  const base = { ed: "31-533", file: "43290879-New_York-009353-0008.jpg", line: 15, version: "geo-2026-11-25b" };

  it("states ED, file, line, source and version, and marks calibrated differently from detected", () => {
    const det = labelSvg({ ...base, source: "detected" }).toString("utf8");
    const cal = labelSvg({ ...base, source: "calibrated" }).toString("utf8");
    for (const s of [det, cal]) {
      expect(s).toContain("ED 31-533");
      expect(s).toContain(base.file);
      expect(s).toContain(">15</tspan>");
      expect(s).toContain("geo-2026-11-25b");
      expect(s).toContain('fill="#ffffff"'); // white strip
      expect(s).toContain(`height="${SHEET.labelHeight}"`);
      expect(s).toContain(`font-size="${SHEET.fontSize}"`);
    }
    expect(SHEET.fontSize).toBeGreaterThanOrEqual(20);
    expect(det).toContain("DETECTED");
    expect(det).not.toContain("CALIBRATED");
    expect(cal).toContain("CALIBRATED (approximate)");
    expect(cal).not.toContain("DETECTED");
    expect(det).toContain("#15803d");
    expect(cal).toContain("#c2410c");
    expect(cal).not.toContain("#15803d");
  });

  it("escapes markup in the ED and the file name", () => {
    const s = labelSvg({ ...base, ed: "<1&2>", source: "detected" }).toString("utf8");
    expect(s).toContain("&lt;1&amp;2&gt;");
    expect(s).not.toContain("<1&2>");
  });
});

describe("defaults and source", () => {
  it("the CLI defaults are the committed list, the page cache and tests/results/tmp", () => {
    expect(DEFAULT_LIST_PATH).toBe(path.join(REPO, "tests", "fixtures", "geometry_pages.json"));
    expect(DEFAULT_CACHE_DIR).toBe(path.join(REPO, "data", "cache", "pages"));
    expect(DEFAULT_OUT_DIR).toBe(path.join(REPO, "tests", "results", "tmp"));
    expect(JPG_NAME).toBe("line_contact_sheet.jpg");
    expect(TXT_NAME).toBe("line_contact_sheet.txt");
    expect(DEFAULT_OUT_DIR.startsWith("/tmp")).toBe(false);
  });

  it("the script reads no environment, makes no request and names no model client", () => {
    const src = readFileSync(path.resolve(HERE, "../../scripts/line-contact-sheet.ts"), "utf8");
    for (const banned of ["process.env", "dotenv", "loadEnvConfig", "fetch(", "https:", "anthropic"]) expect(src.toLowerCase()).not.toContain(banned.toLowerCase());
    // It writes through the temp-then-rename helper into the output directory only, and imports the route's crop function.
    expect(src).toContain("renderLineCrop");
    expect(src).not.toMatch(/["'`]\/tmp/);
    expect(src).not.toContain("tmpdir");
  });

  it("package.json has the contact-sheet script", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(HERE, "../../package.json"), "utf8"));
    expect(pkg.scripts["contact-sheet"]).toBe("tsx scripts/line-contact-sheet.ts");
  });
});
