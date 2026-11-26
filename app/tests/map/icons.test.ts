// The Map_Icons (nyc-map task 7.8; Requirements 42.5, 49.2).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_FATES, ICON_IMAGE_EXPRESSION, ICON_KINDS, ICON_PATHS, iconName, parseIconName } from "@/lib/map/icons";
import { KINDS } from "./landmarkKinds";

const DIR = join(__dirname, "..", "..", "src", "lib", "map", "icons");

describe("Map_Icons", () => {
  it("has one single-path 16 x 16 SVG per Point kind, at most 16 icons of at most 1.5 KB each", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".svg"));
    expect(files.length).toBeLessThanOrEqual(16);
    expect(files.map((f) => f.replace(/\.svg$/, "")).sort()).toEqual([...ICON_KINDS].sort());
    for (const f of files) {
      expect(statSync(join(DIR, f)).size, f).toBeLessThanOrEqual(1536);
      const svg = readFileSync(join(DIR, f), "utf8");
      expect(svg.match(/<path\b/g), f).toHaveLength(1);
      expect(svg).toContain('viewBox="0 0 16 16"');
      expect(svg).toContain(ICON_PATHS[f.replace(/\.svg$/, "")]);
    }
    // Every Point kind of the Landmark_Table has an icon; el and highway are lines.
    expect([...ICON_KINDS].sort()).toEqual(KINDS.filter((k) => k !== "el" && k !== "highway").sort());
  });

  it("names images lm-<kind>-<fate> and reads them back", () => {
    for (const k of ICON_KINDS) for (const f of ICON_FATES) expect(parseIconName(iconName(k, f))).toEqual({ kind: k, fate: f });
    expect(parseIconName("lm-castle-standing")).toBeNull();
    expect(parseIconName("po-pin-blocker")).toBeNull();
  });

  it("is the expression the marker layer uses", () => {
    const layers = readFileSync(join(__dirname, "..", "..", "src", "lib", "map", "layers.ts"), "utf8");
    const flat = (v: unknown): string => JSON.stringify(v).replace(/\s/g, "");
    const inLayer = layers.slice(layers.indexOf('"icon-image": ['), layers.indexOf("] as never,", layers.indexOf('"icon-image": [')) + 1).replace('"icon-image": ', "");
    expect(flat(JSON.parse(inLayer.replace(/,\s*]/g, "]")))).toBe(flat(ICON_IMAGE_EXPRESSION));
  });
});
