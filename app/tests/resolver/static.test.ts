// Static smoke checks for the district-resolver (Requirements 3.5, 5.2, 10.3, 19.1, 19.2, 19.8).
// Reads source and committed data files only. No network, no Anthropic calls.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { DATA_FILES } from "../../scripts/copy-data.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const appRoot = path.join(repoRoot, "app");
const resolverDir = path.join(appRoot, "src", "lib", "resolver");

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTs(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

function rel(file: string): string {
  return path.relative(resolverDir, file).split(path.sep).join("/");
}

/** Drop block and line comments, keeping `://` of URLs. Good enough for a grep-style check. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const files = listTs(resolverDir).map((f) => ({ file: f, name: rel(f), text: readFileSync(f, "utf8") }));
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

describe("resolver static checks", () => {
  it("finds the resolver source files", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("19.1: no resolver file imports @anthropic-ai/sdk or references overpass", () => {
    for (const f of files) {
      expect(f.text, `${f.name} mentions the Anthropic SDK`).not.toMatch(/@anthropic-ai/i);
      expect(f.text, `${f.name} imports an anthropic module`).not.toMatch(/from\s+["'][^"']*anthropic[^"']*["']/i);
      expect(f.text, `${f.name} references overpass`).not.toMatch(/overpass/i);
    }
  });

  // The page-reader spec adds the SDK to the app for the reader only. The resolver files are
  // still checked above, so the resolver stays free of Claude calls (19.1).
  it("19.1: the app's Anthropic SDK dependency (page-reader) is pinned to an exact version", () => {
    const pkg = readJson(path.join(appRoot, "package.json"));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    for (const name of Object.keys(deps).filter((d) => /anthropic/i.test(d))) {
      expect(name).toBe("@anthropic-ai/sdk");
      expect(deps[name]).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("19.2: only the known modules read files from disk", () => {
    const readers = files
      .filter((f) => /\breadFile(Sync)?\s*\(|\bcreateReadStream\b|\bfsReadFile\b|from\s+["'](node:)?fs(\/promises)?["']/.test(stripComments(f.text)))
      .map((f) => f.name);
    // blockRule: Block_Rule file. coverage: Coverage_Table. dataset: Outline_Dataset.
    // cache/file: the file-backed geocode cache (harness and refresh script only, see next test).
    expect(readers).toEqual(["blockRule.ts", "cache/file.ts", "coverage.ts", "dataset.ts"]);
  });

  it("19.2: the data file paths named in resolver code are the allowed ones", () => {
    const allowed = new Set([
      "coverage.json",
      "manhattan_block_rule.json",
      "${city}.geojson", // manhattan.geojson / boston.geojson, see dataset.ts fileName()
      // cache/file.ts no longer names a file: its callers pass the path (no path outside app/ in the bundle).
    ]);
    const found = new Set<string>();
    for (const f of files) {
      for (const m of stripComments(f.text).matchAll(/["'`]([\w${}./-]+\.(?:geo)?json)["'`]/g)) found.add(m[1]);
    }
    expect([...found].filter((p) => !allowed.has(p))).toEqual([]);
    // Every allowed path is actually used, so a rename cannot slip past this list unnoticed.
    expect([...found].sort()).toEqual([...allowed].sort());
  });

  it("19.2: dataset.ts only builds file names for the two covered cities", () => {
    const ds = files.find((f) => f.name === "dataset.ts")!.text;
    expect(ds).toMatch(/type\s+CoveredCity\b|CoveredCity/);
    const types = readFileSync(path.join(resolverDir, "types.ts"), "utf8");
    expect(types).toMatch(/CoveredCity\s*=\s*"manhattan"\s*\|\s*"boston"/);
  });

  it("19.2: the file-backed geocode cache is not wired into the route or the resolver core", () => {
    const importers: string[] = [];
    for (const f of files) {
      if (f.name === "cache/file.ts") continue;
      if (/cache\/file["']/.test(f.text)) importers.push(f.name);
    }
    const appDir = path.join(appRoot, "src", "app");
    for (const f of listTs(appDir)) {
      if (/cache\/file["']/.test(readFileSync(f, "utf8"))) importers.push(path.relative(appRoot, f));
    }
    expect(importers).toEqual([]);
  });

  it("19.8: the runtime data files total well under 250 MB", () => {
    let total = 0;
    for (const { src } of DATA_FILES as { src: string; required: boolean }[]) {
      const p = path.join(repoRoot, src);
      try {
        total += statSync(p).size;
      } catch {
        // An optional file may be absent.
      }
    }
    expect(total).toBeGreaterThan(0);
    // 25 MB is 10% of the Vercel Hobby limit, with plenty of headroom for the app bundle itself.
    expect(total).toBeLessThan(25 * 1024 * 1024);
  });
});

describe("committed reference tables", () => {
  const coveragePath = path.join(repoRoot, "data", "ref", "coverage.json");
  const aliasPath = path.join(repoRoot, "data", "ref", "aliases.json");

  it("10.3: the Coverage_Table has the required cities, states, aliases and ZIPs", () => {
    const table = readJson(coveragePath);
    expect(table.cities.manhattan.state).toBe("NY");
    expect(table.cities.boston.state).toBe("MA");
    expect(table.cities.manhattan.aliases).toEqual(
      expect.arrayContaining(["Manhattan", "New York", "New York City", "NYC", "NY"]),
    );
    expect(table.cities.boston.aliases).toEqual(
      expect.arrayContaining([
        "Boston", "Allston", "Brighton", "Charlestown", "Dorchester", "East Boston", "Hyde Park",
        "Jamaica Plain", "Mattapan", "Roslindale", "Roxbury", "South Boston", "West Roxbury",
        "Back Bay", "Beacon Hill", "South End", "North End", "West End", "Mission Hill", "Fenway",
      ]),
    );

    const covers = (zips: (number | [number, number])[], zip: number) =>
      zips.some((z) => (Array.isArray(z) ? zip >= z[0] && zip <= z[1] : z === zip));
    for (let z = 10001; z <= 10282; z++) expect(covers(table.cities.manhattan.zips, z), `ZIP ${z}`).toBe(true);
    for (let z = 2108; z <= 2137; z++) expect(covers(table.cities.boston.zips, z), `ZIP 0${z}`).toBe(true);
    for (const z of [2163, 2199, 2203, 2210, 2215]) expect(covers(table.cities.boston.zips, z), `ZIP 0${z}`).toBe(true);
  });

  it("10.3: the copy shipped in app/data (when present) matches the committed table", () => {
    const shipped = path.join(appRoot, "data", "coverage.json");
    let text: string;
    try {
      text = readFileSync(shipped, "utf8");
    } catch {
      return; // not copied yet: `npm run prebuild` creates it
    }
    expect(JSON.parse(text)).toEqual(readJson(coveragePath));
  });

  it("5.2: the Alias_Table has the Manhattan 4th Ave and 6th Ave entries", () => {
    const table = readJson(aliasPath);
    const entries: { old: string; new?: string; vanished?: boolean; source: string }[] = table.cities.manhattan;
    const fourth = entries.find((e) => e.old === "4th Ave");
    const sixth = entries.find((e) => e.old === "6th Ave");
    expect(fourth?.new).toBe("Park Ave S");
    expect(fourth?.vanished).toBeUndefined();
    expect(sixth?.new).toBe("Avenue of the Americas");
    expect(sixth?.vanished).toBeUndefined();
  });

  it("3.5: the Outline_Builder modules never call or import the Overpass helpers", () => {
    // pipeline/resolver.py (legacy prototype) still defines overpass() and OVERPASS; tiger2.py imports
    // other names from it. The builder must not import those two names, call them or name an Overpass URL.
    const builder = ["build_outlines", "corners", "landmarks", "ref_data", "street_key", "block_rule", "tiger2"];
    for (const mod of builder) {
      const text = readFileSync(path.join(repoRoot, "pipeline", `${mod}.py`), "utf8");
      const code = text
        .split("\n")
        .filter((l) => !l.trim().startsWith("#"))
        .join("\n");
      expect(code, `${mod}.py names an Overpass URL`).not.toMatch(/overpass-api|overpass\/api/i);
      expect(code, `${mod}.py calls overpass()`).not.toMatch(/\boverpass\s*\(/);
      expect(code, `${mod}.py uses OVERPASS`).not.toMatch(/\bOVERPASS\b/);
      expect(code, `${mod}.py imports polygon`).not.toMatch(/^\s*(from|import)\s+polygon\b/m);
    }
  });

  it("5.2: every alias entry has one of new or vanished, and a source of 1 to 500 characters", () => {
    const table = readJson(aliasPath);
    for (const [city, entries] of Object.entries(table.cities) as [string, Record<string, unknown>[]][]) {
      for (const e of entries) {
        const label = `${city}: ${String(e.old)}`;
        expect(typeof e.old === "string" && e.old.trim() !== "", label).toBe(true);
        expect(("new" in e) !== ("vanished" in e), `${label} needs exactly one of new/vanished`).toBe(true);
        const src = e.source as string;
        expect(typeof src === "string" && src.length >= 1 && src.length <= 500, `${label} source`).toBe(true);
      }
    }
  });
});
