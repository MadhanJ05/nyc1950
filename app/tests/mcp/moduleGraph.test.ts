// Money guard for the census MCP server (Requirements 1.4, 8.1, 8.2).
// Walks the static import graph from app/mcp/server.ts with a regex (no bundler) and checks that the
// Anthropic SDK and the model-calling reader modules are unreachable. No network, no Anthropic calls.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const appRoot = path.resolve(import.meta.dirname, "..", "..");
const entry = path.join(appRoot, "mcp", "server.ts");

/** Drop block and line comments, keeping `://` of URLs. Good enough for a grep-style check. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Module specifiers of static imports, re-exports and dynamic `import("...")`, type-only ones included. */
function specifiers(src: string): string[] {
  const text = stripComments(src);
  const found: string[] = [];
  for (const m of text.matchAll(/\b(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']/g)) found.push(m[1]);
  for (const m of text.matchAll(/\bimport\s*["']([^"']+)["']/g)) found.push(m[1]);
  for (const m of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.push(m[1]);
  return found;
}

function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(appRoot, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
  for (const c of candidates) if (/\.tsx?$/.test(c) && existsSync(c)) return c;
  // Allow `./x.js` written for a `.ts` file.
  const swapped = base.replace(/\.jsx?$/, "");
  for (const c of [`${swapped}.ts`, `${swapped}.tsx`]) if (existsSync(c)) return c;
  throw new Error(`cannot resolve "${spec}" imported from ${path.relative(appRoot, from)}`);
}

function walk(start: string): { files: Set<string>; external: Set<string> } {
  const files = new Set<string>();
  const external = new Set<string>();
  const queue = [start];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const next = resolveLocal(file, spec);
      if (next) queue.push(next);
      else external.add(spec);
    }
  }
  return { files, external };
}

const graph = walk(entry);
const rel = (f: string) => path.relative(appRoot, f).split(path.sep).join("/");
const reachable = new Set([...graph.files].map(rel));

describe("MCP server module graph", () => {
  it("walks a plausible graph from mcp/server.ts, fixture seeding included", () => {
    expect(reachable.has("mcp/server.ts")).toBe(true);
    expect(reachable.has("mcp/tools.ts")).toBe(true);
    expect(reachable.has("mcp/fixtureSeed.ts")).toBe(true);
    expect(reachable.has("src/lib/reader/cache.ts")).toBe(true);
    expect(reachable.has("src/lib/resolver/resolve.ts")).toBe(true);
    expect(graph.external.has("@modelcontextprotocol/sdk/server/mcp.js")).toBe(true);
  });

  it("8.1: @anthropic-ai/sdk is not reachable from server.ts", () => {
    const hits = [...graph.external].filter((s) => /^@anthropic-ai\//.test(s));
    expect(hits).toEqual([]);
  });

  it("8.1: src/lib/reader/model.ts is not reachable from server.ts", () => {
    expect(reachable.has("src/lib/reader/model.ts")).toBe(false);
  });

  it("8.1: no model-calling reader module is reachable from server.ts", () => {
    const banned = ["model", "bind", "handlers", "header", "read", "scan", "pageOps", "cost"].map(
      (n) => `src/lib/reader/${n}.ts`,
    );
    expect(banned.filter((f) => reachable.has(f))).toEqual([]);
    // Sanity: the banned files exist, so a rename cannot silently turn this check into a no-op.
    for (const f of banned) expect(existsSync(path.join(appRoot, f)), `${f} exists`).toBe(true);
  });

  it("8.2: @modelcontextprotocol/sdk and zod are pinned to exact versions", () => {
    const pkg = JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8"));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) } as Record<string, string>;
    for (const name of ["@modelcontextprotocol/sdk", "zod"]) {
      expect(deps[name], `${name} is declared`).toBeDefined();
      expect(deps[name], `${name} must have no range character`).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    }
  });
});
