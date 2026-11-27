// The focus ring of the Map_App (nyc-map task 16.1; Requirement 27.6): base.css gives every focusable element a 2 px
// `--lamp` outline (`--sepia` on paper surfaces), no Map_App stylesheet takes it away from a control, and both rings
// keep at least 3:1 against the surfaces they sit on.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "src");
const read = (...p: string[]): string => readFileSync(join(SRC, ...p), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = read("app", "styles", "tokens.css");
const token = (name: string): string => tokens.match(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`))![1];
const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** Every `selector { body }` rule of a stylesheet, at any nesting depth of @media. */
function rules(css: string): { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) out.push({ selector: m[1].trim(), body: m[2] });
  return out;
}

describe("the Map_App focus ring (Req 27.6)", () => {
  it("is a 2 px --lamp outline on every :focus-visible, --sepia on paper surfaces", () => {
    const base = rules(read("app", "styles", "base.css"));
    expect(base.find((r) => r.selector === ":focus-visible")?.body).toMatch(/outline:\s*2px solid var\(--lamp\)/);
    expect(base.find((r) => r.selector === '[data-surface="paper"] :focus-visible')?.body).toMatch(/outline:\s*2px solid var\(--sepia\)/);
  });

  it("is not removed from any control by a Map_App stylesheet", () => {
    const dir = join(SRC, "components", "map");
    const removed: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".module.css"))) {
      for (const r of rules(read("components", "map", f))) {
        if (/focus/.test(r.selector) && /outline:\s*(none|0)\b/.test(r.body)) removed.push(`${f}: ${r.selector}`);
        if (/focus/.test(r.selector) && /outline:/.test(r.body)) expect(r.body, `${f}: ${r.selector}`).toMatch(/outline:\s*(none|2px solid var\(--lamp\))/);
      }
    }
    // Only the skip link's target, the Panel <main>, which is not interactive (it takes focus from the skip link).
    expect(removed).toEqual(["MapShell.module.css: .main:focus-visible"]);
  });

  it("keeps at least 3:1 against the Panel, the chips and the paper cards", () => {
    expect(ratio(token("--lamp"), token("--ink"))).toBeGreaterThanOrEqual(3);
    expect(ratio(token("--lamp"), token("--sepia"))).toBeGreaterThanOrEqual(3);
    expect(ratio(token("--sepia"), token("--paper"))).toBeGreaterThanOrEqual(3);
  });
});
