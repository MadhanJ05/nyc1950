// Server loader of the committed Lot_Index (requirement 19.11: read only on the server, never sent as a file).
// Spec: .kiro/specs/nyc-map/design.md section 16.2 ("The Lot_Route and the Here_Route share the same loader").
//
// The source of truth is `data/ref/lot_index.json`; `scripts/copy-data.mjs` copies it, flat, to
// `app/data/lot_index.json`, and the routes read it from `<cwd>/data/lot_index.json` like the other loaders.
// `server-only` makes a client import a build error; Next.js resolves it internally (no package needed), and
// the Component_Tests alias it to Next's empty module. Reads no environment variable.

import "server-only";
import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import { lotEntryFromTuple, type LotEntry, type LotIndex } from "./lotIndex";

/** The Lot_Index is missing, unreadable or malformed. The Lot_Route and the Here_Route answer HTTP 503. */
export class LotIndexUnavailableError extends Error {
  readonly code = "lot_index_unavailable" as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LotIndexUnavailableError";
  }
}

export function isLotIndexUnavailable(e: unknown): e is LotIndexUnavailableError {
  return e instanceof LotIndexUnavailableError;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isEntry = (v: unknown): v is LotEntry =>
  isRecord(v) &&
  typeof v.bbl === "string" &&
  /^\d{10}$/.test(v.bbl) &&
  Number.isInteger(v.year) &&
  typeof v.approximate === "boolean" &&
  typeof v.conflict === "boolean" &&
  Number.isFinite(v.lat) &&
  Number.isFinite(v.lon);

/**
 * Check a parsed Lot_Index: an object whose every value is a Lot_Entry, either in the on-disk tuple form
 * (`[bbl, year, approximate, conflict, lat, lon]`, see LOT_ENTRY_ORDER) or as a six-field object. Returns a frozen
 * index of six-field LotEntry objects. Throws naming the first bad key.
 */
export function parseLotIndex(raw: unknown): LotIndex {
  if (!isRecord(raw)) throw new Error("lot_index: not an object");
  const out: Record<string, LotEntry> = {};
  for (const [k, v] of Object.entries(raw)) {
    const e = Array.isArray(v) ? lotEntryFromTuple(v) : isEntry(v) ? v : null;
    if (!k.includes("|") || e === null) throw new Error(`lot_index: bad entry ${JSON.stringify(k)}`);
    Object.defineProperty(out, k, { value: e, enumerable: true, writable: false, configurable: false });
  }
  return Object.freeze(out);
}

export interface LotIndexLoaderOptions {
  /** Default: `<cwd>/data/lot_index.json`. */
  path?: string;
  /** Default: node:fs/promises readFile(path, "utf8"). */
  readFile?: (path: string) => Promise<string>;
}

/**
 * A loader that parses the file once per instance; concurrent callers share one load. A failed load is
 * forgotten, so the next call tries again, and it is never turned into an empty index (that would silently
 * answer "no lot"). Rejects with `LotIndexUnavailableError` when the file is missing, unreadable or invalid.
 */
export function createLotIndexLoader(options: LotIndexLoaderOptions = {}): () => Promise<LotIndex> {
  const file = options.path ?? path.join(process.cwd(), "data", "lot_index.json");
  const read = options.readFile ?? ((p: string) => fsReadFile(p, "utf8"));
  let pending: Promise<LotIndex> | null = null;
  return () => {
    if (pending) return pending;
    const attempt = (async () => {
      let text: string;
      try {
        text = await read(file);
      } catch (e) {
        throw new LotIndexUnavailableError("The Lot_Index file cannot be read.", { cause: e });
      }
      try {
        return parseLotIndex(JSON.parse(text) as unknown);
      } catch (e) {
        throw new LotIndexUnavailableError("The Lot_Index cannot be parsed.", { cause: e });
      }
    })();
    pending = attempt;
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    return attempt;
  };
}

/** Process-wide loader of the committed file, shared by the Lot_Route and the Here_Route. */
export const loadLotIndex = createLotIndexLoader();
