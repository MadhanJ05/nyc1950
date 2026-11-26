// Map_Glyphs, label fonts and label characters (nyc-map task 6.4; Req 31.7, 42.3, 42.4; design 5.3, N2).
//
// - Both @fontsource packages are pinned to exact versions in package.json devDependencies, and each installed
//   package's LICENSE names the SIL Open Font License.
// - The How_It_Works_Page names IBM Plex Mono, Inter Tight and the SIL Open Font License.
// - public/map-glyphs/ holds at most four font stacks; each .pbf is at most 120 KB (KB = 1000 B, the Budget_Check unit)
//   uncompressed, decodes as MapLibre's glyphs.proto with its stack name, range 0-255, ascending glyph ids within
//   U+0020-U+00FF and (width + 6) x (height + 6) bitmaps.
// - Every label text of the committed Avenue_Label_Set, Street_Label_Set, Vanished_Street_Set and Landmark_Set (and
//   the Landmark_Fixture) uses only U+0020-U+00FF, as written and in capitals (the label layers draw spaced capitals,
//   so "ÿ" fails: its capital is U+0178), and has a glyph in the stack that draws it.
//
// The sets are read through dataManifest.json. Until the builders of tasks 6.6, 6.8 and group 7 commit them the
// manifest names none, and the committed-set test passes on zero labels and says so; the checks themselves are also
// run on small synthetic sets so they stay meaningful now. No test runs the Glyph_Builder; the field table comes from
// it so the test and the builder read the same label fields.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PbfReader } from "pbf";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HowItWorksView } from "@/components/HowItWorks/HowItWorks";
import manifest from "@/lib/map/dataManifest.json";
import { LABEL_FIELDS, type GlyphRole } from "../../scripts/build-glyphs";

const APP = join(__dirname, "..", "..");
const PUBLIC = join(APP, "public");
const GLYPHS_DIR = join(PUBLIC, "map-glyphs");
const MAP_DATA_DIR = join(PUBLIC, "map-data");

const FONT_PACKAGES = ["@fontsource/ibm-plex-mono", "@fontsource/inter-tight"] as const;
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const OFL = /SIL Open Font License/;
const MAX_STACKS = 4;
const MAX_FILE_BYTES = 120 * 1000;
const BUFFER = 3;
const FIRST = 0x20;
const LAST = 0xff;
const STACK_DIR = /^([a-z0-9-]+)\.([0-9a-f]{8})$/;
/** The sets of Req 42.4, plus the Landmark_Fixture the E2E_Suite draws with the same layer. */
const LABEL_SETS = ["avenues", "streets", "vanished", "landmarks", "landmarks_fixture"] as const;

// ---------- label characters ----------
const u = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

/** The code points of a text, as written and in capitals, outside U+0020-U+00FF, sorted. */
export function outOfRange(text: string): number[] {
  const bad = new Set<number>();
  for (const s of [text, text.toUpperCase()]) {
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      if (cp < FIRST || cp > LAST) bad.add(cp);
    }
  }
  return [...bad].sort((a, b) => a - b);
}

export interface LabelText {
  where: string;
  role: GlyphRole;
  text: string;
}

/** Every label text of the sets a manifest names, from the label fields the Glyph_Builder reads. */
export function labelTexts(m: Record<string, unknown>, readSet: (file: string) => unknown): LabelText[] {
  const out: LabelText[] = [];
  for (const set of LABEL_SETS) {
    const file = m[set];
    if (typeof file !== "string") continue;
    const { role, fields } = LABEL_FIELDS[set];
    const data = readSet(file) as { features?: { properties?: Record<string, unknown> }[] } | null;
    (data?.features ?? []).forEach((f, i) => {
      for (const field of fields) {
        const v = f?.properties?.[field];
        if (typeof v === "string") out.push({ where: `${set} feature ${i} ${field}`, role, text: v });
      }
    });
  }
  return out;
}

/** One line per label text holding a character outside U+0020-U+00FF. */
export const rangeProblems = (labels: LabelText[]): string[] =>
  labels.flatMap((l) => {
    const bad = outOfRange(l.text);
    return bad.length ? [`${l.where}: ${JSON.stringify(l.text)} holds ${bad.map(u).join(", ")}`] : [];
  });

// ---------- glyph PBF ----------
export interface DecodedGlyph {
  id: number;
  bitmap: number;
  width: number;
  height: number;
}
export interface DecodedStack {
  name: string;
  range: string;
  glyphs: DecodedGlyph[];
}

/** Decodes a glyphs.proto file: glyphs { stacks = 1 }, fontstack { name = 1, range = 2, glyph = 3 },
 * glyph { id = 1, bitmap = 2, width = 3, height = 4, left = 5, top = 6, advance = 7 }. */
export function decodeGlyphPbf(bytes: Uint8Array): DecodedStack[] {
  return new PbfReader(bytes).readFields((tag, stacks: DecodedStack[], pbf) => {
    if (tag !== 1) return;
    stacks.push(pbf.readMessage((t, s: DecodedStack, p) => {
      if (t === 1) s.name = p.readString();
      else if (t === 2) s.range = p.readString();
      else if (t === 3) {
        s.glyphs.push(p.readMessage((g, x: DecodedGlyph, q) => {
          if (g === 1) x.id = q.readVarint();
          else if (g === 2) x.bitmap = q.readBytes().length;
          else if (g === 3) x.width = q.readVarint();
          else if (g === 4) x.height = q.readVarint();
          else if (g === 5 || g === 6) q.readSVarint();
          else if (g === 7) q.readVarint();
        }, { id: -1, bitmap: -1, width: -1, height: -1 }));
      }
    }, { name: "", range: "", glyphs: [] }));
  }, [] as DecodedStack[]);
}

/** The problems of one decoded 0-255.pbf of stack `stack`. */
export function pbfProblems(stack: string, decoded: DecodedStack[]): string[] {
  if (decoded.length !== 1) return [`${stack}: ${decoded.length} font stacks in the file, expected 1`];
  const [s] = decoded;
  const problems: string[] = [];
  if (s.name !== stack) problems.push(`${stack}: stack name ${JSON.stringify(s.name)}`);
  if (s.range !== "0-255") problems.push(`${stack}: range ${JSON.stringify(s.range)}`);
  if (s.glyphs.length === 0) problems.push(`${stack}: no glyphs`);
  let prev = FIRST - 1;
  for (const g of s.glyphs) {
    if (g.id <= prev || g.id > LAST) problems.push(`${stack}: glyph id ${g.id} after ${prev}`);
    prev = Math.max(prev, g.id);
    const want = (g.width + 2 * BUFFER) * (g.height + 2 * BUFFER);
    if (g.bitmap !== want) problems.push(`${stack}: glyph ${u(g.id)} bitmap ${g.bitmap} B, expected ${want} B`);
  }
  return problems;
}

/** Glyph-stack directories under public/map-glyphs/: name, stack, and the 0-255.pbf path. */
function committedStacks(): { dir: string; stack: string; pbf: string }[] {
  if (!existsSync(GLYPHS_DIR)) return [];
  return readdirSync(GLYPHS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ dir: e.name, hit: STACK_DIR.exec(e.name) }))
    .filter((e): e is { dir: string; hit: RegExpExecArray } => !!e.hit)
    .map(({ dir, hit }) => ({ dir, stack: hit[1], pbf: join(GLYPHS_DIR, dir, "0-255.pbf") }));
}

const glyphManifest = (manifest as { glyphs?: Partial<Record<GlyphRole, string>> }).glyphs ?? {};

// ---------- tests ----------
describe("label font packages", () => {
  const pkg = JSON.parse(readFileSync(join(APP, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  it.each(FONT_PACKAGES)("%s is an exact-pinned devDependency whose installed version matches", (name) => {
    const version = pkg.devDependencies?.[name];
    expect(version, `${name} in devDependencies`).toMatch(EXACT_VERSION);
    expect(pkg.dependencies?.[name], `${name} must not be a runtime dependency`).toBeUndefined();
    const installed = JSON.parse(readFileSync(join(APP, "node_modules", name, "package.json"), "utf8")).version;
    expect(installed).toBe(version);
  });

  it.each(FONT_PACKAGES)("the LICENSE of %s names the SIL Open Font License", (name) => {
    expect(readFileSync(join(APP, "node_modules", name, "LICENSE"), "utf8")).toMatch(OFL);
  });
});

describe("How_It_Works_Page font credits", () => {
  it("names IBM Plex Mono, Inter Tight and the SIL Open Font License", () => {
    const html = renderToStaticMarkup(createElement(HowItWorksView, { figures: [] }));
    expect(html).toContain("IBM Plex Mono");
    expect(html).toContain("Inter Tight");
    expect(html).toMatch(OFL);
  });
});

describe("committed Map_Glyphs", () => {
  const stacks = committedStacks();

  it("the manifest names the mono and text stacks, each committed", () => {
    expect(Object.keys(glyphManifest).sort()).toEqual(["mono", "text"]);
    for (const dir of Object.values(glyphManifest)) expect(stacks.map((s) => s.dir)).toContain(dir);
  });

  it("holds at most four font stacks", () => {
    expect(new Set(stacks.map((s) => s.stack)).size).toBeLessThanOrEqual(MAX_STACKS);
    expect(Object.keys(glyphManifest).length).toBeLessThanOrEqual(MAX_STACKS);
  });

  it("each 0-255.pbf is at most 120 KB uncompressed and decodes as glyphs.proto", () => {
    expect(stacks.length).toBeGreaterThan(0);
    for (const s of stacks) {
      expect(existsSync(s.pbf), `${s.dir}/0-255.pbf`).toBe(true);
      expect(statSync(s.pbf).size, `${s.dir}/0-255.pbf bytes`).toBeLessThanOrEqual(MAX_FILE_BYTES);
      expect(pbfProblems(s.stack, decodeGlyphPbf(readFileSync(s.pbf)))).toEqual([]);
    }
  });
});

describe("label characters", () => {
  const readCommitted = (file: string) => JSON.parse(readFileSync(join(MAP_DATA_DIR, file), "utf8"));
  const committed = labelTexts(manifest as Record<string, unknown>, readCommitted);
  const named = LABEL_SETS.filter((s) => typeof (manifest as Record<string, unknown>)[s] === "string");

  it(`every committed label text uses only U+0020-U+00FF (sets named now: ${named.join(", ") || "none, so 0 labels"})`, () => {
    // Until tasks 6.6, 6.8 and group 7 commit the sets, dataManifest.json names none of them and there is nothing to
    // check; the synthetic tests below cover the same functions.
    expect(rangeProblems(committed)).toEqual([]);
  });

  it("every committed label character, as written and in capitals, has a glyph in the stack that draws it", () => {
    const ids: Partial<Record<GlyphRole, Set<number>>> = {};
    for (const [role, dir] of Object.entries(glyphManifest) as [GlyphRole, string][]) {
      const s = decodeGlyphPbf(readFileSync(join(GLYPHS_DIR, dir, "0-255.pbf")));
      ids[role] = new Set(s.flatMap((x) => x.glyphs.map((g) => g.id)));
    }
    const missing = committed.flatMap((l) =>
      [...new Set([...l.text, ...l.text.toUpperCase()])]
        .map((ch) => ch.codePointAt(0)!)
        .filter((cp) => !ids[l.role]?.has(cp))
        .map((cp) => `${l.where}: ${u(cp)} has no ${l.role} glyph`));
    expect(missing).toEqual([]);
  });

  describe("on synthetic sets", () => {
    const sets: Record<string, unknown> = {
      "avenues.00000000.json": { type: "FeatureCollection", features: [
        { properties: { n: "Lenox Ave", t: "Malcolm X Blvd", c: "avenue" } },
        { properties: { n: "Avenue of the Americas", c: "avenue" } },
      ] },
      "streets.00000000.json": { type: "FeatureCollection", features: [{ properties: { n: "W 61st St", c: "street" } }] },
      "vanished.00000000.json": { type: "FeatureCollection", features: [{ properties: { n: "W 62nd St", e: ["31-330"] } }] },
      "landmarks.00000000.json": { type: "FeatureCollection", features: [
        { properties: { title: "Café Ñandú", name_today: "Façade Hall" } },
        { properties: { name_1950: "San Juan Hill", name_today: "Lincoln Square" } },
      ] },
    };
    const m = {
      avenues: "avenues.00000000.json",
      streets: "streets.00000000.json",
      vanished: "vanished.00000000.json",
      landmarks: "landmarks.00000000.json",
      landmarks_fixture: null,
    };
    const read = (sets_: Record<string, unknown>) => (file: string) => sets_[file];

    it("reads every label field of every named set with the role that draws it", () => {
      const got = labelTexts(m, read(sets)).map((l) => `${l.role} ${l.where} ${l.text}`);
      expect(got).toEqual([
        "mono avenues feature 0 n Lenox Ave",
        "mono avenues feature 0 t Malcolm X Blvd",
        "mono avenues feature 1 n Avenue of the Americas",
        "mono streets feature 0 n W 61st St",
        "mono vanished feature 0 n W 62nd St",
        "text landmarks feature 0 title Café Ñandú",
        "text landmarks feature 0 name_today Façade Hall",
        "text landmarks feature 1 name_1950 San Juan Hill",
        "text landmarks feature 1 name_today Lincoln Square",
      ]);
      expect(rangeProblems(labelTexts(m, read(sets)))).toEqual([]);
    });

    it("names each label with a character outside the range, as written or in capitals", () => {
      const bad = structuredClone(sets) as Record<string, { features: { properties: Record<string, unknown> }[] }>;
      bad["streets.00000000.json"].features[0].properties.n = "W 61st St\u2019s"; // right single quote U+2019
      bad["vanished.00000000.json"].features[0].properties.n = "Rue Ÿ"; // U+0178
      bad["landmarks.00000000.json"].features[0].properties.title = "Le Café ÿ"; // ÿ is U+00FF, its capital U+0178
      bad["avenues.00000000.json"].features[1].properties.n = "Tab\there"; // U+0009, below the range
      expect(rangeProblems(labelTexts(m, read(bad)))).toEqual([
        'avenues feature 1 n: "Tab\\there" holds U+0009',
        `streets feature 0 n: "W 61st St\u2019s" holds U+2019`,
        'vanished feature 0 n: "Rue Ÿ" holds U+0178',
        'landmarks feature 0 title: "Le Café ÿ" holds U+0178',
      ]);
    });

    it("finds nothing when the manifest names no label set", () => {
      expect(labelTexts({ glyphs: glyphManifest }, () => { throw new Error("no set should be read"); })).toEqual([]);
    });
  });

  it("outOfRange accepts all of U+0020-U+00FF whose capital stays in range, and rejects the rest", () => {
    for (let cp = 0; cp <= 0x2ff; cp++) {
      const ch = String.fromCodePoint(cp);
      const upperOk = [...ch.toUpperCase()].every((c) => c.codePointAt(0)! >= FIRST && c.codePointAt(0)! <= LAST);
      expect(outOfRange(ch).length === 0, u(cp)).toBe(cp >= FIRST && cp <= LAST && upperOk);
    }
    expect(outOfRange("ß")).toEqual([]); // capital "SS"
    expect(outOfRange("µ")).toEqual([0x39c]); // capital Greek Mu
  });
});

describe("glyph PBF checks on a bad file", () => {
  it("names a wrong name, range, order and bitmap size", () => {
    const decoded: DecodedStack[] = [{ name: "x", range: "256-511", glyphs: [
      { id: 0x41, bitmap: 36, width: 0, height: 0 },
      { id: 0x41, bitmap: 99, width: 2, height: 3 },
    ] }];
    expect(pbfProblems("plex-mono-500", decoded)).toEqual([
      'plex-mono-500: stack name "x"',
      'plex-mono-500: range "256-511"',
      "plex-mono-500: glyph id 65 after 65",
      "plex-mono-500: glyph U+0041 bitmap 99 B, expected 72 B",
    ]);
    expect(pbfProblems("a", [])).toEqual(["a: 0 font stacks in the file, expected 1"]);
  });
});
