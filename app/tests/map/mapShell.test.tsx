// MapShell, MapBackdrop and the `(map)` layout (nyc-map task 5.3). Static-markup and source checks, no DOM.
// Validates: Requirements 12.1, 12.3, 12.8, 14.1, 29.3, 29.12.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MapBackdrop } from "@/components/map/MapBackdrop";
import { MapShell } from "@/components/map/MapShell";
import { PANEL_WIDTH, SEARCH_BAND_PX, SHEET_PEEK_PX } from "@/lib/map/camera";
import { heroCentreFraction } from "@/lib/map/hero";
import { HERO_DESKTOP_MEDIA, heroPicture } from "@/lib/map/heroPicture";
import { mapWorld, type MapWorld } from "@/lib/map/world";

const SRC = join(__dirname, "..", "..", "src");
const read = (...p: string[]) => readFileSync(join(SRC, ...p), "utf8");
const backdropCss = read("components", "map", "MapBackdrop.module.css");
const shellCss = read("components", "map", "MapShell.module.css");
const grainCss = read("components", "Grain", "Grain.module.css");

const hero = heroPicture();
const backdrop = (world: MapWorld, children?: string) =>
  renderToStaticMarkup(createElement(MapBackdrop, { world, hero }, children));

/** The body of the first rule whose selector is exactly `sel` (outside or inside @media). */
const rule = (css: string, sel: string, from = 0) => {
  const i = css.indexOf(`${sel} {`, from);
  expect(i, `rule ${sel}`).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
};

describe("mapWorld", () => {
  it("maps the (map) segments to the three screens", () => {
    expect(mapWorld([])).toBe("home");
    expect(mapWorld(null)).toBe("home");
    expect(mapWorld(["__PAGE__"])).toBe("home");
    expect(mapWorld(["record", "manhattan", "74-e-7th-st"])).toBe("record");
    expect(mapWorld(["erased", "san-juan-hill"])).toBe("exhibition");
    expect(mapWorld(["(map)", "erased", "san-juan-hill"])).toBe("exhibition");
  });
});

describe("Hero_Image <picture> (Req 29.3, 14.1)", () => {
  const html = backdrop("home");
  const sources = [...html.matchAll(/<source[^>]*>/g)].map((m) => m[0]);
  const img = html.match(/<img[^>]*>/)![0];

  it("lists desktop AVIF, desktop WebP at 900 px and up, then mobile AVIF, with explicit sizes", () => {
    expect(HERO_DESKTOP_MEDIA).toBe("(min-width: 900px)");
    expect(sources).toHaveLength(3);
    expect(sources[0]).toMatch(/media="\(min-width: 900px\)" type="image\/avif" srcSet="\/map-hero\/hero-desktop\.avif" width="1600" height="1000"/);
    expect(sources[1]).toMatch(/media="\(min-width: 900px\)" type="image\/webp" srcSet="\/map-hero\/hero-desktop\.webp" width="1600" height="1000"/);
    expect(sources[2]).not.toContain("media=");
    expect(sources[2]).toMatch(/type="image\/avif" srcSet="\/map-hero\/hero-mobile\.avif" width="780" height="1688"/);
  });

  it("falls back to the mobile WebP with width, height, fetchpriority high and empty alt", () => {
    expect(img).toContain('src="/map-hero/hero-mobile.webp"');
    expect(img).toContain('width="780"');
    expect(img).toContain('height="1688"');
    expect(img).toContain('fetchPriority="high"');
    expect(img).toContain('alt=""');
    expect(img).not.toMatch(/loading="lazy"/);
  });

  it("carries the object-position from hero.ts for each Viewport class", () => {
    for (const c of ["desktop", "mobile"] as const) {
      const [x, y] = heroCentreFraction(c);
      const want = `${Number((x * 100).toFixed(2))}% ${Number((y * 100).toFixed(2))}%`;
      expect(hero.position[c]).toBe(want);
      expect(html).toContain(`--hero-pos-${c}:${want}`);
    }
    expect(hero.position.desktop).toBe("64.72% 50%");
    expect(hero.position.mobile).toBe("50% 46.45%");
    expect(rule(backdropCss, ".hero")).toMatch(/object-fit: cover;[\s\S]*object-position: var\(--hero-pos-mobile\)/);
    const desk = backdropCss.slice(backdropCss.indexOf("@media (min-width: 900px)"));
    expect(rule(desk, ".hero")).toContain("object-position: var(--hero-pos-desktop)");
  });
});

describe("backdrop worlds (Req 14.1, 24.3)", () => {
  it("shows the Hero_Image only on Map_Home; record and exhibition get the --ink ground with grain", () => {
    for (const w of ["record", "exhibition"] as const) {
      const html = backdrop(w);
      expect(html).not.toContain("<picture");
      expect(html).not.toContain("<img");
      expect(html).toContain('filter="url(#po-grain)"');
    }
    expect(backdrop("home")).toContain('filter="url(#po-grain)"');
    expect(rule(backdropCss, ".backdrop")).toContain("background: var(--ink)");
  });

  it("draws the vignette on Map_Home and records, not on the Map_Exhibition", () => {
    expect(backdrop("home")).toContain("data-map-vignette");
    expect(backdrop("record")).toContain("data-map-vignette");
    expect(backdrop("exhibition")).not.toContain("data-map-vignette");
  });

  it("renders the island into the named mount slot", () => {
    expect(backdrop("record", "ISLAND")).toMatch(/data-map-island-mount="">ISLAND</);
  });
});

describe("texture and layout (Req 12.1, 12.3, 12.8, 29.12)", () => {
  it("keeps the grain between 3% and 5% with no pointer events", () => {
    const opacity = Number(/opacity:\s*([\d.]+)/.exec(rule(grainCss, ".grain"))![1]);
    expect(opacity).toBeGreaterThanOrEqual(0.03);
    expect(opacity).toBeLessThanOrEqual(0.05);
    expect(rule(grainCss, ".grain")).toContain("pointer-events: none");
  });

  it("gives the vignette no pointer events, darkens toward --ink, and centres it on the visible map area", () => {
    const v = rule(backdropCss, ".vignette");
    expect(v).toContain("pointer-events: none");
    expect(v).toMatch(/radial-gradient\([^;]*var\(--ink\)/);
    expect(v).toContain(`--vignette-at: 50% calc(50% - ${(SHEET_PEEK_PX - SEARCH_BAND_PX) / 2}px)`);
    expect(backdropCss).toContain(`--vignette-at: calc(50% + ${PANEL_WIDTH / 2}px) 50%`);
    expect(backdropCss.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/animation|transition/);
  });

  it("reserves the whole viewport from the first paint", () => {
    const b = rule(backdropCss, ".backdrop");
    expect(b).toContain("position: fixed");
    expect(b).toContain("inset: 0");
    for (const sel of [".ground", ".island", ".vignette"]) expect(rule(backdropCss, sel)).toContain("inset: 0");
    expect(rule(backdropCss, ".hero")).toMatch(/width: 100%;[\s\S]*height: 100%/);
  });

  it("uses only Design_Tokens for colour in the map styles", () => {
    for (const css of [backdropCss, shellCss]) {
      const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(body).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
      expect(body).not.toMatch(/backdrop-filter/);
    }
  });

  it("floats the opaque Panel card 12 px in from the top and left at 900 px and wider, within PANEL_WIDTH (Req 61.2)", () => {
    const desk = shellCss.slice(shellCss.indexOf("@media (min-width: 900px)"));
    const p = rule(desk, ".panel");
    expect(p).toContain("position: fixed");
    expect(p).toContain("top: 12px");
    expect(p).toContain("left: 12px");
    expect(p).toContain("width: 400px");
    expect(12 + 400 + 12).toBe(PANEL_WIDTH);
    expect(p).toContain("max-height: calc(100dvh - 24px)");
    expect(rule(shellCss, ".panel")).toContain("background: var(--surface-bg)");
    expect(rule(shellCss, ".shell")).toContain("--surface-bg: var(--ink)");
  });
});

describe("MapShell and the (map) layout", () => {
  const html = renderToStaticMarkup(MapShell({ island: "ISLAND", children: createElement("h1", null, "Page") }));

  it("renders the skip link, backdrop, brand line and the Panel slot with <main id=main>", () => {
    expect(html.indexOf("Skip to the panel")).toBeLessThan(html.indexOf("data-map-backdrop"));
    expect(html).toContain('data-map-backdrop="home"');
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>The Previous Occupants<\/a>/);
    expect(html).toContain("New York · 1950");
    // The page content sits in the PanelRouter's wrapper (task 9.5: display: contents until a card replaces it).
    expect(html).toMatch(/data-panel-slot=""[\s\S]*<main id="main" tabindex="-1"[^>]*><div[^>]*data-panel-content=""[^>]*><h1>Page<\/h1><\/div><\/main>/i);
    expect(html).toMatch(/data-map-island-mount="">ISLAND</);
    expect(html).not.toMatch(/\brace\b/i);
  });

  it("is mounted by app/src/app/(map)/layout.tsx; Map_Home is the group's page and the other routes stay where they are", () => {
    expect(read("app", "(map)", "layout.tsx")).toMatch(
      /<MapShell fixtures=\{buildTimeFixtureMode\(\) === "on"\} island=\{<MapIslandLoader toneVersion=\{toneVersion\(\)\} \/>\}>\s*\{children\}\s*<\/MapShell>/,
    );
    // Task 5.8: both files would resolve to `/`, so the old Home is gone and Map_Home is the (map) page.
    expect(existsSync(join(SRC, "app", "(map)", "page.tsx"))).toBe(true);
    expect(existsSync(join(SRC, "app", "page.tsx"))).toBe(false);
    expect(existsSync(join(SRC, "app", "record", "[city]", "[slug]", "page.tsx"))).toBe(true);
    expect(existsSync(join(SRC, "app", "erased", "[hood]", "page.tsx"))).toBe(true);
  });

  it("keeps hero geometry and MapLibre out of the client component", () => {
    const client = read("components", "map", "MapBackdropRoute.tsx") + read("components", "map", "MapBackdrop.tsx");
    expect(client).not.toMatch(/from "@\/lib\/map\/(hero|camera)"|maplibre/);
    expect(client).toMatch(/import type \{ HeroPicture \}/);
  });
});

// nyc-map task 5.8: Map_Home in the (map) group. Validates: Requirements 12.1, 14.1, 15.5, 29.5, 31.1, 31.3, 37.2.
describe("Map_Home in the (map) group (task 5.8)", () => {
  // The source without comments: the doc comment names what the page does not render.
  const page = read("app", "(map)", "page.tsx").replace(/\/\*[\s\S]*?\*\/|\{\/\*[\s\S]*?\*\/\}/g, "");
  const shell = (fixtures: boolean) =>
    renderToStaticMarkup(MapShell({ island: "ISLAND", fixtures, children: createElement("h1", null, "Page") }));
  const attributionCss = read("components", "map", "AttributionLine.module.css");

  it("renders the Home content alone in the Panel slot: no second Shell, Surface, Grain, <main> or skip link", () => {
    expect(page).not.toMatch(/<Shell\b|<Surface\b|<Grain\b|<main\b|href="#main"|HomePrint/);
    expect(page).toMatch(/<SearchApp\s+mode="home"/);
    // The persistent search bar (Req 61.8); focus or input in it counts as the Map_Intent (MapIslandLoader).
    expect(page).toMatch(/<div className=\{styles\.bar\} data-map-search-field="">\s*<MapSearchBar \/>/);
    expect(page).toMatch(/<MapSearch \/>/);
    expect(page).not.toMatch(/maplibre|MapIsland/);
    const html = shell(true);
    expect(html.match(/id="po-grain"/g)).toHaveLength(1);
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html.match(/href="#main"/g)).toHaveLength(1);
  });

  it("shows the Fixture data badge at the top of the Panel only when the layout says Fixture_Mode is on (Req 15.5)", () => {
    const on = shell(true);
    expect(on).toContain("Fixture data");
    expect(on.indexOf("data-fixture-badge")).toBeGreaterThan(on.indexOf("data-panel-slot"));
    expect(on.indexOf("data-fixture-badge")).toBeLessThan(on.indexOf("<header"));
    expect(shell(false)).not.toContain("Fixture data");
  });

  it("names the Map_View region", () => {
    expect(backdrop("home")).toMatch(/<div[^>]*role="region"[^>]*aria-label="Aerial map of Manhattan, 1951"[^>]*data-map-backdrop="home"/);
  });

  it("shows the hero Attribution_Line of Req 31.3 after the Panel, with a licence link named for its target", () => {
    const html = shell(false);
    const at = html.indexOf("data-attribution-line");
    expect(at).toBeGreaterThan(html.indexOf("</main>"));
    const text = html.slice(at).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    // One survey in view (no today aerial since 30 Nov 2026, nyc-map task 22); CSS shows the one for the Year_Switch.
    expect(text).toContain("Aerial survey 1951");
    expect(text).not.toMatch(/Aerial surveys? [^·]*2024/);
    // Task 16.3: the full line of Req 31.1, with the landmark sources while the Landmark_Layer is on (CSS on data-landmarks).
    expect(text).toContain(
      "Aerial survey 1924 (Manhattan only) · © City of New York, CC BY 4.0 · Streets: U.S. Census Bureau TIGER/Line · Building years: NYC PLUTO, NYC Open Data · Census: National Archives · Landmarks: sources on each card",
    );
    expect(html).toMatch(/<a href="https:\/\/data\.cityofnewyork\.us\/d\/64uk-42ks" aria-label="NYC PLUTO on NYC Open Data"[^>]*>NYC PLUTO<\/a>/);
    expect(attributionCss).toMatch(/\[data-landmarks="off"\]\) \.landmarks \{\s*display: none;/);
    expect(html).toMatch(/<aside[^>]*aria-label="Map credits"[^>]*data-attribution-line=""/);
    expect(html).toMatch(/<a href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/" aria-label="CC BY 4\.0 licence text"[^>]*>CC BY 4\.0<\/a>/);
  });

  it("places the Attribution_Line at the bottom right, above the peek below 900 px, right of the Panel from 900 px, in tokens only", () => {
    const line = rule(attributionCss, ".line");
    expect(line).toContain("position: fixed");
    expect(line).toContain(`bottom: calc(${SHEET_PEEK_PX}px + 10px)`);
    expect(line).toContain("justify-content: flex-end");
    const desk = attributionCss.slice(attributionCss.indexOf("@media (min-width: 900px)"));
    expect(rule(desk, ".line")).toContain(`left: calc(${PANEL_WIDTH}px + 12px)`);
    expect(rule(desk, ".line")).toContain("bottom: 12px");
    const chip = rule(attributionCss, ".chip");
    expect(chip).toContain("font-family: var(--f-data)");
    expect(chip).toContain("font-size: var(--text-label)");
    expect(chip).toMatch(/background: color-mix\(in srgb, var\(--ink\)/);
    expect(attributionCss.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
  });
});
