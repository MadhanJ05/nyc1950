// The How_It_Works_Page (task 7.8): figures read from the Baseline_Files, none typed by hand, a missing figure fails.
// Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.5.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HowItWorksView } from "@/components/HowItWorks/HowItWorks";
import { makeTmpDir } from "../ui/tmpDir";
import { baselineFigures, loadBaselineFigures, sharePercent } from "@/lib/content/baselines";
// @ts-expect-error plain .mjs script without type declarations
import { DATA_FILES } from "../../scripts/copy-data.mjs";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..");
const READER = "reader_baseline.json";
const RESOLVER = "resolver_runtime.json";
const R_ = `tests/baselines/${READER}`;
const X_ = `tests/baselines/${RESOLVER}`;
const readJson = (f: string) => JSON.parse(readFileSync(join(REPO, "tests", "baselines", f), "utf8"));

/** A data dir holding the two baseline files, optionally changed by the callers. */
function dataDir(edit?: (reader: any, resolver: any) => void): string {
  const dir = makeTmpDir("how-it-works-");
  const reader = readJson(READER);
  const resolver = readJson(RESOLVER);
  edit?.(reader, resolver);
  writeFileSync(join(dir, READER), JSON.stringify(reader));
  writeFileSync(join(dir, RESOLVER), JSON.stringify(resolver));
  return dir;
}

describe("baseline figures", () => {
  it("reads the figures from reader_baseline.json and resolver_runtime.json", async () => {
    const f = await loadBaselineFigures(dataDir());
    expect(f).toHaveLength(7);
    const reader = readJson(READER);
    const counts = reader.scans.sonnet_strip.counts;
    expect([f[0].count, f[0].total]).toEqual([counts.house_ok, counts.house_entries]);
    const sn = reader.households.sonnet.fields.surname_close;
    const gv = reader.households.sonnet.fields.given_close;
    expect([f[1].count, f[1].total]).toEqual([sn.correct + gv.correct, sn.scored + gv.scored]);
    const res = readJson(RESOLVER);
    expect([f[2].count, f[2].total]).toEqual([res.counts.manhattan.hits, res.counts.manhattan.total]);
    expect([f[4].count, f[4].total]).toEqual([res.counts.boston.hits, res.counts.boston.total]);
    const own = (p: string) => Object.entries(res.results).filter(([id]) => id.startsWith(p)).map(([, r]: any) => r);
    expect(f[3].count).toBe(own("man").filter((r: any) => r.status === "confident" && r.hit).length);
    expect(f[5].count).toBe(own("bos").filter((r: any) => r.status === "confident" && r.hit).length);
    const conf = [...own("man"), ...own("bos")].filter((r: any) => r.status === "confident");
    expect([f[6].count, f[6].total]).toEqual([conf.filter((r: any) => !r.hit).length, conf.length]);
    expect(f.map((x) => x.source)).toEqual([R_, R_, X_, X_, X_, X_, X_]);
  });

  it("computes the share from the count and the total", () => {
    expect(sharePercent({ count: 1, total: 8 })).toBe("12.5%");
    expect(sharePercent({ count: 3, total: 3 })).toBe("100.0%");
  });

  it.each<[string, (r: any, x: any) => void]>([
    ["house_ok removed", (r) => delete r.scans.sonnet_strip.counts.house_ok],
    ["house_entries zero", (r) => (r.scans.sonnet_strip.counts.house_entries = 0)],
    ["house_ok above its total", (r) => (r.scans.sonnet_strip.counts.house_ok = r.scans.sonnet_strip.counts.house_entries + 1)],
    ["surname_close removed", (r) => delete r.households.sonnet.fields.surname_close],
    ["surname count not a number", (r) => (r.households.sonnet.fields.surname_close.correct = "67")],
    ["scans removed", (r) => delete r.scans],
    ["given_close removed", (r) => delete r.households.sonnet.fields.given_close],
    ["Manhattan counts removed", (_r, x) => delete x.counts.manhattan],
    ["Boston total zero", (_r, x) => (x.counts.boston.total = 0)],
    ["results removed", (_r, x) => delete x.results],
  ])("fails when a figure is missing or invalid: %s", async (_name, edit) => {
    await expect(loadBaselineFigures(dataDir(edit))).rejects.toThrow(/baselines:/);
  });

  it("fails when a baseline file is missing, and when the resolver file is not a list", async () => {
    await expect(loadBaselineFigures(makeTmpDir("how-it-works-empty-"))).rejects.toThrow(/cannot read/);
    expect(() => baselineFigures(readJson(READER), {})).toThrow(/baselines:/);
  });

  it("is copied by copy-data as required files", () => {
    for (const f of [READER, RESOLVER]) {
      expect(DATA_FILES).toContainEqual({ src: `tests/baselines/${f}`, required: true });
    }
  });
});

describe("the page text", () => {
  const sentinel = [
    { label: "House numbers read correctly", count: 7771, total: 8882, source: "tests/baselines/a.json" },
    { label: "Surnames, close match", count: 6663, total: 9994, source: "tests/baselines/b.json" },
  ];
  const html = renderToStaticMarkup(<HowItWorksView figures={sentinel} />);
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const prose = html.replace(/<table[\s\S]*<\/table>/, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("shows each figure's count, total, share and source exactly as given", () => {
    expect(text).toContain("7771 of 8882");
    expect(text).toContain(sharePercent(sentinel[0]));
    expect(text).toContain("6663 of 9994");
    expect(text).toMatch(/Measured in .*tests\/baselines\/a\.json.*tests\/baselines\/b\.json/);
    expect(html.match(/<table[\s\S]*<\/table>/)![0]).not.toContain("tests/baselines");
  });

  it("types no number in the prose except the years 1950, 2024 and the 72-year rule", () => {
    // nyc-map Req 31.4: the credits name the 1924 and 1951 surveys, NYC PLUTO 26v3, CC BY 4.0 and BSD-3-Clause, which
    // are names, not figures; they are taken out before the check, and a number's own trailing full stop or comma is not
    // part of it.
    // nyc-map Req 62.6 (30 Nov 2026): the tax photos' collection name and their years, 1939 to 1941, are names and dates too.
    const named = prose.replace(/CC BY 4\.0|PLUTO 26v3|BSD-3-Clause|1940s Tax Department photographs/g, " ");
    const numbers = (named.match(/\d[\d.,]*/g) ?? []).map((n) => n.replace(/[.,]+$/, ""));
    expect(numbers.filter((n) => !["1950", "2024", "72", "1924", "1951", "1939", "1941"].includes(n))).toEqual([]);
    expect(prose).not.toMatch(/%|percent|\d\s*(of|\/|out of)\s*\d/i);
  });

  it("has no accuracy figure typed in the page or component source", () => {
    for (const f of ["src/app/how-it-works/page.tsx", "src/components/HowItWorks/HowItWorks.tsx"]) {
      const src = readFileSync(join(APP, f), "utf8");
      expect(src, f).not.toMatch(/\d+(\.\d+)?\s*%/);
      expect(src, f).not.toMatch(/\bpercent/i);
      expect(src, f).not.toMatch(/\b\d+\s*(of|out of|\/)\s*\d+\b/i);
      expect(src, f).not.toMatch(/\b(accuracy|correct|hit|measured)\w*\s*[:=]\s*\d/i);
    }
  });

  it("explains the five steps in order", () => {
    const order = ["Address.", "District.", "Pages.", "Reading.", "Record."].map((s) => prose.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("credits the sources and describes Kiro specs, steering and hooks", () => {
    for (const s of ["National Archives", "nara-1950-census", "U.S. Census Geocoder", "TIGER/Line 2024", "Anthropic Claude", "Specs", "Steering", "Hooks"]) {
      expect(text).toContain(s);
    }
  });

  it("says where the map's colour comes from and what Show original shows (nyc-map Req 57.6)", () => {
    expect(text).toContain("Colour and the drawn map");
    expect(text).toMatch(/colour you see is an interpretation drawn from map data/);
    expect(text).toMatch(/water, parks and streets come from public map files/);
    expect(text).toMatch(/No colour comes from a model/);
    expect(text).toMatch(/Show original/);
    // Req 58.4: the drawn map has no buildings, and why.
    expect(text).toMatch(/It draws no buildings, because no record of every building of that year exists/);
  });

  it("credits the aerials, NYC PLUTO, MapLibre and the landmark sources, and explains names, years and taps (nyc-map Req 31.4, 31.7)", () => {
    // The 2024 aerial left the map with the Today view (30 Nov 2026, nyc-map task 22), so only 1924 and 1951 are credited.
    expect(text).toMatch(/City of New York aerial surveys : the 1924 and 1951 photographs/);
    expect(text).toMatch(/NYC PLUTO 26v3 : the year each building there today was built/);
    expect(html).toContain('href="https://data.cityofnewyork.us/d/64uk-42ks"');
    expect(text).toMatch(/MapLibre GL JS : the map engine, used under the BSD-3-Clause licence/);
    expect(text).toMatch(/1950 landmarks: each landmark card lists its own sources/);
    expect(text).toMatch(/The street names on the map are the names of 1950/);
    expect(text).toMatch(/A street the data cannot show existed in 1950 has no label/);
    expect(text).toMatch(/The years of old buildings are often estimates/);
    expect(text).toMatch(/nearest lot centre, so on a large building it can name the lot next door/);
  });

  it("credits the 1940s tax photographs and says what they are and when a lot has none (nyc-map Req 62.6)", () => {
    expect(text).toMatch(/1940s Tax Department photographs : the building photos on the cards, taken 1939 to 1941 in all five boroughs, Courtesy of the Municipal Archives, City of New York/);
    // nyc-map task 27: a tap outside Manhattan finds its lot through GeoSearch, credited by name.
    expect(text).toMatch(/NYC Planning Labs GeoSearch : which tax lot a tap outside Manhattan is on/);
    expect(text).toMatch(/in the other four boroughs NYC Planning Labs GeoSearch finds the lot at the tapped point/);
    expect(html).toContain('href="https://nycrecords.access.preservica.com/1940s-tax-photographs/"');
    expect(text).toMatch(/taken by the city between 1939 and 1941, when its tax department photographed every\s+building in New York, ten years before the census/);
    expect(text).toMatch(/merged or renumbered since has no photo, and the card says so/);
  });

  it("says what of the map is citywide, what is Manhattan's, and that Boston records keep their pages (Req 25.3, 63.8)", () => {
    expect(text).toMatch(/The 1951 photograph covers the whole city, all five boroughs; the 1924 photograph is shown for Manhattan\s+only\./);
    expect(text).toMatch(/the 1950 census districts, the street names, the landmarks, the\s+building years, and the census search/);
    expect(text).toMatch(/The building photos, taken 1939 to 1941, cover all\s+five boroughs/);
    expect(text).toContain("Boston records remain at their own pages, without the map.");
  });

  it("states the privacy rules and the removal scope", () => {
    expect(text).toContain("72-year rule");
    expect(text).toMatch(/Race is never read out, stored or shown as text/);
    expect(text).toMatch(/not stored with any person/);
    expect(html).toContain('href="/report"');
    expect(text).toContain("A removal hides the person on this site only. The original page image stays public at the U.S. National Archives.");
  });
});
