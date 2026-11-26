#!/usr/bin/env node
// Lighthouse_Check (experience spec, Req 27.3, 27.4).
// Runs Lighthouse (default mobile emulation, simulated throttling) on Home and on the `found` Record_Page against a
// running production server in Fixture_Mode (world `main`, port 3101 by default). Chrome is Playwright's Chromium.
// Usage: node scripts/lighthouse-check.mjs [baseUrl]      (or LIGHTHOUSE_BASE_URL=...)
// Fails (exit 1) per the THRESHOLDS table (Home: all 100, LCP < 1.2 s, CLS exactly 0; Record, a Server_Rendered_Record: performance >= 94, the others >= 95, simulated LCP < 3.2 s, CLS exactly 0; the Map_Exhibition: performance >= 90, the others >= 95, CLS exactly 0). Exit 2: the run itself failed.
// nyc-map task 17.4 (Req 29.8 to 29.11): the three Map_Lighthouse_Pages; Home keeps its stricter experience floors,
// which pass (Req 29.8's floor of 98 and 1.8 s is the most it may fall to). Each page also prints its Total Blocking
// Time and the main-thread time of the Map_Chunk files (Lighthouse's bootup-time audit, by URL).
// Local only: nothing here calls an external service. Reports (JSON and HTML) go to tests/results/tmp/lighthouse/.
// Prints only the four scores, LCP, CLS, TBT, the Map_Chunk time and pass/fail per page, never a report.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import * as chromeLauncher from "chrome-launcher";
import lighthouse from "lighthouse";

export const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];
/** Thresholds per page (Req 27.3, 27.4). A score must be >= its minimum; LCP must be < maxLcpMs; CLS < maxCls.
 *  Record: the cached `found` Record_Page, loaded directly, is a Server_Rendered_Record (Req 33), so its LCP element no
 *  longer waits for the resolve/lookup/scan/read chain. The LCP element is the header crop, the same JPEG the reader read
 *  (kept as it is: evidence). The 3.2 s is Lighthouse's simulated slow-4G figure; the observed LCP is about 0.1 s. */
export const THRESHOLDS = {
  home: { minScores: { performance: 100, accessibility: 100, "best-practices": 100, seo: 100 }, maxLcpMs: 1200, maxCls: 0.05, exactCls: 0 },
  record: { minScores: { performance: 94, accessibility: 95, "best-practices": 95, seo: 95 }, maxLcpMs: 3200, maxCls: 0.05, exactCls: 0 },
  exhibition: { minScores: { performance: 90, accessibility: 95, "best-practices": 95, seo: 95 }, maxCls: 0.05, exactCls: 0 },
};
export const PAGES = [
  { name: "home", route: "/" },
  { name: "record", route: "/record/manhattan/74-E-7th-St" },
  { name: "exhibition", route: "/erased/san-juan-hill" },
];
const DEFAULT_BASE_URL = "http://localhost:3101";

/** Pure verdict for one page: the list of failed measures (empty means pass). Scores are 0..1 as Lighthouse gives them.
 *  `page` is a key of THRESHOLDS ("home" or "record"). */
export function verdict({ page = "home", scores, lcpMs, cls }) {
  const t = THRESHOLDS[page];
  if (!t) throw new Error(`unknown page "${page}"`);
  const failures = [];
  for (const id of CATEGORIES) {
    const min = t.minScores[id];
    const pct = scores[id] == null ? null : Math.round(scores[id] * 100);
    if (pct == null || pct < min) failures.push(`${id} ${pct ?? "n/a"} < ${min}`);
  }
  const maxLcpS = t.maxLcpMs === undefined ? "" : (t.maxLcpMs / 1000).toFixed(1);
  if (t.exactCls !== undefined && cls != null && cls !== t.exactCls) failures.push(`CLS ${cls} != ${t.exactCls}`);
  if (t.maxLcpMs !== undefined && (lcpMs == null || lcpMs >= t.maxLcpMs))
    failures.push(`LCP ${lcpMs == null ? "n/a" : (lcpMs / 1000).toFixed(2) + " s"} >= ${maxLcpS} s`);
  if (cls == null || cls >= t.maxCls) failures.push(`CLS ${cls == null ? "n/a" : cls.toFixed(3)} >= ${t.maxCls}`);
  return failures;
}

export function describeThresholds(page) {
  const t = THRESHOLDS[page];
  const { performance: perf, ...rest } = t.minScores;
  const others = [...new Set(Object.values(rest))].join("/");
  const lcp = t.maxLcpMs === undefined ? "" : ` LCP<${(t.maxLcpMs / 1000).toFixed(1)}s`;
  return `perf>=${perf} other>=${others}${lcp} CLS${t.exactCls !== undefined ? `==${t.exactCls}` : `<${t.maxCls}`}`;
}

/** The main-thread ms of the Map_Chunk files on a page, from the bootup-time audit (Req 29.11); 0 when none ran. */
export function mapChunkMs(lhr, files) {
  const items = lhr.audits["bootup-time"]?.details?.items ?? [];
  const names = files.map((f) => f.split("/").pop());
  return items.filter((i) => names.some((n) => typeof i.url === "string" && i.url.endsWith(n))).reduce((ms, i) => ms + (i.total ?? 0), 0);
}

async function main() {
  const base = (process.argv[2] || process.env.LIGHTHOUSE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const outDir = path.join(repo, "tests", "results", "tmp", "lighthouse");
  mkdirSync(outDir, { recursive: true });

  const chrome = await chromeLauncher.launch({
    chromePath: chromium.executablePath(),
    chromeFlags: [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--no-first-run",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--metrics-recording-only",
      "--disable-features=OptimizationHints,Translate,MediaRouter",
    ],
  });

  // The Map_Chunk files of this build, as the Budget_Check finds them (the "po-map-island" dynamic-import entry).
  let mapFiles = [];
  try {
    const { loadableEntries, mapIslandFiles, readLoadableManifests } = await import("./budget-check.mjs");
    const { readFileSync } = await import("node:fs");
    const build = path.join(repo, "app", ".next");
    const island = mapIslandFiles(loadableEntries(readLoadableManifests(build)), (f) => readFileSync(path.join(build, f), "utf8"));
    mapFiles = island ? island.js : [];
  } catch {
    mapFiles = [];
  }

  let failed = false;
  try {
    for (const { name, route } of PAGES) {
      const result = await lighthouse(
        base + route,
        { port: chrome.port, output: ["json", "html"], logLevel: "silent", onlyCategories: CATEGORIES },
        undefined, // default config: mobile form factor, simulated throttling
      );
      if (!result) throw new Error(`no Lighthouse result for ${route}`);
      const [json, html] = result.report;
      writeFileSync(path.join(outDir, `${name}.json`), json);
      writeFileSync(path.join(outDir, `${name}.html`), html);

      const lhr = result.lhr;
      if (lhr.runtimeError) throw new Error(`${route}: ${lhr.runtimeError.code}`);
      const scores = Object.fromEntries(CATEGORIES.map((id) => [id, lhr.categories[id]?.score ?? null]));
      const lcpMs = lhr.audits["largest-contentful-paint"]?.numericValue ?? null;
      const cls = lhr.audits["cumulative-layout-shift"]?.numericValue ?? null;
      const tbt = lhr.audits["total-blocking-time"]?.numericValue ?? null;
      const mapMs = mapChunkMs(lhr, mapFiles);
      const failures = verdict({ page: name, scores, lcpMs, cls });
      if (failures.length) failed = true;
      const pct = (id) => (scores[id] == null ? "n/a" : Math.round(scores[id] * 100));
      console.log(
        `${route}  perf ${pct("performance")}  a11y ${pct("accessibility")}  bp ${pct("best-practices")}  seo ${pct("seo")}` +
          `  LCP ${lcpMs == null ? "n/a" : (lcpMs / 1000).toFixed(2) + " s"}  CLS ${cls == null ? "n/a" : cls.toFixed(3)}` +
          `  TBT ${tbt == null ? "n/a" : Math.round(tbt) + " ms"}  Map_Chunk ${Math.round(mapMs)} ms  ` +
          `[${describeThresholds(name)}]  ` +
          (failures.length ? `FAIL (${failures.join("; ")})` : "PASS"),
      );
    }
  } finally {
    await chrome.kill();
  }
  console.log(failed ? "lighthouse-check: FAIL" : "lighthouse-check: PASS");
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`lighthouse-check: could not run: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  });
}
