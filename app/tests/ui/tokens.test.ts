// Guards for the visual system: no colour literal outside tokens.css, tokens.css equals the steering table,
// --lamp and --oxblood only where Req 1.5 / 1.6 allow them, and no stock, decorative or Halloween imagery (Req 1.8).
// The scanners take a root directory so the self-tests can aim them at a scratch tree with planted violations.
// Validates: Requirements 1.1, 1.5, 1.6, 1.8.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..");
const SRC = join(APP, "src");
const PUBLIC = join(APP, "public");
const TOKENS = join(SRC, "app", "styles", "tokens.css");
const SCRATCH = join(REPO, "tests", "results", "tmp");

// ---------- file walking and CSS helpers ----------

function walk(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) =>
    e.name === "node_modules" || e.name === ".next"
      ? []
      : e.isDirectory()
        ? walk(join(dir, e.name))
        : [join(dir, e.name)],
  );
}

const isCss = (f: string) => f.endsWith(".css");
const isTsx = (f: string) => f.endsWith(".tsx");
const isSvg = (f: string) => f.endsWith(".svg");

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

interface Rule {
  selector: string;
  /** The selector plus the selectors of any nested rules. */
  context: string;
  body: string;
}

/** Flat list of style rules; @media/@supports/@layer/@container are entered, other at-rules (@keyframes) are kept as rules. */
function cssRules(css: string): Rule[] {
  const out: Rule[] = [];
  const visit = (text: string): void => {
    let start = 0;
    let i = 0;
    while (i < text.length) {
      if (text[i] === ";") {
        start = i + 1;
      } else if (text[i] === "{") {
        let depth = 1;
        let j = i + 1;
        while (j < text.length && depth > 0) {
          if (text[j] === "{") depth++;
          else if (text[j] === "}") depth--;
          j++;
        }
        const prelude = text.slice(start, i).trim();
        const inner = text.slice(i + 1, j - 1);
        if (/^@(media|supports|layer|container)\b/i.test(prelude)) {
          visit(inner);
        } else {
          const nested = [...inner.matchAll(/([^{};]*)\{/g)].map((m) => m[1]).join(" ");
          out.push({ selector: prelude, context: `${prelude} ${nested}`, body: inner });
        }
        start = j;
        i = j;
        continue;
      }
      i++;
    }
  };
  visit(stripCssComments(css));
  return out;
}

// ---------- the design-system source of truth ----------

const TOKEN_NAMES = ["ink", "paper", "paper-2", "sepia", "smoke", "lamp", "lamp-soft", "oxblood", "rule", "ease"];
const norm = (v: string) => v.replace(/\s+/g, "").toLowerCase();

/** The nine colours from the table in .kiro/steering/design-system.md plus `--ease` from its Motion line. */
function steeringTokens(): Record<string, string> {
  const md = readFileSync(join(REPO, ".kiro", "steering", "design-system.md"), "utf8");
  const out: Record<string, string> = {};
  for (const m of md.matchAll(/^\s*\|\s*`(--[\w-]+)`\s*\|\s*(.+?)\s*\|\s*$/gm)) {
    const value = /^(?:rgba?\([^)]*\)|#[0-9a-f]{3,8})/i.exec(m[2])?.[0];
    if (value) out[m[1]] = norm(value);
  }
  const ease = /cubic-bezier\([^)]*\)/i.exec(md)?.[0];
  if (ease) out["--ease"] = norm(ease);
  return out;
}

// ---------- scanners ----------

const NAMED_COLOURS = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood " +
    "cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray " +
    "darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue " +
    "firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew " +
    "hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
    "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue " +
    "mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred " +
    "midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
    "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue " +
    "slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white " +
    "whitesmoke yellow yellowgreen"
  ).split(" "),
);

const COLOUR_PROP = /^(?:.*color|background|border(?:-[a-z]+)*|outline|fill|stroke|box-shadow|text-shadow|filter|text-decoration|column-rule)$/;
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-z_-])/gi;
const COLOUR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/gi;
const ATTR_COLOUR = /\b(fill|stroke|stop-color|flood-color|stopColor|floodColor|color|backgroundColor|borderColor)\s*[=:]\s*\{?\s*["']([a-z]+)["']/gi;

/** Every colour literal in one file: hex, rgb/hsl/hwb/lab/lch functions and named colours in colour properties. */
function colourLiterals(text: string, css: boolean): string[] {
  const body = css ? stripCssComments(text) : text;
  const hits = [...body.matchAll(HEX)].map((m) => m[0]);
  hits.push(...[...body.matchAll(COLOUR_FN)].map((m) => m[0]));
  if (css) {
    for (const m of body.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/gi)) {
      const prop = m[1].toLowerCase();
      if (prop.startsWith("--") || !COLOUR_PROP.test(prop)) continue;
      const value = m[2].replace(/var\(\s*--[\w-]+/g, "var(").toLowerCase();
      for (const w of value.split(/[^a-z]+/)) if (NAMED_COLOURS.has(w)) hits.push(`${prop}: ${w}`);
    }
  } else {
    for (const m of body.matchAll(ATTR_COLOUR)) if (NAMED_COLOURS.has(m[2].toLowerCase())) hits.push(`${m[1]}: ${m[2]}`);
  }
  return hits;
}

// `--lamp` is for focus, the current Reel item, Line_Outline, the district outline and the primary submit (Req 1.6).
const LAMP_OK = /focus|current|reel|line-?outline|district-?outline|submit|primary/i;
// `--oxblood` is for the Vanished_Label, Vanished_Segment, Vanished_Address_Label and the Exhibition_Page doors and headings (Req 1.5).
const OXBLOOD_OK = /vanished|erased|exhibition|west-?end|san-?juan|door/i;
const USE_LAMP = /var\(\s*--lamp\s*[,)]/;
const USE_OXBLOOD = /var\(\s*--oxblood\s*[,)]/;

const HALLOWEEN =
  /\b(ghost|ghosts|ghostly|skull|skulls|cobweb|cobwebs|spider-?web|pumpkin|jack-o|haunt|haunted|haunting|spooky|witch|zombie|tombstone|coffin|cauldron|grim-?reaper)\b|[\u{1F47B}\u{1F480}\u2620\u{1F383}\u{1F577}\u{1F578}\u{1F987}\u{1F9DB}\u{1F9DF}\u{1FAA6}\u26B0]/iu;
const STOCK_HOSTS = /unsplash|pexels|pixabay|shutterstock|gettyimages|istockphoto|adobestock|depositphotos|stock\.adobe/i;
const EXTERNAL_SRC = /\b(?:src|srcSet|poster)\s*=\s*\{?\s*["'`]\s*(?:https?:)?\/\//gi;
const CSS_URL = /url\(\s*(?!["']?#)[^)\s]/gi;
const RASTER = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|ico)$/i;
const ALLOWED_ICONS = /^(?:favicon|icon|apple-icon)\./i;
// The images the product ships in public/: the Home_Print (Req 32) and the Hero_Image (nyc-map Req 29.1), exactly
// these files and nothing else.
const ALLOWED_PRINT = /^(?:home\/print|map-hero\/hero-(?:desktop|mobile))\.(?:avif|webp)$/;
const FONT_VAR = /^var\(--f-(?:display|text|data)\)$/;
const FONT_SOURCE = /^var\(--font-(?:display|text|data)\)/;

interface Findings {
  colour: string[];
  tokenDefinition: string[];
  tokenUse: string[];
  imagery: string[];
  fonts: string[];
}

function scanTree(root: string, extraImageRoots: string[] = []): Findings {
  const f: Findings = { colour: [], tokenDefinition: [], tokenUse: [], imagery: [], fonts: [] };
  const files = walk(root);
  const redefine = new RegExp(`(?<![\\w-])--(?:${TOKEN_NAMES.join("|")})["']?\\s*:`, "g");

  for (const file of files) {
    const rel = relative(root, file);
    const isTokens = rel === join("app", "styles", "tokens.css");
    const css = isCss(file);
    const tsx = isTsx(file);

    if (RASTER.test(file) && !ALLOWED_ICONS.test(file.split("/").pop() ?? "")) f.imagery.push(`${rel}: raster image file`);
    if (HALLOWEEN.test(rel)) f.imagery.push(`${rel}: Halloween file name`);

    if (!(css || tsx || isSvg(file))) continue;
    const text = readFileSync(file, "utf8");
    const scan = css ? stripCssComments(text) : text;

    if (!isTokens) {
      for (const h of colourLiterals(text, css)) f.colour.push(`${rel}: ${h}`);
      for (const m of scan.matchAll(redefine)) f.tokenDefinition.push(`${rel}: ${m[0]}`);
    }

    if (css) {
      for (const r of cssRules(text)) {
        if (!isTokens && USE_LAMP.test(r.body) && !LAMP_OK.test(r.context)) f.tokenUse.push(`${rel}: --lamp in "${r.selector}"`);
        if (!isTokens && USE_OXBLOOD.test(r.body) && !OXBLOOD_OK.test(r.context)) {
          f.tokenUse.push(`${rel}: --oxblood in "${r.selector}"`);
        }
        for (const d of r.body.matchAll(/(?<![\w-])font-family\s*:\s*([^;{}]+)/gi)) {
          const v = d[1].trim();
          if (!FONT_VAR.test(v)) f.fonts.push(`${rel}: font-family ${v}`);
        }
        for (const d of r.body.matchAll(/(?<![\w-])--f-(?:display|text|data)\s*:\s*([^;{}]+)/gi)) {
          if (!FONT_SOURCE.test(d[1].trim())) f.fonts.push(`${rel}: font stack ${d[1].trim()}`);
        }
      }
      if (/@font-face|@import/i.test(scan)) f.fonts.push(`${rel}: @font-face or @import`);
    } else {
      text.split("\n").forEach((line, n) => {
        const where = `${rel}:${n + 1}`;
        if (USE_LAMP.test(line) && !LAMP_OK.test(`${rel} ${line}`)) f.tokenUse.push(`${where}: --lamp`);
        if (USE_OXBLOOD.test(line) && !OXBLOOD_OK.test(`${rel} ${line}`)) f.tokenUse.push(`${where}: --oxblood`);
      });
    }

    if (HALLOWEEN.test(scan)) f.imagery.push(`${rel}: Halloween imagery or wording`);
    if (STOCK_HOSTS.test(scan)) f.imagery.push(`${rel}: stock photo host`);
    for (const m of scan.matchAll(EXTERNAL_SRC)) f.imagery.push(`${rel}: external image source ${m[0].trim()}`);
    if (css || tsx) for (const m of scan.matchAll(CSS_URL)) f.imagery.push(`${rel}: ${m[0]} (only url(#id) is allowed)`);
  }

  for (const dir of extraImageRoots) {
    for (const file of walk(dir)) {
      if (RASTER.test(file) && !ALLOWED_ICONS.test(file.split("/").pop() ?? "") && !ALLOWED_PRINT.test(relative(dir, file))) {
        f.imagery.push(`${relative(dir, file)}: raster image file in ${relative(APP, dir)}`);
      }
    }
  }
  return f;
}

// ---------- the guards on the real tree ----------

describe("colour literals (Req 1.1)", () => {
  const found = scanTree(SRC);

  it("has no #hex, rgb(), hsl() or named colour in any stylesheet, SVG or component outside tokens.css", () => {
    expect(found.colour).toEqual([]);
  });

  it("does not redefine a Design_Token outside tokens.css", () => {
    expect(found.tokenDefinition).toEqual([]);
  });

  it("scans real files (not an empty tree)", () => {
    const files = walk(SRC);
    expect(files.filter(isCss).length).toBeGreaterThanOrEqual(5);
    expect(files.filter(isTsx).length).toBeGreaterThanOrEqual(5);
  });
});

describe("tokens.css matches .kiro/steering/design-system.md (Req 1.1)", () => {
  const expected = steeringTokens();

  it("reads nine colours and --ease from the steering file", () => {
    expect(Object.keys(expected).sort()).toEqual(TOKEN_NAMES.map((n) => `--${n}`).sort());
  });

  it("declares exactly those custom properties, with exactly those values, in one :root rule", () => {
    const rules = cssRules(readFileSync(TOKENS, "utf8"));
    expect(rules.map((r) => r.selector)).toEqual([":root"]);
    const declared: Record<string, string> = {};
    for (const m of rules[0].body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) declared[m[1]] = norm(m[2]);
    expect(declared).toEqual(expected);
    // Nothing but custom properties: no stray declarations such as `color: red`.
    expect(rules[0].body.replace(/--[\w-]+\s*:\s*[^;]+;/g, "").trim()).toBe("");
  });
});

describe("reserved colours (Req 1.5, 1.6)", () => {
  it("uses --lamp and --oxblood only in the contexts the requirements name", () => {
    expect(scanTree(SRC).tokenUse).toEqual([]);
  });
});

describe("imagery (Req 1.4, 1.8)", () => {
  it("has no stock, decorative, raster or Halloween imagery and no external image source", () => {
    expect(scanTree(SRC, [PUBLIC]).imagery).toEqual([]);
  });

  it("sets every font-family from the three font variables and loads only the three fonts", () => {
    expect(scanTree(SRC).fonts).toEqual([]);
    const layout = readFileSync(join(SRC, "app", "layout.tsx"), "utf8");
    const imported = /import\s*\{([^}]*)\}\s*from\s*"next\/font\/google"/.exec(layout)?.[1] ?? "";
    expect(
      imported
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .sort(),
    ).toEqual(["IBM_Plex_Mono", "Instrument_Serif", "Inter_Tight"]);
  });
});

// ---------- the guards catch violations (planted in a scratch tree, never in app/src) ----------

describe("the guards catch planted violations", () => {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "tokens-guard-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };

  put("app/styles/tokens.css", ":root { --ink: #0E0D0B; --lamp: #E8B45A; }");
  put("a.module.css", ".a { color: #fff; background: rgba(1,2,3,.5); border: 1px solid hsl(10 20% 30%); outline-color: red; }");
  put("b.module.css", ".b { color: var(--ink); } .card { box-shadow: 0 0 0 2px var(--lamp); } .note { color: var(--oxblood); }");
  put("c.module.css", ":root { --lamp: green; } .x { background: url(/stock/hero.png); font-family: Papyrus, fantasy; }");
  put("d.module.css", "@keyframes pulse { 0% { color: var(--lamp); } } .ok:focus-visible { outline: 2px solid var(--lamp); } .vanishedLabel { color: var(--oxblood); }");
  put("E.tsx", 'export const E = () => <svg><path stroke="#abc" fill="red" /><image href="x" /><img src="https://images.unsplash.com/photo.jpg" alt="" /></svg>;');
  put("F.tsx", 'export const F = () => <p style={{ color: "var(--oxblood)" }}>👻 a ghost</p>;');
  put("G.tsx", 'export const G = () => <p style={{ color: "var(--oxblood)" }}>vanished</p>;');
  put("hero.jpg", "x");

  const found = scanTree(dir, [join(dir, "public")]);

  it("finds hex, rgb, hsl, named and attribute colours but not tokens.css or var()", () => {
    const text = found.colour.join("\n");
    for (const hit of ["a.module.css: #fff", "rgba(", "hsl(", "outline-color: red", "E.tsx: #abc", "fill: red"]) expect(text).toContain(hit);
    expect(text).not.toContain("tokens.css");
    expect(text).not.toContain("b.module.css");
  });

  it("finds a Design_Token redefined outside tokens.css", () => {
    expect(found.tokenDefinition).toEqual(["c.module.css: --lamp:"]);
  });

  it("finds --lamp and --oxblood outside their allowed contexts, and accepts the allowed ones", () => {
    expect(found.tokenUse).toEqual([
      "F.tsx:1: --oxblood",
      'b.module.css: --lamp in ".card"',
      'b.module.css: --oxblood in ".note"',
      'd.module.css: --lamp in "@keyframes pulse"',
    ]);
  });

  it("finds stock hosts, external sources, CSS url(), raster files, Halloween wording and bad fonts", () => {
    const imagery = found.imagery.join("\n");
    for (const hit of ["E.tsx: stock photo host", "E.tsx: external image source", "c.module.css: url(/", "hero.jpg: raster", "F.tsx: Halloween"]) {
      expect(imagery).toContain(hit);
    }
    expect(found.fonts).toEqual(["c.module.css: font-family Papyrus, fantasy"]);
  });

  it("does not flag url(#fragment) or the real Grain filter", () => {
    put("H.tsx", 'export const H = () => <rect filter="url(#po-grain)" />;');
    const again = scanTree(dir).imagery.join("\n");
    expect(again).not.toContain("H.tsx");
  });
});
