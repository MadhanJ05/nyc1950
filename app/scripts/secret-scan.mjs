#!/usr/bin/env node
// Build-output secret scan (nyc-map Req 10.9, task 3.14).
//
// Usage: NYC_API_KEY=fake-nyc-key-DO-NOT-USE node scripts/secret-scan.mjs [nextDir]   (nextDir defaults to app/.next)
// The NYC_API_KEY given must be the one the build was made with.
//
// Scans every file under <nextDir>/static (client chunks, CSS, source maps, media) and the prerendered pages the
// browser receives, <nextDir>/server/app/**/*.html and *.rsc, for two patterns:
//   "key value"    the NYC_API_KEY value this process was given (scripts/e2e.sh passes the build's obvious fake key)
//   "api.nyc.gov"  the upstream host, in any case
// The server route bundles (*.js under server/) are not scanned: they are never sent to the browser, and the tile route
// legitimately holds the upstream host.
//
// Never prints the key value: a hit prints only the file path (relative to nextDir) and the pattern name.
// Exit 0: clean. Exit 1: a hit, NYC_API_KEY missing or empty, or <nextDir>/static missing (a scan of nothing is no pass).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "api.nyc.gov";

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function main() {
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const nextDir = path.resolve(process.argv[2] ?? path.join(appDir, ".next"));
  const key = process.env.NYC_API_KEY ?? "";
  if (key.trim() === "") {
    console.error("secret-scan: FAIL NYC_API_KEY is not set; give the key the build was made with (an obvious fake).");
    return 1;
  }
  const staticDir = path.join(nextDir, "static");
  if (!existsSync(staticDir) || !statSync(staticDir).isDirectory()) {
    console.error(`secret-scan: FAIL ${path.relative(process.cwd(), staticDir) || staticDir} is missing; build first.`);
    return 1;
  }

  const files = walk(staticDir, []);
  const pagesDir = path.join(nextDir, "server", "app");
  if (existsSync(pagesDir)) {
    files.push(...walk(pagesDir, []).filter((f) => f.endsWith(".html") || f.endsWith(".rsc")));
  }

  const keyBytes = Buffer.from(key, "utf8");
  let hits = 0;
  for (const file of files) {
    const bytes = readFileSync(file);
    const rel = path.relative(nextDir, file);
    if (bytes.indexOf(keyBytes) !== -1) {
      console.error(`secret-scan: HIT ${rel} (key value)`);
      hits += 1;
    }
    if (bytes.toString("latin1").toLowerCase().includes(HOST)) {
      console.error(`secret-scan: HIT ${rel} (${HOST})`);
      hits += 1;
    }
  }
  if (hits > 0) {
    console.error(`secret-scan: FAIL ${hits} hit(s) in ${files.length} files`);
    return 1;
  }
  console.log(`secret-scan: PASS ${files.length} files, no key value and no ${HOST}`);
  return 0;
}

process.exitCode = main();
