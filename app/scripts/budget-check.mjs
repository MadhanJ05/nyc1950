#!/usr/bin/env node
// Budget_Check (experience spec, Req 27.1, 27.2, 27.6).
// Sums the gzipped first-load JavaScript of Home and of the Record_Page from the production build output
// in .next. Needs `next build` to have run (the READER_FIXTURES=1 build is fine). No network, no API key.
// "First-load JS" means what the target browser (Chromium) downloads. Scripts marked `noModule` (Next's legacy
// polyfill chunk) are never fetched by Chromium, so they are excluded from the sum, as in Next's own build report.
// Besides `noModule` scripts, only the Suggestion_Index data (/suggest/*.json) is excluded. Nothing else is.
// The output prints the excluded noModule chunks. Limits are fixed: Home 170 KB, Record 170 KB (gzip, KB = 1000 B).
// Exit 0 when both pages are within budget, 1 when one is over, 2 when the build output is unusable.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// KB = 1000 bytes, the unit `next build` reports. Stricter than 1024.
export const KB = 1000;

export const PAGES = [
  { name: "Home", route: "/", limitKB: 170 },
  { name: "Record", route: "/record/[city]/[slug]", limitKB: 170 },
];

/** A chunk counts toward first-load JS only when it is a script and not the Suggestion_Index data (Req 27.1). */
export function isCountedChunk(file) {
  const clean = file.split("?")[0];
  return clean.endsWith(".js") && !clean.includes("/suggest/") && !clean.startsWith("suggest/");
}

/** Script files that carry the `noModule` attribute in an HTML document (paths as in the src attribute). */
export function noModuleScripts(html) {
  const files = [];
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    if (!/\snomodule\b/i.test(tag)) continue;
    const src = /\ssrc="([^"]+)"/i.exec(tag);
    if (src) files.push(src[1]);
  }
  return files;
}

function normalise(raw) {
  return raw.replace(/^\.?\/?(_next|\.next)\//, "").replace(/^\//, "");
}

/** Unique, counted chunk paths (relative to .next, no leading "/_next/"), in first-seen order. */
export function uniqueChunks(lists, excluded = []) {
  const skip = new Set(excluded.map((raw) => normalise(raw)));
  const seen = new Set();
  for (const list of lists) {
    for (const raw of list) {
      const file = normalise(raw);
      if (isCountedChunk(file) && !skip.has(file)) seen.add(file);
    }
  }
  return [...seen];
}

/** Sum of the gzip sizes in bytes. `gzipBytes(file)` returns the gzip size of one chunk. A shared chunk counts once. */
export function sumGzipBytes(lists, gzipBytes, excluded = []) {
  return uniqueChunks(lists, excluded).reduce((total, file) => total + gzipBytes(file), 0);
}

export function overBudget(bytes, limitKB) {
  return bytes > limitKB * KB;
}

/**
 * Chunks a route loads on first visit, as Next itself lists them in .next/diagnostics/route-bundle-stats.json
 * (shared bootstrap plus the layout and page entry chunks; the nomodule polyfill is not loaded by current browsers).
 */
export function firstLoadChunks(buildDir, page) {
  const file = path.join(buildDir, "diagnostics/route-bundle-stats.json");
  if (!existsSync(file)) throw new Error(`missing ${file}; run \`npm run build\` first`);
  const route = JSON.parse(readFileSync(file, "utf8")).find((r) => r.route === page.route);
  if (!route) throw new Error(`route ${page.route} not found in ${file}`);
  return [route.firstLoadChunkPaths];
}

/** noModule scripts in the route's prerendered HTML, when the build has one (dynamic-param routes may not). */
function noModuleChunks(buildDir, page) {
  const name = page.route === "/" ? "index" : page.route.slice(1);
  const file = path.join(buildDir, "server/app", `${name}.html`);
  return existsSync(file) ? noModuleScripts(readFileSync(file, "utf8")) : [];
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const buildDir = path.join(root, ".next");
  if (!existsSync(path.join(buildDir, "BUILD_ID"))) {
    console.error("budget-check: no production build in .next. Run `npm run build` first.");
    process.exit(2);
  }
  const gzipBytes = (file) => gzipSync(readFileSync(path.join(buildDir, file)), { level: 9 }).length;
  let failed = false;
  for (const page of PAGES) {
    let bytes;
    let excluded = [];
    try {
      excluded = noModuleChunks(buildDir, page).map(normalise).filter((f) => existsSync(path.join(buildDir, f)));
      const lists = firstLoadChunks(buildDir, page);
      const listed = new Set(lists.flat().map(normalise));
      excluded = excluded.filter((f) => listed.has(f));
      bytes = sumGzipBytes(lists, gzipBytes, excluded);
    } catch (err) {
      console.error(`budget-check: ${page.name} (${page.route}): ${err.message}`);
      process.exit(2);
    }
    const over = overBudget(bytes, page.limitKB);
    failed ||= over;
    console.log(`${over ? "FAIL" : "ok  "} ${page.name.padEnd(6)} ${page.route.padEnd(24)} ${(bytes / KB).toFixed(1)} KB gzip, limit ${page.limitKB} KB`);
    const skipped = excluded.reduce((n, f) => n + gzipBytes(f), 0);
    console.log(`     noModule scripts excluded from the sum: ${excluded.length} (${(skipped / KB).toFixed(1)} KB gzip; Next's route list does not include the polyfill chunk)`);
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
