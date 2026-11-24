// Page_Index loader.
// Spec: .kiro/specs/page-reader/design.md section 3; requirements 2.1, 2.2 and 2.4.
//
// The committed file (data/ref/page_index.json, copied to app/data/page_index.json) is
// prefix-compressed: one run per NARA metadata record, in metadata order.
//
//   { "schema_version": 1,
//     "cities": { "boston": { "<ed>": [ { "folder": "...", "prefix": "...", "files": ["..."] } ] },
//                 "manhattan": { ... } } }
//
// The file name of a run entry is `prefix + suffix`. The image index of a file is its position in
// the concatenation of an ED's runs, so index 0 is the cover sheet. It is not a Page.
//
// Reads no environment variable. The file system access is injectable for tests.

import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import type { CoveredCity } from "./types";

/** One census page image. `image_index` is at least 1. */
export interface Page {
  ed: string;
  file: string;
  /** S3 folder of the metadata record this image belongs to. */
  folder: string;
  image_index: number;
}

export interface PageIndex {
  /** True when the ED is listed for the city (it may have no Page, see `pages`). */
  has(city: CoveredCity, ed: string): boolean;
  /** Pages of an ED in image order, image index 1 onward. `[]` for an unknown ED. */
  pages(city: CoveredCity, ed: string): Page[];
  /** The Page with this file name in this ED, or undefined. */
  page(ed: string, file: string): Page | undefined;
}

/** Thrown when the Page_Index file is missing or cannot be parsed (requirement 2.4). */
export class ReaderUnavailableError extends Error {
  readonly code = "reader_unavailable" as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ReaderUnavailableError";
  }
}

export function isReaderUnavailable(e: unknown): e is ReaderUnavailableError {
  return e instanceof ReaderUnavailableError;
}

interface Run {
  folder: string;
  prefix: string;
  files: string[];
}
type CityRuns = Map<string, Run[]>;

const CITIES: readonly CoveredCity[] = ["manhattan", "boston"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseRun(v: unknown, where: string): Run {
  if (
    !isRecord(v) ||
    typeof v.folder !== "string" ||
    typeof v.prefix !== "string" ||
    !Array.isArray(v.files) ||
    !v.files.every((f) => typeof f === "string")
  ) {
    throw new Error(`bad run at ${where}`);
  }
  return { folder: v.folder, prefix: v.prefix, files: v.files as string[] };
}

/** Parse and shape-check the file text. Throws a plain Error on any problem. */
function parseIndex(text: string): Record<CoveredCity, CityRuns> {
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw) || raw.schema_version !== 1 || !isRecord(raw.cities)) {
    throw new Error("unsupported Page_Index layout");
  }
  const out = {} as Record<CoveredCity, CityRuns>;
  for (const city of CITIES) {
    const eds = raw.cities[city];
    if (!isRecord(eds)) throw new Error(`missing city ${city}`);
    const map: CityRuns = new Map();
    for (const [ed, runs] of Object.entries(eds)) {
      if (!Array.isArray(runs)) throw new Error(`bad runs for ${ed}`);
      map.set(ed, runs.map((r, i) => parseRun(r, `${city}/${ed}/${i}`)));
    }
    out[city] = map;
  }
  return out;
}

function buildIndex(cities: Record<CoveredCity, CityRuns>): PageIndex {
  // Expansion is lazy and memoized per ED: a lookup touches at most 4 EDs.
  const expanded = new Map<string, Page[]>();
  const byFile = new Map<string, Map<string, Page>>();
  const edCity = new Map<string, CoveredCity>();
  for (const city of CITIES) for (const ed of cities[city].keys()) edCity.set(ed, city);

  function expand(city: CoveredCity, ed: string): Page[] {
    const hit = expanded.get(ed);
    if (hit) return hit;
    const pages: Page[] = [];
    let index = 0;
    for (const run of cities[city].get(ed) ?? []) {
      for (const suffix of run.files) {
        if (index >= 1) {
          pages.push({ ed, file: run.prefix + suffix, folder: run.folder, image_index: index });
        }
        index += 1;
      }
    }
    const files = new Map<string, Page>();
    for (const p of pages) if (!files.has(p.file)) files.set(p.file, p);
    expanded.set(ed, pages);
    byFile.set(ed, files);
    return pages;
  }

  return {
    has: (city, ed) => cities[city]?.has(ed) === true,
    pages: (city, ed) => (cities[city]?.has(ed) ? expand(city, ed) : []),
    page(ed, file) {
      const city = edCity.get(ed);
      if (!city) return undefined;
      expand(city, ed);
      return byFile.get(ed)?.get(file);
    },
  };
}

/** Parse Page_Index text. Throws ReaderUnavailableError when it cannot be parsed. */
export function parsePageIndex(text: string): PageIndex {
  try {
    return buildIndex(parseIndex(text));
  } catch (e) {
    throw new ReaderUnavailableError("The Page_Index cannot be parsed.", { cause: e });
  }
}

export interface PageIndexLoaderOptions {
  /** Default: `<cwd>/data/page_index.json`. */
  path?: string;
  /** Default: node:fs/promises readFile(path, "utf8"). */
  readFile?: (path: string) => Promise<string>;
}

/**
 * A loader that reads the file once per instance. A failed load is forgotten, so the next call
 * tries again (a failure is never cached). Concurrent callers share one load.
 * Rejects with ReaderUnavailableError when the file is missing or unparseable.
 */
export function createPageIndexLoader(options: PageIndexLoaderOptions = {}): () => Promise<PageIndex> {
  const file = options.path ?? path.join(process.cwd(), "data", "page_index.json");
  const read = options.readFile ?? ((p: string) => fsReadFile(p, "utf8"));
  let pending: Promise<PageIndex> | null = null;
  return () => {
    if (pending) return pending;
    const attempt = (async () => {
      let text: string;
      try {
        text = await read(file);
      } catch (e) {
        throw new ReaderUnavailableError("The Page_Index file cannot be read.", { cause: e });
      }
      return parsePageIndex(text);
    })();
    pending = attempt;
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    return attempt;
  };
}

/** Process-wide loader for the committed file. */
export const loadPageIndex = createPageIndexLoader();
