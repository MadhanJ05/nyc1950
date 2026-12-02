// Glyph_Builder (nyc-map Req 7.3, 42.1, 42.2, 42.3, 42.6; design section 5.3, N2, N3).
//
//   npm --prefix app run glyphs:build
//
// Offline and deterministic: reads only two WOFF files from node_modules and the committed Map_Data, and makes no
// network request. For each font stack it:
// 1. parses the latin-subset WOFF of the pinned, OFL-licensed `@fontsource` dev dependency with opentype.js;
// 2. for every code point from U+0020 to U+00FF that the font maps, scales the outline to a 24 px em in fixed point
//    (1/256 px), flattens its curves with integer Bernstein sums, and fills an 8-bit coverage raster by scanline
//    with 4 x 4 supersampling under the nonzero rule, all in integer arithmetic;
// 3. turns the coverage into a signed distance field (buffer 3, radius 8, cutoff 0.25, MapLibre's glyph format)
//    with the Felzenszwalb-Huttenlocher distance transform ported from @mapbox/tiny-sdf (notice below);
// 4. encodes the glyphs with `pbf` in MapLibre's glyphs.proto layout, in code-point order with no timestamp.
// The stack directory is `<stack>.<sha8>` (sha8 = first 8 hex digits of the SHA-256 of the .pbf bytes), the only
// range is `0-255.pbf`, and the names go into src/lib/map/dataManifest.json under `glyphs: { mono, text }`.
//
// Before writing anything it checks: each file at most 120 KB (KB = 1000 B, the Budget_Check unit) uncompressed; at
// most four stacks under public/map-glyphs/; and every label text of the committed Map_Data (as written and as
// MapLibre draws it in capitals) holds only characters its font maps. On a failed check it exits 1 and writes
// nothing; a missing font or Map_Data file exits 2 (the exit codes of pipeline/map_data.py). No test runs it; its
// output is committed.
//
// Metrics follow the glyph PBFs MapLibre is built for (node-fontnik): `left` = floor of the ink's left edge, `top` =
// ceil of the ink's top above the baseline minus the font's ascender at 24 px, `width` and `height` = the ink box in
// whole pixels, `advance` = the rounded advance width; the bitmap is (width + 6) x (height + 6) bytes, including for
// glyphs without ink (space), whose bitmap is 6 x 6 zeros.
//
// The SDF step (`edt`, `edt1d` and the seeding and encoding in `sdfGlyph`) is ported from @mapbox/tiny-sdf 2.3.0:
//   Copyright (c) 2016-2024 Mapbox, Inc. BSD-2-Clause licence: redistribution and use in source and binary forms,
//   with or without modification, are permitted provided that the above copyright notice, this list of conditions
//   and the following disclaimer are retained. THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
//   "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
//   MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. (Full text:
//   node_modules/@mapbox/tiny-sdf/LICENSE.txt.)
// One change: tiny-sdf seeds the transform from canvas alpha through a gamma table; this raster's coverage is the
// exact sampled area, so the seed uses the linear form `d = 0.5 - a` of tiny-sdf 2.0.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import opentype, { type Font, type PathCommand } from "opentype.js";
import { PbfWriter } from "pbf";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = path.join(APP_DIR, "public", "map-glyphs");
export const MAP_DATA_DIR = path.join(APP_DIR, "public", "map-data");
export const MANIFEST = path.join(APP_DIR, "src", "lib", "map", "dataManifest.json");
const FONTSOURCE = path.join(APP_DIR, "node_modules", "@fontsource");

export type GlyphRole = "mono" | "text";
export interface StackSpec {
  role: GlyphRole;
  /** The directory name before `.<sha8>`. */
  stack: string;
  /** The WOFF file, relative to node_modules/@fontsource. */
  woff: string;
}

/** The two stacks of design section 5.3: IBM Plex Mono Medium and Inter Tight SemiBold. */
export const STACKS: readonly StackSpec[] = [
  { role: "mono", stack: "plex-mono-500", woff: "ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff" },
  { role: "text", stack: "inter-tight-600", woff: "inter-tight/files/inter-tight-latin-600-normal.woff" },
];

export const RANGE = "0-255";
export const FIRST_CODE_POINT = 0x20;
export const LAST_CODE_POINT = 0xff;
export const EM_PX = 24;
export const SUPERSAMPLE = 4;
export const BUFFER = 3;
export const RADIUS = 8;
export const CUTOFF = 0.25;
/** 120 KB uncompressed per file (Req 42.3), KB = 1000 B as in scripts/budget-check.mjs. */
export const MAX_FILE_BYTES = 120 * 1000;
export const MAX_STACKS = 4;

/** Fixed-point units per pixel; one sample step is FIX / SUPERSAMPLE. */
const FIX = 256;
const STEP = FIX / SUPERSAMPLE;
/** Flattening tolerance: a chord strays at most about 1/32 px from its curve. */
const FLAT_TOL = FIX / 32;
const MAX_SEGMENTS = 64;

/** The label fields of each Map_Data set and the stack that draws them (design 5.1 and 5.3, Data Models). */
export const LABEL_FIELDS: Record<string, { role: GlyphRole; fields: string[] }> = {
  avenues: { role: "mono", fields: ["n", "t"] },
  streets: { role: "mono", fields: ["n", "t"] },
  vanished: { role: "mono", fields: ["n"] },
  districts: { role: "mono", fields: ["ed"] },
  landmarks: { role: "text", fields: ["title", "name_1950", "name_today"] },
  landmarks_fixture: { role: "text", fields: ["title", "name_1950", "name_today"] },
  // The Label_Hierarchy (Req 64): water names are set in the mono stack, every other name in the text stack; both
  // stacks hold all of U+0020-U+00FF, so one role per set is enough for the character check.
  names: { role: "text", fields: ["n", "s"] },
  places: { role: "text", fields: ["n"] },
  numbers: { role: "mono", fields: ["n"] },
};
/** The fixed text the label layers add around the data (design 5.1): "  · today …", "DISTRICT … · 1950", "today: …". */
export const STYLE_TEXT: Record<GlyphRole, string[]> = {
  mono: ["  · today ", "DISTRICT ", " · 1950"],
  text: ["today: "],
};

export class GlyphBuildError extends Error {
  constructor(message: string, readonly exitCode: 1 | 2) {
    super(message);
  }
}

export interface Glyph {
  id: number;
  width: number;
  height: number;
  left: number;
  top: number;
  advance: number;
  /** (width + 2 * BUFFER) * (height + 2 * BUFFER) SDF bytes. */
  bitmap: Uint8Array;
}

// ---------- integer helpers ----------
/** Round-half-up of n / d for integers, d > 0. */
const divRound = (n: number, d: number): number => Math.floor((2 * n + d) / (2 * d));
const divFloor = (n: number, d: number): number => Math.floor(n / d);
const divCeil = (n: number, d: number): number => -Math.floor(-n / d);

// ---------- outline to edges ----------
type Edge = { ax: number; ay: number; bx: number; by: number };

/**
 * The outline of a glyph as closed polygons in fixed point (1/256 px, y down, baseline at 0), from opentype.js path
 * commands in font units (y up). Curves are flattened with integer Bernstein sums of their rounded control points.
 */
export function outlineEdges(commands: PathCommand[], unitsPerEm: number): Edge[] {
  const k = EM_PX * FIX;
  const fx = (x: number) => Math.round((x * k) / unitsPerEm);
  const fy = (y: number) => -Math.round((y * k) / unitsPerEm);
  const edges: Edge[] = [];
  let sx = 0, sy = 0, cx = 0, cy = 0, open = false;
  const lineTo = (x: number, y: number) => {
    if (x !== cx || y !== cy) edges.push({ ax: cx, ay: cy, bx: x, by: y });
    cx = x;
    cy = y;
  };
  const close = () => {
    if (open) lineTo(sx, sy);
    open = false;
  };
  const segments = (dev: number, factor: number) => {
    let n = 1;
    while (n < MAX_SEGMENTS && FLAT_TOL * 4 * n * n < factor * dev) n++;
    return n;
  };
  for (const c of commands) {
    if (c.type === "M") {
      close();
      cx = sx = fx(c.x!);
      cy = sy = fy(c.y!);
      open = true;
    } else if (c.type === "L") {
      lineTo(fx(c.x!), fy(c.y!));
    } else if (c.type === "Q") {
      const x0 = cx, y0 = cy, x1 = fx(c.x1!), y1 = fy(c.y1!), x2 = fx(c.x!), y2 = fy(c.y!);
      const n = segments(Math.max(Math.abs(x0 - 2 * x1 + x2), Math.abs(y0 - 2 * y1 + y2)), 1);
      const nn = n * n;
      for (let i = 1; i <= n; i++) {
        const a = (n - i) * (n - i), b = 2 * i * (n - i), d = i * i;
        lineTo(divRound(a * x0 + b * x1 + d * x2, nn), divRound(a * y0 + b * y1 + d * y2, nn));
      }
    } else if (c.type === "C") {
      const x0 = cx, y0 = cy, x1 = fx(c.x1!), y1 = fy(c.y1!), x2 = fx(c.x2!), y2 = fy(c.y2!), x3 = fx(c.x!), y3 = fy(c.y!);
      const dev = Math.max(
        Math.abs(x0 - 2 * x1 + x2), Math.abs(y0 - 2 * y1 + y2), Math.abs(x1 - 2 * x2 + x3), Math.abs(y1 - 2 * y2 + y3),
      );
      const n = segments(dev, 3);
      const n3 = n * n * n;
      for (let i = 1; i <= n; i++) {
        const j = n - i;
        const a = j * j * j, b = 3 * i * j * j, d = 3 * i * i * j, e = i * i * i;
        lineTo(divRound(a * x0 + b * x1 + d * x2 + e * x3, n3), divRound(a * y0 + b * y1 + d * y2 + e * y3, n3));
      }
    } else if (c.type === "Z") {
      close();
    }
  }
  close();
  return edges;
}

// ---------- coverage raster ----------
export interface Coverage {
  /** Ink box in whole pixels: left x, top y (y down), width, height. */
  x0: number;
  y0: number;
  width: number;
  height: number;
  /** width * height bytes, 0 to 255: the share of the 16 samples inside the outline. */
  alpha: Uint8Array;
}

/** The 4 x 4 supersampled nonzero-rule coverage of the edges over their whole-pixel box. Integer arithmetic. */
export function coverage(edges: Edge[]): Coverage {
  if (edges.length === 0) return { x0: 0, y0: 0, width: 0, height: 0, alpha: new Uint8Array(0) };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of edges) {
    minX = Math.min(minX, e.ax, e.bx);
    maxX = Math.max(maxX, e.ax, e.bx);
    minY = Math.min(minY, e.ay, e.by);
    maxY = Math.max(maxY, e.ay, e.by);
  }
  const x0 = divFloor(minX, FIX), y0 = divFloor(minY, FIX);
  const width = divCeil(maxX, FIX) - x0, height = divCeil(maxY, FIX) - y0;
  if (width <= 0 || height <= 0) return { x0: 0, y0: 0, width: 0, height: 0, alpha: new Uint8Array(0) };

  const counts = new Uint8Array(width * height);
  const cols = width * SUPERSAMPLE;
  const crossings: { x: number; dir: number }[] = [];
  for (let r = 0; r < height * SUPERSAMPLE; r++) {
    const sy = y0 * FIX + r * STEP + STEP / 2;
    crossings.length = 0;
    for (const e of edges) {
      if (e.ay === e.by) continue;
      const down = e.by > e.ay;
      if (down ? e.ay <= sy && sy < e.by : e.by <= sy && sy < e.ay) {
        crossings.push({ x: e.ax + divFloor((sy - e.ay) * (e.bx - e.ax), e.by - e.ay), dir: down ? 1 : -1 });
      }
    }
    if (crossings.length === 0) continue;
    crossings.sort((a, b) => a.x - b.x || a.dir - b.dir);
    const row = divFloor(r, SUPERSAMPLE) * width;
    let winding = 0, k = 0;
    for (let c = 0; c < cols; c++) {
      const sx = x0 * FIX + c * STEP + STEP / 2;
      while (k < crossings.length && crossings[k].x <= sx) winding += crossings[k++].dir;
      if (winding !== 0) counts[row + divFloor(c, SUPERSAMPLE)]++;
    }
  }
  const n = SUPERSAMPLE * SUPERSAMPLE;
  const alpha = new Uint8Array(counts.length);
  for (let i = 0; i < counts.length; i++) alpha[i] = divRound(counts[i] * 255, n);
  return { x0, y0, width, height, alpha };
}

// ---------- signed distance field (ported from @mapbox/tiny-sdf 2.3.0, BSD-2-Clause; see the notice above) ----------
const INF = 1e20;
/** Signed squared distance seed per coverage byte: d * |d| with d = 0.5 - a (linear coverage). */
const SEED = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const d = 0.5 - i / 255;
  SEED[i] = d * Math.abs(d);
}
SEED[255] = -INF;

/** The SDF bytes of a coverage raster, (width + 2 * BUFFER) x (height + 2 * BUFFER), as tiny-sdf's `draw`. */
export function sdfGlyph(cov: Coverage): Uint8Array {
  const { width: gw, height: gh, alpha } = cov;
  const w = gw + 2 * BUFFER, h = gh + 2 * BUFFER;
  const len = w * h;
  const data = new Uint8ClampedArray(len);
  if (gw === 0 || gh === 0) return new Uint8Array(data.buffer);
  const outer = new Float64Array(len).fill(INF);
  const inner = new Float64Array(len);
  const dim = Math.max(w, h);
  const f = new Float64Array(dim), z = new Float64Array(dim + 1), v = new Uint16Array(dim);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const a = alpha[y * gw + x];
      if (a === 0) continue;
      const j = (y + BUFFER) * w + x + BUFFER;
      const t = SEED[a];
      outer[j] = Math.max(0, t);
      inner[j] = Math.max(0, -t);
    }
  }
  edt(outer, 0, 0, w, h, w, f, v, z, BUFFER);
  const pad = Math.min(BUFFER, 1);
  edt(inner, BUFFER - pad, BUFFER - pad, gw + 2 * pad, gh + 2 * pad, w, f, v, z);
  const scale = 255 / RADIUS;
  const base = 255 * (1 - CUTOFF);
  for (let i = 0; i < len; i++) data[i] = base - scale * (Math.sqrt(outer[i]) - Math.sqrt(inner[i]));
  return new Uint8Array(data.buffer);
}

// 2D Euclidean squared distance transform by Felzenszwalb & Huttenlocher https://cs.brown.edu/~pff/papers/dt-final.pdf
function edt(data: Float64Array, x0: number, y0: number, width: number, height: number, gridSize: number,
  f: Float64Array, v: Uint16Array, z: Float64Array, skipCols = 0) {
  for (let x = x0 + skipCols; x < x0 + width - skipCols; x++) edt1d(data, y0 * gridSize + x, gridSize, height, f, v, z);
  for (let y = y0; y < y0 + height; y++) edt1d(data, y * gridSize + x0, 1, width, f, v, z);
}

// 1D squared distance transform
function edt1d(grid: Float64Array, offset: number, stride: number, length: number, f: Float64Array, v: Uint16Array,
  z: Float64Array) {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  f[0] = grid[offset];
  for (let q = 1, k = 0; q < length; q++) {
    const fq = (f[q] = grid[offset + q * stride]);
    const q2 = q * q;
    let s: number;
    do {
      const r = v[k];
      s = (fq - f[r] + q2 - r * r) / (q - r) / 2;
    } while (s <= z[k] && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    const qr = q - r;
    grid[offset + q * stride] = f[r] + qr * qr;
  }
}

// ---------- font to glyphs ----------
export function loadFont(file: string): Font {
  if (!existsSync(file)) throw new GlyphBuildError(`glyphs: missing font file ${path.relative(APP_DIR, file)}`, 2);
  const buf = readFileSync(file);
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
}

/** Whether the font maps a code point to a glyph other than .notdef. */
export const maps = (font: Font, cp: number): boolean => font.charToGlyphIndex(String.fromCodePoint(cp)) > 0;

/** Every mapped code point from U+0020 to U+00FF, in code-point order, as MapLibre glyphs. */
export function fontGlyphs(font: Font): Glyph[] {
  const upm = font.unitsPerEm;
  const ascender = divCeil(Math.round(font.ascender * EM_PX), upm);
  const out: Glyph[] = [];
  for (let cp = FIRST_CODE_POINT; cp <= LAST_CODE_POINT; cp++) {
    if (!maps(font, cp)) continue;
    const g = font.charToGlyph(String.fromCodePoint(cp));
    const cov = coverage(outlineEdges(g.path.commands, upm));
    out.push({
      id: cp,
      width: cov.width,
      height: cov.height,
      left: cov.width === 0 ? 0 : cov.x0,
      top: (cov.height === 0 ? 0 : -cov.y0) - ascender,
      advance: Math.max(0, Math.round(((g.advanceWidth ?? 0) * EM_PX) / upm)),
      bitmap: sdfGlyph(cov),
    });
  }
  return out;
}

/** glyphs.proto: glyphs { repeated fontstack stacks = 1 }, fontstack { name = 1; range = 2; repeated glyph = 3 },
 * glyph { id = 1; bitmap = 2; width = 3; height = 4; sint32 left = 5; sint32 top = 6; advance = 7 }. */
export function encodePbf(name: string, glyphs: Glyph[]): Uint8Array {
  const pbf = new PbfWriter();
  pbf.writeMessage(1, (gs: Glyph[], w) => {
    w.writeStringField(1, name);
    w.writeStringField(2, RANGE);
    for (const g of gs) {
      w.writeMessage(3, (x: Glyph, wg) => {
        wg.writeVarintField(1, x.id);
        wg.writeBytesField(2, x.bitmap);
        wg.writeVarintField(3, x.width);
        wg.writeVarintField(4, x.height);
        wg.writeSVarintField(5, x.left);
        wg.writeSVarintField(6, x.top);
        wg.writeVarintField(7, x.advance);
      }, g);
    }
  }, glyphs);
  return Uint8Array.from(pbf.finish());
}

export const sha8 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 8);

// ---------- checks ----------
const u = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

/** The characters of a label text (as written and in capitals, as `text-transform: uppercase` draws it) that the
 * font does not map; spaces need no glyph ink but must still be mapped. */
export function unmappedChars(text: string, mapsCp: (cp: number) => boolean): number[] {
  const bad = new Set<number>();
  for (const s of [text, text.toUpperCase()]) for (const ch of s) if (!mapsCp(ch.codePointAt(0)!)) bad.add(ch.codePointAt(0)!);
  return [...bad].sort((a, b) => a - b);
}

type ReadJson = (file: string) => unknown;

/** Every label text of the Map_Data sets the manifest names whose characters its font does not map. */
export function labelProblems(manifest: Record<string, unknown>, readSet: ReadJson,
  mapsBy: Record<GlyphRole, (cp: number) => boolean>): string[] {
  const problems: string[] = [];
  const report = (where: string, text: string, role: GlyphRole) => {
    const bad = unmappedChars(text, mapsBy[role]);
    if (bad.length) problems.push(`${where}: ${JSON.stringify(text)} holds ${bad.map(u).join(", ")}, not in the ${role} font`);
  };
  for (const role of ["mono", "text"] as const) for (const t of STYLE_TEXT[role]) report(`style text`, t, role);
  for (const set of Object.keys(LABEL_FIELDS).sort()) {
    const file = manifest[set];
    if (typeof file !== "string") continue;
    const { role, fields } = LABEL_FIELDS[set];
    const data = readSet(file) as { features?: { properties?: Record<string, unknown> }[] };
    (data?.features ?? []).forEach((feat, i) => {
      for (const field of fields) {
        const v = feat?.properties?.[field];
        if (typeof v === "string") report(`${set} feature ${i} ${field}`, v, role);
      }
    });
  }
  return problems;
}

const STACK_DIR = /^([a-z0-9-]+)\.([0-9a-f]{8})$/;

/** The distinct stack names (before `.<sha8>`) of the directories under public/map-glyphs/. */
export function existingStacks(dir = OUT_DIR): string[] {
  if (!existsSync(dir)) return [];
  return [...new Set(readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => STACK_DIR.exec(e.name)?.[1])
    .filter((s): s is string => !!s))].sort();
}

// ---------- manifest ----------
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  }
  return v;
}
/** The bytes pipeline/map_data.py `manifest_bytes` writes: sorted keys, two-space indent, trailing newline. */
export const manifestText = (m: Record<string, unknown>): string => `${JSON.stringify(sortKeys(m), null, 2)}\n`;

function readManifest(): Record<string, unknown> {
  if (!existsSync(MANIFEST)) return {};
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  if (!m || typeof m !== "object" || Array.isArray(m)) throw new GlyphBuildError(`glyphs: ${MANIFEST} is not a JSON object`, 1);
  return m;
}

// ---------- build ----------
export interface BuiltStack extends StackSpec {
  dir: string;
  bytes: Uint8Array;
  glyphs: Glyph[];
}

/** Builds every stack in memory and runs every check; throws GlyphBuildError (nothing written) on a failure. */
export function buildGlyphs(): { stacks: BuiltStack[]; manifest: Record<string, unknown> } {
  const manifest = readManifest();
  const fonts = Object.fromEntries(STACKS.map((s) => [s.role, loadFont(path.join(FONTSOURCE, s.woff))])) as Record<GlyphRole, Font>;
  const problems: string[] = [];

  const ours = new Set(STACKS.map((s) => s.stack));
  const total = new Set([...ours, ...existingStacks()]);
  if (total.size > MAX_STACKS) problems.push(`${total.size} font stacks (${[...total].sort().join(", ")}), limit ${MAX_STACKS}`);

  const readSet: ReadJson = (file) => {
    const p = path.join(MAP_DATA_DIR, file);
    if (!existsSync(p)) throw new GlyphBuildError(`glyphs: dataManifest.json names ${file}, which is missing`, 2);
    return JSON.parse(readFileSync(p, "utf8"));
  };
  problems.push(...labelProblems(manifest, readSet, {
    mono: (cp) => maps(fonts.mono, cp),
    text: (cp) => maps(fonts.text, cp),
  }));

  const stacks = STACKS.map((s): BuiltStack => {
    const glyphs = fontGlyphs(fonts[s.role]);
    const bytes = encodePbf(s.stack, glyphs);
    if (bytes.length > MAX_FILE_BYTES) problems.push(`${s.stack}/${RANGE}.pbf ${bytes.length} B, limit ${MAX_FILE_BYTES} B`);
    return { ...s, glyphs, bytes, dir: `${s.stack}.${sha8(bytes)}` };
  });
  if (problems.length) throw new GlyphBuildError(`glyphs: check failed, nothing written:\n  ${problems.join("\n  ")}`, 1);

  const glyphsEntry = Object.fromEntries(stacks.map((s) => [s.role, s.dir]));
  return { stacks, manifest: { ...manifest, glyphs: glyphsEntry } };
}

const writeAtomic = (file: string, data: Uint8Array | string) => {
  writeFileSync(`${file}.part`, data);
  renameSync(`${file}.part`, file);
};

/** Writes each stack's 0-255.pbf, removes that stack's previous hashed directories, and merges the manifest. */
export function writeGlyphs(built: ReturnType<typeof buildGlyphs>): void {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const s of built.stacks) {
    const dir = path.join(OUT_DIR, s.dir);
    mkdirSync(dir, { recursive: true });
    writeAtomic(path.join(dir, `${RANGE}.pbf`), s.bytes);
    for (const e of readdirSync(OUT_DIR, { withFileTypes: true })) {
      const hit = STACK_DIR.exec(e.name);
      if (e.isDirectory() && hit && hit[1] === s.stack && e.name !== s.dir) rmSync(path.join(OUT_DIR, e.name), { recursive: true });
    }
  }
  writeAtomic(MANIFEST, manifestText(built.manifest));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const built = buildGlyphs();
    writeGlyphs(built);
    for (const s of built.stacks) {
      console.log(`glyphs: ${s.dir}/${RANGE}.pbf ${s.bytes.length} B of ${MAX_FILE_BYTES} B, ${s.glyphs.length} glyphs (${s.role})`);
    }
    console.log(`glyphs: ${built.stacks.length} stacks of at most ${MAX_STACKS}; dataManifest.json glyphs = ${JSON.stringify(built.manifest.glyphs)}`);
  } catch (e) {
    console.error(e instanceof GlyphBuildError ? e.message : `glyphs: ${(e as Error).stack ?? e}`);
    process.exit(e instanceof GlyphBuildError ? e.exitCode : 1);
  }
}
