// Where the MCP server finds its files. Every path is derived from this file's own location, never from
// `process.cwd()`, so the server behaves the same whether it is launched from the repository root or from `app/`.
//
//   APP_DIR     the app directory (holds `data/`, the committed runtime dataset, and `tests/fixtures/`)
//   REPO_ROOT   its parent (holds `data/cache/`, the gitignored download cache)

import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(APP_DIR, "..");

/** `app/data`: Page_Index, Suppression_List, geocode cache, offline resolver dataset, coverage table. */
export const DATA_DIR = path.join(APP_DIR, "data");

/** The Local_Page_Cache: `<repo>/data/cache/pages`. */
export const PAGE_CACHE_DIR = path.join(REPO_ROOT, "data", "cache", "pages");

/** The Fixture_Pages: `app/tests/fixtures/ui/pages`. */
export const FIXTURE_PAGES_DIR = path.join(APP_DIR, "tests", "fixtures", "ui", "pages");
