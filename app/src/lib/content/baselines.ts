// The measured accuracy figures of the How_It_Works_Page (requirement 19.2), read from the two Baseline_Files that
// copy-data puts in `<cwd>/data/`. Nothing here or on the page is typed by hand: a figure is a count and a total taken from
// a baseline file. A missing or malformed figure throws, which fails the build of the page.
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface BaselineFigure {
  /** What was measured, in plain words. */
  label: string;
  count: number;
  total: number;
  /** The repository path of the baseline file the count and total were read from. */
  source: string;
}

export const READER_BASELINE = "reader_baseline.json";
export const RESOLVER_BASELINE = "resolver_tiger_nyc_boston.json";
const BASELINE_DIR = "tests/baselines";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

function pick(root: unknown, keys: string[], file: string): unknown {
  let at = root;
  for (const k of keys) {
    if (!isRecord(at) || !(k in at)) throw new Error(`baselines: ${file} has no "${keys.join(".")}"`);
    at = at[k];
  }
  return at;
}

function figure(label: string, count: unknown, total: unknown, file: string, where: string): BaselineFigure {
  if (!isCount(count) || !isCount(total) || total === 0 || count > total) {
    throw new Error(`baselines: figure "${label}" is missing or invalid in ${file} (${where})`);
  }
  return { label, count, total, source: `${BASELINE_DIR}/${file}` };
}

/** A resolver figure: the records of one city (id prefix) and how many have `hit: true`. */
function resolverFigure(label: string, prefix: string, rows: unknown[], file: string): BaselineFigure {
  const own = rows.filter((r) => isRecord(r) && typeof r.id === "string" && r.id.startsWith(prefix));
  const hits = own.filter((r) => isRecord(r) && r.hit === true).length;
  return figure(label, hits, own.length, file, `${prefix}* records`);
}

/**
 * The four figures, from the parsed baseline files. Throws when one is missing: the House number and Name figures from
 * the Sonnet reader (house_ok of house_entries on the strip scans, surname_close of the scored surnames), the two
 * resolver figures as hits of the records of each city.
 */
export function baselineFigures(reader: unknown, resolver: unknown): BaselineFigure[] {
  const R = READER_BASELINE;
  const X = RESOLVER_BASELINE;
  const scans = pick(reader, ["scans", "sonnet_strip", "counts"], R) as Record<string, unknown>;
  const surname = pick(reader, ["households", "sonnet", "fields", "surname_close"], R) as Record<string, unknown>;
  if (!isRecord(scans) || !isRecord(surname)) throw new Error(`baselines: ${R} is malformed`);
  if (!Array.isArray(resolver)) throw new Error(`baselines: ${X} is not a list of records`);
  return [
    figure("House numbers read correctly", scans.house_ok, scans.house_entries, R, "scans.sonnet_strip.counts"),
    figure("Surnames, close match", surname.correct, surname.scored, R, "households.sonnet.fields.surname_close"),
    resolverFigure("Manhattan addresses placed in the right district", "man", resolver, X),
    resolverFigure("Boston addresses placed in the right district", "bos", resolver, X),
  ];
}

const dataDir = (): string => path.join(process.cwd(), "data");

/** The figures from `<cwd>/data/`. Throws when a file or a figure is missing. */
export async function loadBaselineFigures(dir = dataDir()): Promise<BaselineFigure[]> {
  const read = async (file: string, text: Promise<string>): Promise<unknown> => {
    try {
      return JSON.parse(await text);
    } catch (e) {
      throw new Error(`baselines: cannot read ${file} in ${dir} (${e instanceof Error ? e.message : String(e)})`);
    }
  };
  // Literal file names, so that the bundler traces these two files and not the whole project.
  const [reader, resolver] = await Promise.all([
    read(READER_BASELINE, readFile(path.join(dir, "reader_baseline.json"), "utf8")),
    read(RESOLVER_BASELINE, readFile(path.join(dir, "resolver_tiger_nyc_boston.json"), "utf8")),
  ]);
  return baselineFigures(reader, resolver);
}

/** The share as a percentage with one decimal, computed from the count and the total. */
export const sharePercent = (f: Pick<BaselineFigure, "count" | "total">): string =>
  `${(Math.round((f.count / f.total) * 1000) / 10).toFixed(1)}%`;
