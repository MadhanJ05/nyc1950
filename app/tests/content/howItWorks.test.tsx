// The How_It_Works_Page (task 7.8): figures read from the Baseline_Files, none typed by hand, a missing figure fails.
// Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.5.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HowItWorksView } from "@/components/HowItWorks/HowItWorks";
import { baselineFigures, loadBaselineFigures, sharePercent } from "@/lib/content/baselines";
// @ts-expect-error plain .mjs script without type declarations
import { DATA_FILES } from "../../scripts/copy-data.mjs";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..");
const TMP = join(REPO, "tests", "results", "tmp");
const READER = "reader_baseline.json";
const RESOLVER = "resolver_tiger_nyc_boston.json";
const readJson = (f: string) => JSON.parse(readFileSync(join(REPO, "tests", "baselines", f), "utf8"));

/** A data dir holding the two baseline files, optionally changed by the callers. */
function dataDir(edit?: (reader: any, resolver: any) => void): string {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, "how-it-works-"));
  const reader = readJson(READER);
  const resolver = readJson(RESOLVER);
  edit?.(reader, resolver);
  writeFileSync(join(dir, READER), JSON.stringify(reader));
  writeFileSync(join(dir, RESOLVER), JSON.stringify(resolver));
  return dir;
}

describe("baseline figures", () => {
  it("reads four figures with count, total and source from the committed baseline files", async () => {
    const f = await loadBaselineFigures(dataDir());
    expect(f).toHaveLength(4);
    const reader = readJson(READER);
    const counts = reader.scans.sonnet_strip.counts;
    expect([f[0].count, f[0].total]).toEqual([counts.house_ok, counts.house_entries]);
    const sn = reader.households.sonnet.fields.surname_close;
    expect([f[1].count, f[1].total]).toEqual([sn.correct, sn.scored]);
    const rows = readJson(RESOLVER) as { id: string; hit?: boolean }[];
    for (const [i, p] of [[2, "man"], [3, "bos"]] as const) {
      const own = rows.filter((r) => r.id.startsWith(p));
      expect([f[i].count, f[i].total]).toEqual([own.filter((r) => r.hit === true).length, own.length]);
    }
    expect(f.map((x) => x.source)).toEqual([
      `tests/baselines/${READER}`,
      `tests/baselines/${READER}`,
      `tests/baselines/${RESOLVER}`,
      `tests/baselines/${RESOLVER}`,
    ]);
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
    ["no Manhattan records", (_r, x) => x.splice(0, x.length, ...x.filter((y: { id: string }) => !y.id.startsWith("man")))],
    ["no Boston records", (_r, x) => x.splice(0, x.length, ...x.filter((y: { id: string }) => !y.id.startsWith("bos")))],
  ])("fails when a figure is missing or invalid: %s", async (_name, edit) => {
    await expect(loadBaselineFigures(dataDir(edit))).rejects.toThrow(/baselines:/);
  });

  it("fails when a baseline file is missing, and when the resolver file is not a list", async () => {
    mkdirSync(TMP, { recursive: true });
    await expect(loadBaselineFigures(mkdtempSync(join(TMP, "how-it-works-empty-")))).rejects.toThrow(/cannot read/);
    expect(() => baselineFigures(readJson(READER), {})).toThrow(/not a list/);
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
    { label: "Surnames, close match", count: 6663, total: 9994, source: "tests/baselines/a.json" },
  ];
  const html = renderToStaticMarkup(<HowItWorksView figures={sentinel} />);
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const prose = html.replace(/<table[\s\S]*<\/table>/, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("shows each figure's count, total, share and source exactly as given", () => {
    expect(text).toContain("7771 of 8882");
    expect(text).toContain(sharePercent(sentinel[0]));
    expect(text).toContain("6663 of 9994");
    expect(text).toContain("tests/baselines/a.json");
  });

  it("types no number in the prose except the years 1950, 2024 and the 72-year rule", () => {
    const numbers = prose.match(/\d[\d.,]*/g) ?? [];
    expect(numbers.filter((n) => !["1950", "2024", "72"].includes(n))).toEqual([]);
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

  it("states the privacy rules and the removal scope", () => {
    expect(text).toContain("72-year rule");
    expect(text).toMatch(/Race is never read out, stored or shown as text/);
    expect(text).toMatch(/not stored with any person/);
    expect(html).toContain('href="/report"');
    expect(text).toContain("A removal hides the person on this site only. The original page image stays public at the U.S. National Archives.");
  });
});
