// App shell checks that need no browser: the lamp flicker limits, the reduced-motion override, the grain.
// Validates: Requirements 1.4, 26.2, 26.3.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "src");
const base = readFileSync(join(SRC, "app", "styles", "base.css"), "utf8");
const grainCss = readFileSync(join(SRC, "components", "Grain", "Grain.module.css"), "utf8");
const grainTsx = readFileSync(join(SRC, "components", "Grain", "Grain.tsx"), "utf8");

/** The text between the braces that follow `start` (balanced). */
function block(css: string, start: string): string {
  const at = css.indexOf(start);
  expect(at, `${start} not found`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unbalanced block after ${start}`);
}

describe("lamp flicker", () => {
  const frames = [...block(base, "@keyframes lamp-flicker").matchAll(/(\d+)%\s*\{\s*opacity:\s*([\d.]+)\s*;?\s*\}/g)].map(
    (m) => ({ at: Number(m[1]), opacity: Number(m[2]) }),
  );
  const vignette = block(base, '[data-surface="room"]::before');
  const duration = Number(/animation:\s*lamp-flicker\s+([\d.]+)s\s+step-end\s+infinite/.exec(vignette)?.[1]);

  it("has four steps", () => {
    expect(frames.map((f) => f.at)).toEqual([0, 25, 50, 75]);
  });

  it("changes the opacity by at most 2.5% between its lowest and highest step", () => {
    const values = frames.map((f) => f.opacity);
    expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(0.025 + 1e-9);
  });

  it("changes at most once per second and jumps between steps", () => {
    expect(duration).toBeGreaterThan(0);
    const smallestGap = Math.min(...frames.map((f, i) => ((frames[i + 1]?.at ?? 100) - f.at) / 100)) * duration;
    expect(smallestGap).toBeGreaterThanOrEqual(1);
  });
});

describe("reduced motion", () => {
  it("turns off every animation and transition", () => {
    const rules = block(base, "@media (prefers-reduced-motion: reduce)");
    expect(rules).toMatch(/animation:\s*none\s*!important/);
    expect(rules).toMatch(/transition:\s*none\s*!important/);
  });
});

describe("grain", () => {
  it("is an inline feTurbulence SVG hidden from assistive technology at 3-5% opacity", () => {
    expect(grainTsx).toContain("<feTurbulence");
    expect(grainTsx).toContain('aria-hidden="true"');
    const opacity = Number(/opacity:\s*([\d.]+)/.exec(grainCss)?.[1]);
    expect(opacity).toBeGreaterThanOrEqual(0.03);
    expect(opacity).toBeLessThanOrEqual(0.05);
  });
});
