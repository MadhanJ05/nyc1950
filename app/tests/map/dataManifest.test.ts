// Map_Data and Map_Glyphs hashes and imports (nyc-map task 6.2; Req 54.4, 54.5; design 5.3 and 15.5).
//
// - Every file named in src/lib/map/dataManifest.json exists under public/map-data/ (a `<set>.<sha8>.json` file) or
//   public/map-glyphs/ (a `<stack>.<sha8>/0-255.pbf` file), and its sha8 (first 8 hex digits of the SHA-256 of the
//   file bytes, pipeline/map_data.py `sha8`) matches the name. A glyph stack's sha8 hashes its `.pbf` bytes (design 5.3).
// - Every hashed file present under those two directories also matches its name, named in the manifest or not.
// - No app/src module imports a Map_Data or glyph file (they are fetched at run time, never bundled).
//
// The checks are pure functions over a file reader, run once on the committed tree (which may hold `{}` and no files
// before group 6 builds the sets) and on small in-memory trees, so they stay meaningful while the manifest is empty.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/lib/map/dataManifest.json";

const APP = join(__dirname, "..", "..");
const PUBLIC = join(APP, "public");
const SRC = join(APP, "src");

/** The file-set keys of the manifest (pipeline/map_data.py FILE_SETS); `glyphs` is the other key. */
const FILE_SETS = ["avenues", "basemap", "coverage", "districts", "landmarks", "landmarks_fixture", "names", "numbers", "places", "streets", "vanished"] as const;
const NULLABLE = new Set<string>(["landmarks_fixture"]);
const GLYPH_ROLES = ["mono", "text"] as const;
const GLYPH_RANGE = "0-255.pbf";
/** The immutable routes of next.config.ts. */
const DATA_FILE = /^([a-z_-]+)\.([0-9a-f]{8})\.json$/;
const GLYPH_STACK = /^([a-z0-9-]+)\.([0-9a-f]{8})$/;

export const sha8 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 8);

/** Reads a path relative to public/, or null when it is not a file. */
export type Reader = (rel: string) => Uint8Array | null;

/** The public/ paths a manifest names, with the problems of its shape. */
export function manifestFiles(m: unknown): { files: { key: string; rel: string; hash: string }[]; problems: string[] } {
  const files: { key: string; rel: string; hash: string }[] = [];
  const problems: string[] = [];
  if (!m || typeof m !== "object" || Array.isArray(m)) return { files, problems: ["manifest is not a JSON object"] };
  for (const [key, value] of Object.entries(m as Record<string, unknown>)) {
    if ((FILE_SETS as readonly string[]).includes(key)) {
      if (value === null && NULLABLE.has(key)) continue;
      const hit = typeof value === "string" ? DATA_FILE.exec(value) : null;
      if (!hit || hit[1] !== key) {
        problems.push(`${key}: ${JSON.stringify(value)} is not a ${key}.<sha8>.json name`);
        continue;
      }
      files.push({ key, rel: `map-data/${value}`, hash: hit[2] });
    } else if (key === "glyphs") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        problems.push(`glyphs: ${JSON.stringify(value)} is not a { mono, text } object`);
        continue;
      }
      const g = value as Record<string, unknown>;
      for (const role of Object.keys(g)) {
        if (!(GLYPH_ROLES as readonly string[]).includes(role)) problems.push(`glyphs.${role}: unknown glyph role`);
      }
      for (const role of GLYPH_ROLES) {
        const stack = g[role];
        const hit = typeof stack === "string" ? GLYPH_STACK.exec(stack) : null;
        if (!hit) {
          problems.push(`glyphs.${role}: ${JSON.stringify(stack)} is not a <stack>.<sha8> name`);
          continue;
        }
        files.push({ key: `glyphs.${role}`, rel: `map-glyphs/${stack}/${GLYPH_RANGE}`, hash: hit[2] });
      }
    } else {
      problems.push(`${key}: unknown manifest key`);
    }
  }
  return { files, problems };
}

/** Every problem with a manifest against the files a reader sees: shape, a missing file, or a hash that differs. */
export function checkManifest(m: unknown, read: Reader): string[] {
  const { files, problems } = manifestFiles(m);
  for (const f of files) {
    const bytes = read(f.rel);
    if (bytes === null) problems.push(`${f.key}: ${f.rel} does not exist`);
    else if (sha8(bytes) !== f.hash) problems.push(`${f.key}: ${f.rel} hashes to ${sha8(bytes)}, not ${f.hash}`);
  }
  return problems;
}

/** A hash problem for one hashed public/ path (`map-data/<set>.<sha8>.json` or `map-glyphs/<stack>.<sha8>/0-255.pbf`). */
export function checkHashedPath(rel: string, bytes: Uint8Array): string | null {
  const parts = rel.split("/");
  const hit =
    parts[0] === "map-data" && parts.length === 2
      ? DATA_FILE.exec(parts[1])
      : parts[0] === "map-glyphs" && parts.length === 3
        ? GLYPH_STACK.exec(parts[1])
        : null;
  if (!hit) return null;
  const got = sha8(bytes);
  return got === hit[2] ? null : `${rel} hashes to ${got}, not ${hit[2]}`;
}

/** The module specifiers of one source text: static, side-effect, dynamic and `export from` imports, `require`,
 * `new URL(…, import.meta.url)` and CSS `@import` / `url()`. */
export function specifiers(text: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\bfrom\s*["'`]([^"'`]+)["'`]/g,
    /\bimport\s*["'`]([^"'`]+)["'`]/g,
    /\bimport\s*\(\s*["'`]([^"'`]+)["'`]/g,
    /\brequire\s*\(\s*["'`]([^"'`]+)["'`]/g,
    /\bnew\s+URL\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*import\.meta\.url/g,
    /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g,
    /\burl\(\s*["']?([^"')\s]+)["']?\s*\)/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) out.push(m[1]);
  return [...new Set(out)];
}

/** Whether a module specifier points at a Map_Data or Map_Glyphs file. */
export function isMapDataSpecifier(spec: string): boolean {
  const path = spec.split(/[?#]/)[0];
  const base = path.split("/").pop() ?? "";
  return /(^|\/)map-(data|glyphs)(\/|$)/.test(path) || /\.pbf$/.test(path) || DATA_FILE.test(base);
}

const fsReader: Reader = (rel) => {
  const p = join(PUBLIC, rel);
  return existsSync(p) && statSync(p).isFile() ? readFileSync(p) : null;
};

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const bytes = (s: string) => new TextEncoder().encode(s);
const memReader =
  (files: Record<string, Uint8Array>): Reader =>
  (rel) =>
    files[rel] ?? null;

describe("the committed dataManifest.json", () => {
  it("names only files that exist and whose name's hash matches their content", () => {
    expect(checkManifest(manifest as unknown, fsReader)).toEqual([]);
  });

  it("leaves no hashed Map_Data or glyph file whose name's hash differs from its content", () => {
    const problems: string[] = [];
    for (const root of ["map-data", "map-glyphs"]) {
      for (const abs of walk(join(PUBLIC, root))) {
        const rel = relative(PUBLIC, abs).split("\\").join("/");
        const p = checkHashedPath(rel, readFileSync(abs));
        if (p) problems.push(p);
      }
    }
    expect(problems).toEqual([]);
  });

  it("is imported by no app/src module as a Map_Data or glyph file (Req 54.4)", () => {
    const offenders: string[] = [];
    for (const abs of walk(SRC).filter((f) => /\.(m?[jt]sx?|cjs|css)$/.test(f))) {
      for (const spec of specifiers(readFileSync(abs, "utf8"))) {
        if (isMapDataSpecifier(spec)) offenders.push(`${relative(APP, abs)}: ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("checkManifest on in-memory trees", () => {
  const streets = bytes('{"features":[],"type":"FeatureCollection"}');
  const pbf = new Uint8Array([10, 3, 1, 2, 3]);
  const sName = `streets.${sha8(streets)}.json`;
  const mono = `plex-mono-500.${sha8(pbf)}`;
  const text = `inter-tight-600.${sha8(new Uint8Array([7]))}`;
  const tree = memReader({
    [`map-data/${sName}`]: streets,
    [`map-glyphs/${mono}/0-255.pbf`]: pbf,
    [`map-glyphs/${text}/0-255.pbf`]: new Uint8Array([7]),
  });

  it("accepts the empty manifest and a null landmarks_fixture", () => {
    expect(checkManifest({}, memReader({}))).toEqual([]);
    expect(checkManifest({ landmarks_fixture: null }, memReader({}))).toEqual([]);
  });

  it("accepts sets and glyph stacks whose files exist with matching hashes", () => {
    expect(checkManifest({ streets: sName, glyphs: { mono, text } }, tree)).toEqual([]);
  });

  it("fails a missing file, a hash that differs from the content, and a set name under the wrong key", () => {
    const other = `districts.${sha8(bytes("x"))}.json`;
    expect(checkManifest({ districts: other }, tree)).toEqual([`districts: map-data/${other} does not exist`]);
    const edited = memReader({ [`map-data/${sName}`]: bytes('{"features":[1]}') });
    expect(checkManifest({ streets: sName }, edited)[0]).toMatch(/hashes to [0-9a-f]{8}, not /);
    expect(checkManifest({ avenues: sName }, tree)).toHaveLength(1);
  });

  it("hashes a glyph stack by its 0-255.pbf bytes", () => {
    const wrong = `plex-mono-500.${sha8(bytes("other"))}`;
    const t = memReader({ [`map-glyphs/${wrong}/0-255.pbf`]: pbf, [`map-glyphs/${text}/0-255.pbf`]: new Uint8Array([7]) });
    expect(checkManifest({ glyphs: { mono: wrong, text } }, t)).toEqual([
      `glyphs.mono: map-glyphs/${wrong}/0-255.pbf hashes to ${sha8(pbf)}, not ${sha8(bytes("other"))}`,
    ]);
  });

  it("fails malformed shapes and unknown keys", () => {
    expect(checkManifest([], tree)).toEqual(["manifest is not a JSON object"]);
    expect(checkManifest({ streets: "streets.json" }, tree)).toHaveLength(1);
    expect(checkManifest({ streets: null }, tree)).toHaveLength(1);
    expect(checkManifest({ glyphs: { mono } }, tree)).toEqual(['glyphs.text: undefined is not a <stack>.<sha8> name']);
    expect(checkManifest({ glyphs: { mono, text, extra: mono } }, tree)).toEqual(["glyphs.extra: unknown glyph role"]);
    expect(checkManifest({ tiles: "tiles.0123abcd.json" }, tree)).toEqual(["tiles: unknown manifest key"]);
  });

  it("checks any hashed path under map-data/ and map-glyphs/, and ignores others", () => {
    expect(checkHashedPath(`map-data/${sName}`, streets)).toBeNull();
    expect(checkHashedPath(`map-data/${sName}`, bytes("x"))).toMatch(/hashes to/);
    expect(checkHashedPath(`map-glyphs/${mono}/0-255.pbf`, bytes("x"))).toMatch(/hashes to/);
    expect(checkHashedPath("map-data/README.md", bytes("x"))).toBeNull();
  });
});

describe("the import scan", () => {
  it("finds Map_Data and glyph specifiers in every import form", () => {
    const src = [
      'import a from "../../../public/map-data/streets.0123abcd.json";',
      'export { b } from "@/../public/map-glyphs/plex-mono-500.0123abcd/0-255.pbf";',
      'const c = await import("./districts.89abcdef.json");',
      'require("/map-data/x.json");',
      'new URL("./font.pbf", import.meta.url);',
      '@import url("/map-glyphs/a.css");',
      'import manifest from "./dataManifest.json";',
      'import { x } from "@/lib/map/layers";',
    ].join("\n");
    expect(specifiers(src).filter(isMapDataSpecifier).sort()).toEqual(
      [
        "../../../public/map-data/streets.0123abcd.json",
        "./districts.89abcdef.json",
        "./font.pbf",
        "/map-data/x.json",
        "/map-glyphs/a.css",
        "@/../public/map-glyphs/plex-mono-500.0123abcd/0-255.pbf",
      ].sort(),
    );
  });

  it("does not flag the manifest itself or ordinary modules", () => {
    for (const s of ["./dataManifest.json", "@/lib/map/style", "maplibre-gl", "../../data/coverage.json"]) {
      expect(isMapDataSpecifier(s), s).toBe(false);
    }
  });
});
