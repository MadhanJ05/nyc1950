// Line_Contact_Sheet (page-reader task 24.17, design 23.4, Req 20.7-20.10).
// FREE AND OFFLINE: reads only the committed page list (tests/fixtures/geometry_pages.json) and the cached page images
// under data/cache/pages/. No network, no model call, no environment variable, no .env file.
//
//     npm --prefix app run contact-sheet                      # lines 1, 15 and 30 of every listed page
//     npm --prefix app run contact-sheet -- --lines 1,2,3,30  # other lines (integers 1-30, sorted, each once)
//
// Writes exactly two files, both under tests/results/tmp/ (never /tmp), atomically (temp file in the same directory,
// then rename; the temp names do not remain):
//   line_contact_sheet.jpg  one row per (page, line): a label strip, then the Line_Crop exactly as the route serves it
//   line_contact_sheet.txt  per page: ED, file, Geometry_Source, Geometry_Version and the 30 band centres in percent of
//                           the page height with 3 decimals
// Rows follow the list order, and within a page ascending line number. Two runs on the same inputs give byte-identical
// files (the label font comes from the machine, so the guarantee is per machine and per sharp version).
//
// The crop is the one of the route: `renderLineCrop` from src/lib/reader/evidence.ts (decode, computeGeometry, cut,
// lanczos3 resize to 1600 px wide, grayscale JPEG). It is placed on the sheet as it is, without any resizing.
//
// Layout choice (task 24.17). A crop is 1600 x about 65 px (one line), so the default sheet of 16 pages x 3 lines is
// about 4,500 px tall and a few MB: one column, full size, the handwriting is as legible as in the route. A sheet that
// would pass `maxSheetHeight` (60,000 px; JPEG allows 65,535) is laid out in several columns of full size crops, filled
// top to bottom and then left to right, instead of being downscaled. The JPEG is refused (no file written, non-zero
// exit) above 25 MB.
//
// Label strip: 32 px high, white, 22 px text (ED, file, line, Geometry_Source, Geometry_Version). `detected` is green
// with a green marker block on the left; `calibrated` (the fixed fallback grid, approximate) is bold orange-red, spelled
// "CALIBRATED (approximate)", with an orange-red marker block.
//
// Exit status: 0 when every listed page was rendered; 1 when a page is absent or unreadable, or nothing could be
// rendered, or a file could not be written; 2 for a bad argument (nothing written).
// Importing this module has no side effects; the CLI runs only when this file is the entry point.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { LINE_COUNT, renderLineCrop } from "../src/lib/reader/evidence";
import { readPageList, type ListedPage } from "./verify-geometry";

const APP_ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPO_ROOT = path.resolve(APP_ROOT, "..");
export const DEFAULT_LIST_PATH = path.join(REPO_ROOT, "tests", "fixtures", "geometry_pages.json");
export const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, "data", "cache", "pages");
export const DEFAULT_OUT_DIR = path.join(REPO_ROOT, "tests", "results", "tmp");
export const JPG_NAME = "line_contact_sheet.jpg";
export const TXT_NAME = "line_contact_sheet.txt";
export const DEFAULT_LINES: readonly number[] = [1, 15, 30];

export const SHEET = {
  /** Width of a Line_Crop (LINE_CROP_WIDTH in evidence.ts); every crop is placed at full size. */
  cropWidth: 1600,
  labelHeight: 32,
  fontSize: 22,
  rowGap: 3,
  pageGap: 12,
  columnGap: 12,
  background: "#707070",
  jpegQuality: 85,
  maxSheetHeight: 60_000,
  maxJpegBytes: 25 * 1024 * 1024,
} as const;

export interface ContactSheetOptions {
  listPath?: string;
  cacheDir?: string;
  outDir?: string;
  /** The raw `--lines` argument (a comma-separated list), or an array of integers; default 1, 15, 30. */
  lines?: string | readonly number[];
  /** Test seam: replaces SHEET.maxSheetHeight. */
  maxSheetHeight?: number;
  /** Where the report goes (default console.log). */
  log?: (line: string) => void;
}

export interface ContactSheetResult {
  exitCode: 0 | 1 | 2;
  /** Whether the two output files were written. */
  written: boolean;
  lines: number[];
  /** `ed|file|line` of every row on the sheet, in order. */
  rows: string[];
  absent: string[];
  unreadable: string[];
  columns: number;
  jpgPath: string;
  txtPath: string;
}

/** Parses `--lines`: integers 1-30 written plainly, comma-separated; sorted and de-duplicated. Throws on anything else. */
export function parseLines(raw: string | readonly number[]): number[] {
  const items: unknown[] = typeof raw === "string" ? raw.split(",") : [...raw];
  if (items.length === 0) throw new Error("--lines needs at least one line number");
  const out = new Set<number>();
  for (const item of items) {
    let n: number;
    if (typeof item === "string") {
      if (!/^[1-9][0-9]?$/.test(item)) throw new Error(`--lines: "${item}" is not an integer from 1 to ${LINE_COUNT}`);
      n = Number(item);
    } else n = item as number;
    if (!Number.isInteger(n) || n < 1 || n > LINE_COUNT) throw new Error(`--lines: ${String(item)} is not an integer from 1 to ${LINE_COUNT}`);
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

const xmlEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The label strip of one row, as an SVG document (rendered by sharp). */
export function labelSvg(row: { ed: string; file: string; line: number; source: "detected" | "calibrated"; version: string }): Buffer {
  const { cropWidth, labelHeight, fontSize } = SHEET;
  const calibrated = row.source === "calibrated";
  const colour = calibrated ? "#c2410c" : "#15803d";
  const sourceText = calibrated ? "CALIBRATED (approximate)" : "DETECTED";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cropWidth}" height="${labelHeight}" viewBox="0 0 ${cropWidth} ${labelHeight}">` +
    `<rect width="${cropWidth}" height="${labelHeight}" fill="#ffffff"/>` +
    `<rect width="14" height="${labelHeight}" fill="${colour}"/>` +
    `<text x="26" y="${labelHeight - 9}" font-family="Helvetica, Arial, sans-serif" font-size="${fontSize}" fill="#000000">` +
    `ED ${xmlEscape(row.ed)}  |  ${xmlEscape(row.file)}  |  line <tspan font-weight="bold">${row.line}</tspan>  |  ` +
    `<tspan font-weight="bold" fill="${colour}">${sourceText}</tspan>  |  ${xmlEscape(row.version)}` +
    `</text></svg>`;
  return Buffer.from(svg, "utf8");
}

interface RenderedRow {
  ed: string;
  file: string;
  line: number;
  label: Buffer;
  crop: Buffer;
  cropHeight: number;
  /** First row of a page (a bigger gap above it). */
  firstOfPage: boolean;
}

interface Placed {
  input: Buffer;
  left: number;
  top: number;
}

/** Lays the rows out in columns of at most `maxHeight` px, top to bottom, then left to right. */
export function layoutRows(rows: readonly RenderedRow[], maxHeight: number): { placed: Placed[]; width: number; height: number; columns: number } {
  const { cropWidth, labelHeight, rowGap, pageGap, columnGap } = SHEET;
  const cells = rows.map((r) => ({ r, h: labelHeight + r.cropHeight }));
  const cols: { r: RenderedRow; h: number; y: number }[][] = [[]];
  let y = 0;
  for (const c of cells) {
    const gap = cols[cols.length - 1].length === 0 ? 0 : c.r.firstOfPage ? pageGap : rowGap;
    if (cols[cols.length - 1].length > 0 && y + gap + c.h > maxHeight) {
      cols.push([]);
      y = 0;
      cols[cols.length - 1].push({ ...c, y });
      y += c.h;
      continue;
    }
    y += gap;
    cols[cols.length - 1].push({ ...c, y });
    y += c.h;
  }
  const placed: Placed[] = [];
  let height = 0;
  cols.forEach((col, ci) => {
    const left = ci * (cropWidth + columnGap);
    for (const c of col) {
      placed.push({ input: c.r.label, left, top: c.y });
      placed.push({ input: c.r.crop, left, top: c.y + labelHeight });
      height = Math.max(height, c.y + c.h);
    }
  });
  return { placed, width: cols.length * cropWidth + (cols.length - 1) * columnGap, height, columns: cols.length };
}

const f3 = (v: number): string => v.toFixed(3);

function writeAtomically(files: { final: string; data: Buffer | string }[]): void {
  const temps: string[] = [];
  try {
    for (const f of files) {
      const tmp = path.join(path.dirname(f.final), `.${path.basename(f.final)}.tmp-${process.pid}`);
      temps.push(tmp);
      writeFileSync(tmp, f.data);
    }
    files.forEach((f, i) => renameSync(temps[i], f.final));
  } finally {
    for (const t of temps) rmSync(t, { force: true });
  }
}

export async function main(options: ContactSheetOptions = {}): Promise<ContactSheetResult> {
  const log = options.log ?? ((l: string) => console.log(l));
  const listPath = options.listPath ?? DEFAULT_LIST_PATH;
  const cacheDir = options.cacheDir ?? DEFAULT_CACHE_DIR;
  const outDir = options.outDir ?? DEFAULT_OUT_DIR;
  const jpgPath = path.join(outDir, JPG_NAME);
  const txtPath = path.join(outDir, TXT_NAME);
  const result: ContactSheetResult = { exitCode: 1, written: false, lines: [], rows: [], absent: [], unreadable: [], columns: 0, jpgPath, txtPath };

  let lines: number[];
  try {
    lines = parseLines(options.lines ?? DEFAULT_LINES);
  } catch (e) {
    log(`line-contact-sheet: ${(e as Error).message}; nothing written`);
    return { ...result, exitCode: 2 };
  }
  result.lines = lines;

  let pages: ListedPage[];
  try {
    pages = readPageList(listPath);
  } catch (e) {
    log(`line-contact-sheet: ${(e as Error).message}; nothing written`);
    return result;
  }

  const rows: RenderedRow[] = [];
  const txt: string[] = [];
  for (const page of pages) {
    const full = path.join(cacheDir, page.file);
    if (!existsSync(full)) {
      result.absent.push(page.file);
      continue;
    }
    const bytes = new Uint8Array(readFileSync(full));
    let pageRows: RenderedRow[] = [];
    let geometry: Awaited<ReturnType<typeof renderLineCrop>>["geometry"] | null = null;
    try {
      for (const line of lines) {
        const r = await renderLineCrop(bytes, line);
        geometry = r.geometry;
        const meta = await sharp(Buffer.from(r.jpeg)).metadata();
        pageRows.push({
          ed: page.ed,
          file: page.file,
          line,
          label: labelSvg({ ed: page.ed, file: page.file, line, source: r.geometry.source, version: r.geometry.version }),
          crop: Buffer.from(r.jpeg),
          cropHeight: meta.height ?? 0,
          firstOfPage: line === lines[0],
        });
      }
    } catch (e) {
      result.unreadable.push(`${page.file} (${e instanceof Error ? e.message : "unreadable"})`);
      pageRows = [];
      geometry = null;
    }
    if (geometry === null) continue;
    rows.push(...pageRows);
    txt.push(`ED ${page.ed}  ${page.file}  source ${geometry.source}  version ${geometry.version}`);
    geometry.bands.forEach((b, i) => txt.push(`  line ${String(i + 1).padStart(2, "0")}  centre ${f3(((b.top + b.bottom) / 2) * 100)}`));
    txt.push("");
  }

  for (const f of result.absent) log(`ABSENT from the cache (not rendered, no request made): ${f}`);
  for (const f of result.unreadable) log(`UNREADABLE (not rendered): ${f}`);

  if (rows.length === 0) {
    log(`line-contact-sheet: no page could be rendered; nothing written`);
    return result;
  }

  const layout = layoutRows(rows, options.maxSheetHeight ?? SHEET.maxSheetHeight);
  let jpg: Buffer;
  try {
    jpg = await sharp({ create: { width: layout.width, height: layout.height, channels: 3, background: SHEET.background } })
      .composite(layout.placed)
      .jpeg({ quality: SHEET.jpegQuality, chromaSubsampling: "4:4:4", mozjpeg: false, progressive: false })
      .toBuffer();
  } catch (e) {
    log(`line-contact-sheet: cannot build the sheet (${(e as Error).message}); nothing written`);
    return result;
  }
  if (jpg.length > SHEET.maxJpegBytes) {
    log(`line-contact-sheet: the sheet would be ${(jpg.length / 1048576).toFixed(1)} MB (limit ${SHEET.maxJpegBytes / 1048576} MB); use fewer lines; nothing written`);
    return result;
  }

  try {
    mkdirSync(outDir, { recursive: true });
    writeAtomically([
      { final: jpgPath, data: jpg },
      { final: txtPath, data: txt.join("\n") },
    ]);
  } catch (e) {
    log(`line-contact-sheet: cannot write the files (${(e as Error).message})`);
    return result;
  }

  result.rows = rows.map((r) => `${r.ed}|${r.file}|${r.line}`);
  result.columns = layout.columns;
  result.written = true;
  const pageCount = new Set(rows.map((r) => r.file)).size;
  log(`Wrote ${jpgPath} (${pageCount} pages x lines ${lines.join(",")} = ${rows.length} rows, ${layout.width}x${layout.height} px, ${layout.columns} column${layout.columns === 1 ? "" : "s"}, ${(jpg.length / 1048576).toFixed(2)} MB)`);
  log(`Wrote ${txtPath}`);
  result.exitCode = result.absent.length > 0 || result.unreadable.length > 0 ? 1 : 0;
  return result;
}

/** `--lines <list>` or `--lines=<list>`; anything else is an error. */
export function parseArgs(argv: string[]): { lines?: string } {
  const out: { lines?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--lines" && i + 1 < argv.length) out.lines = argv[++i];
    else if (a.startsWith("--lines=")) out.lines = a.slice("--lines=".length);
    else throw new Error(`usage: line-contact-sheet [--lines 1,15,30] (got ${argv.join(" ")})`);
  }
  return out;
}

// Runs only when this file is the entry point (`tsx scripts/line-contact-sheet.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    let args: { lines?: string };
    try {
      args = parseArgs(process.argv.slice(2));
    } catch (e) {
      console.error((e as Error).message);
      process.exitCode = 2;
      return;
    }
    const started = Date.now();
    const r = await main(args);
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s, exit status ${r.exitCode}`);
    process.exitCode = r.exitCode;
  })();
}
