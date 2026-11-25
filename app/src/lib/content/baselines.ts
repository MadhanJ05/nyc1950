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
export const RESOLVER_BASELINE = "resolver_runtime.json";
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

type Rows = { hit: boolean; confident: boolean }[];

/** The records of one city of `resolver_runtime.json`: `results` is keyed by id, `counts.<city>` holds the hits and the total. */
function cityRows(resolver: unknown, city: "manhattan" | "boston", prefix: string, file: string): { rows: Rows; hits: number; total: number } {
  const counts = pick(resolver, ["counts", city], file) as Record<string, unknown>;
  const results = pick(resolver, ["results"], file);
  if (!isRecord(counts) || !isRecord(results)) throw new Error(`baselines: ${file} is malformed`);
  const rows: Rows = Object.entries(results)
    .filter(([id, r]) => id.startsWith(prefix) && isRecord(r))
    .map(([, r]) => ({ hit: (r as Record<string, unknown>).hit === true, confident: (r as Record<string, unknown>).status === "confident" }));
  return { rows, hits: counts.hits as number, total: counts.total as number };
}

/**
 * The figures, from the parsed baseline files. Throws when one is missing. House numbers: house_ok of house_entries on the
 * Sonnet strip scans. Names: surname_close and given_close of the Sonnet households, added. Resolver: from
 * `resolver_runtime.json`, per city the addresses whose district was found (`counts`) and those placed in a single district
 * (`confident` with `hit`), then the confident placements that were wrong, computed from `results`.
 */
export function baselineFigures(reader: unknown, resolver: unknown): BaselineFigure[] {
  const R = READER_BASELINE;
  const X = RESOLVER_BASELINE;
  const scans = pick(reader, ["scans", "sonnet_strip", "counts"], R) as Record<string, unknown>;
  const surname = pick(reader, ["households", "sonnet", "fields", "surname_close"], R) as Record<string, unknown>;
  const given = pick(reader, ["households", "sonnet", "fields", "given_close"], R) as Record<string, unknown>;
  if (!isRecord(scans) || !isRecord(surname) || !isRecord(given)) throw new Error(`baselines: ${R} is malformed`);
  const names = [surname.correct, given.correct, surname.scored, given.scored];
  const nameCount = names.every(isCount) ? (names[0] as number) + (names[1] as number) : NaN;
  const nameTotal = names.every(isCount) ? (names[2] as number) + (names[3] as number) : NaN;
  const man = cityRows(resolver, "manhattan", "man", X);
  const bos = cityRows(resolver, "boston", "bos", X);
  const single = (c: { rows: Rows }) => c.rows.filter((r) => r.confident && r.hit).length;
  const confident = [...man.rows, ...bos.rows].filter((r) => r.confident);
  const wrong = confident.filter((r) => !r.hit).length;
  const w = "households.sonnet.fields.{surname,given}_close";
  return [
    figure("House numbers read correctly", scans.house_ok, scans.house_entries, R, "scans.sonnet_strip.counts"),
    figure("Names read correctly, surnames and given names, close match", nameCount, nameTotal, R, w),
    figure("Manhattan test addresses whose 1950 district was found", man.hits, man.total, X, "counts.manhattan"),
    figure("Manhattan test addresses placed in a single district", single(man), man.total, X, "results man*"),
    figure("Boston test addresses whose 1950 district was found", bos.hits, bos.total, X, "counts.boston"),
    figure("Boston test addresses placed in a single district", single(bos), bos.total, X, "results bos*"),
    figure("Single-district placements that were wrong", wrong, confident.length, X, "results"),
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
    read(RESOLVER_BASELINE, readFile(path.join(dir, "resolver_runtime.json"), "utf8")),
  ]);
  return baselineFigures(reader, resolver);
}

/** The share as a percentage with one decimal, computed from the count and the total. */
export const sharePercent = (f: Pick<BaselineFigure, "count" | "total">): string =>
  `${(Math.round((f.count / f.total) * 1000) / 10).toFixed(1)}%`;
