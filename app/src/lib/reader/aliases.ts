// Alias_Table loader of the page reader.
// Spec: .kiro/specs/page-reader/design.md (Alias_Table); requirement 5.6.
//
// The committed file is `data/ref/aliases.json`. `scripts/copy-data.mjs` copies it, flat, to
// `app/data/aliases.json`, and the route reads it from `<cwd>/data/aliases.json` (the same layout as the
// resolver data and the Page_Index). Reads no environment variable. The file system access is injectable.

import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import { buildAliasIndex, type AliasIndex } from "./match";
import { ReaderUnavailableError } from "./pageIndex";

export interface AliasLoaderOptions {
  /** Default: `<cwd>/data/aliases.json`. */
  path?: string;
  /** Default: node:fs/promises readFile(path, "utf8"). */
  readFile?: (path: string) => Promise<string>;
}

/**
 * A loader that reads the file once per instance. A failed load is forgotten, so the next call tries again;
 * it is never turned into an empty table (a missing alias file would silently drop street matches).
 * Rejects with `ReaderUnavailableError` when the file is missing, unreadable or invalid. Concurrent callers
 * share one load.
 */
export function createAliasLoader(options: AliasLoaderOptions = {}): () => Promise<AliasIndex> {
  const file = options.path ?? path.join(process.cwd(), "data", "aliases.json");
  const read = options.readFile ?? ((p: string) => fsReadFile(p, "utf8"));
  let pending: Promise<AliasIndex> | null = null;
  return () => {
    if (pending) return pending;
    const attempt = (async () => {
      let text: string;
      try {
        text = await read(file);
      } catch (e) {
        throw new ReaderUnavailableError("The Alias_Table file cannot be read.", { cause: e });
      }
      try {
        return buildAliasIndex(JSON.parse(text) as unknown);
      } catch (e) {
        throw new ReaderUnavailableError("The Alias_Table cannot be parsed.", { cause: e });
      }
    })();
    pending = attempt;
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    return attempt;
  };
}

/** Process-wide loader for the committed file. */
export const loadAliases = createAliasLoader();
