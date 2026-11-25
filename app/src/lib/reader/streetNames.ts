// Loader of the Known_Street_Set (requirement 22.7, 22.9, 22.10; design 19.7 and 19.8).
//
// One set per (city, ED): the street names of the ED's sides in the committed outline (`getDataset()`, which includes
// 1950 streets that no longer exist) plus the city's Street_Name_List (`data/ref/street_names.json`, built offline by
// pipeline/build_street_names.py). `scripts/copy-data.mjs` copies the list, flat, to `app/data/street_names.json`, and
// this loader reads `<cwd>/data/street_names.json`, like the Alias_Table and the Page_Index. Reads no environment
// variable. The file system and the dataset are injectable.
//
// When either source cannot be loaded, or the ED is not in the outline, the answer is `null`: a partial set could snap
// to the wrong street, so no snap happens for that ED. A failed load is not remembered, so the next call retries.

import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import { getDataset, type Dataset } from "../resolver/dataset";
import type { KvStore } from "./cache";
import { LOOKUP_TTL_SEC, lookupCountersKey } from "./lookup";
import { safeLog, type ReaderLogger } from "./log";
import { buildKnownStreetSet, type KnownStreetSet, type ListedStreet } from "./streets";
import type { CoveredCity } from "./types";

const CITIES: readonly CoveredCity[] = ["manhattan", "boston"];

/** The Street_Name_List of each city, as read from `street_names.json`. */
export type StreetNameList = Readonly<Record<CoveredCity, readonly ListedStreet[]>>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Parse the parsed JSON of `data/ref/street_names.json` (`schema_version` 1): `cities.<city>` is a non-empty list of
 * display names for each Covered_City, and `in_1950_only.<city>` (optional) lists names of it that exist in the 1950
 * outlines only. Throws an Error naming the problem (never a street) when the shape is wrong.
 */
export function parseStreetNames(raw: unknown): StreetNameList {
  if (!isRecord(raw)) throw new Error("street_names: not an object");
  if (raw.schema_version !== 1) throw new Error("street_names: unsupported schema_version");
  if (!isRecord(raw.cities)) throw new Error("street_names: missing `cities`");
  const only = raw.in_1950_only;
  if (only !== undefined && !isRecord(only)) throw new Error("street_names: `in_1950_only` is not an object");
  const out = {} as Record<CoveredCity, ListedStreet[]>;
  for (const city of CITIES) {
    const names = raw.cities[city];
    if (!isStringArray(names) || names.length === 0) throw new Error(`street_names: no names for "${city}"`);
    const flagged = only?.[city];
    if (flagged !== undefined && !isStringArray(flagged)) throw new Error(`street_names: bad in_1950_only for "${city}"`);
    const flaggedSet = new Set(flagged ?? []);
    out[city] = names.map((name) => ({ name, in1950Only: flaggedSet.has(name) }));
  }
  return out;
}

export interface KnownStreetsLoaderOptions {
  /** Default: `<cwd>/data/street_names.json`. */
  path?: string;
  /** Default: node:fs/promises readFile(path, "utf8"). */
  readFile?: (path: string) => Promise<string>;
  /** Default: the resolver's `getDataset()` (one load per process). */
  dataset?: () => Promise<Dataset>;
}

/** The loader that `ReaderDeps.knownStreets` holds: the set of one ED of a city, or `null` when it cannot be built. */
export type KnownStreetsLoader = (city: CoveredCity, ed: string) => Promise<KnownStreetSet | null>;

/**
 * A loader that reads the list once per instance and builds each (city, ED) set once. Resolves `null`, never
 * rejects: the Street_Name_List or the outline cannot be read or parsed, or the ED has no Feature in the city's
 * outline. A `null` is not remembered.
 */
export function createKnownStreetsLoader(options: KnownStreetsLoaderOptions = {}): KnownStreetsLoader {
  const file = options.path ?? path.join(process.cwd(), "data", "street_names.json");
  const read = options.readFile ?? ((p: string) => fsReadFile(p, "utf8"));
  const dataset = options.dataset ?? (() => getDataset());

  let listPending: Promise<StreetNameList> | null = null;
  const loadList = (): Promise<StreetNameList> => {
    if (listPending) return listPending;
    const attempt = read(file).then((text) => parseStreetNames(JSON.parse(text) as unknown));
    listPending = attempt;
    attempt.catch(() => {
      if (listPending === attempt) listPending = null;
    });
    return attempt;
  };

  const sets = new Map<string, Promise<KnownStreetSet | null>>();
  const build = async (city: CoveredCity, ed: string): Promise<KnownStreetSet | null> => {
    try {
      const [list, data] = await Promise.all([loadList(), dataset()]);
      const outline = data.cities[city]?.byEd.get(ed);
      if (outline === undefined) return null;
      return buildKnownStreetSet(city, outline.sides, list[city]);
    } catch {
      return null;
    }
  };

  return (city, ed) => {
    const k = `${city}|${ed}`;
    let p = sets.get(k);
    if (p === undefined) {
      const attempt = build(city, ed);
      p = attempt;
      sets.set(k, attempt);
      void attempt.then((v) => {
        if (v === null && sets.get(k) === attempt) sets.delete(k);
      });
    }
    return p;
  };
}

/** Process-wide loader for the committed files. The route files bind it as `ReaderDeps.knownStreets`. */
export const loadKnownStreets: KnownStreetsLoader = createKnownStreetsLoader();

export interface KnownStreetsDeps {
  /** Absent in tests that do not bind it: then no snap and no log. The routes always bind it. */
  knownStreets?: KnownStreetsLoader;
  store: KvStore;
  log: ReaderLogger;
}

/**
 * The Known_Street_Set of an ED for one request of a Lookup. When it cannot be loaded the answer is `null` (no snap,
 * the Lookup goes on with the Written_Streets and Effective_Streets) and a `street_names_unavailable` event with the
 * ED and no street is logged ONCE per ED per Lookup: the first `HINCRBY` of the counter field `sn:<ed>` that returns 1
 * logs, so the later requests of the Lookup stay quiet (requirement 22.10). A counter that cannot be moved logs
 * the event again rather than lose it. Never throws.
 */
export async function knownStreetsFor(
  deps: KnownStreetsDeps,
  lookupId: string,
  city: CoveredCity,
  ed: string,
): Promise<KnownStreetSet | null> {
  if (deps.knownStreets === undefined) return null;
  let set: KnownStreetSet | null = null;
  try {
    set = await deps.knownStreets(city, ed);
  } catch {
    set = null;
  }
  if (set !== null) return set;
  let first = true;
  try {
    first = (await deps.store.hincrBy(lookupCountersKey(lookupId), `sn:${ed}`, 1, LOOKUP_TTL_SEC)) === 1;
  } catch {
    /* log anyway */
  }
  if (first) safeLog(deps.log, { code: "street_names_unavailable", ed });
  return null;
}
