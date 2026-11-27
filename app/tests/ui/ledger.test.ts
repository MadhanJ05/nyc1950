// The ledger length caps over every Fixture_Scenario (nyc-map task 1.9). For each scenario that scans, the ledger
// states it goes through are built from its script (the scripted lookup and scan answers) or, without one, from the
// committed Page_Index the real lookup uses: the start before any scan response, every scan batch of every candidate
// ED up to the page cap, the end, and the same states with failed pages. Every state goes through the real
// `ledgerOf` and `ledgerLines`. No network, no model call.
//
// Validates: Requirements 4.4
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseScenarioFile, type Scenario, type ScenarioFile } from "../../src/lib/fixtures/scenarios";
import { DEFAULT_MAX_PAGES } from "../../src/lib/reader/config";
import { SCAN_BATCH } from "../../src/lib/reader/lookup";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import type { CoveredCity, EdProgress, LookupStarted, Progress } from "../../src/lib/reader/types";
import { LEDGER_DETAIL_MAX, LEDGER_PRIMARY_MAX, ledgerLines, ledgerOf, type LedgerTiming } from "../../src/lib/ui/ledger";

// The caps of Requirement 4.4, written out here as well so a change of the exported constants cannot pass silently.
const PRIMARY_CAP = 40;
const DETAIL_CAP = 48;

const file: ScenarioFile = (() => {
  const parsed = parseScenarioFile(JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", "ui", "scenarios.json"), "utf8")));
  if (parsed === null) throw new Error("scenarios.json is not valid");
  return parsed;
})();
const pageIndex: PageIndex = parsePageIndex(readFileSync(join(process.cwd(), "data", "page_index.json"), "utf8"));

const cityOf = (ed: string): CoveredCity => (ed.startsWith("15-") ? "boston" : "manhattan");
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The LookupStarted of a scenario, or null when its lookup does not start a scan. */
function startedOf(s: Scenario): LookupStarted | null {
  if (s.eds.length === 0) return null;
  const step = s.script?.lookup;
  if (step !== undefined) {
    if (step.status !== 200 || !Array.isArray(step.body.eds)) return null;
    const eds = step.body.eds as LookupStarted["eds"];
    return {
      lookup_id: `scripted-${s.id}`,
      total_pages: typeof step.body.total_pages === "number" ? step.body.total_pages : eds.reduce((n, e) => n + e.page_count, 0),
      page_cap: typeof step.body.page_cap === "number" ? step.body.page_cap : DEFAULT_MAX_PAGES,
      eds,
      next: (step.body.next as LookupStarted["next"]) ?? null,
    };
  }
  const eds = s.eds.map((ed) => {
    const pages = pageIndex.pages(cityOf(ed), ed).map((p) => p.file);
    return { ed, page_count: pages.length, pages };
  });
  const total = eds.reduce((n, e) => n + e.page_count, 0);
  return { lookup_id: `fixture-${s.id}`, total_pages: total, page_cap: DEFAULT_MAX_PAGES, eds, next: null };
}

const fails = (ed: string, k: number): EdProgress["failed"] =>
  Array.from({ length: k }, (_, i) => ({ file: `${ed}-${i}.jpg`, status: "fetch_failed" as const }));

/** Simulated Progress answers: each ED in order, batch by batch up to the page cap, then the same with failed pages. */
function simulatedProgress(started: LookupStarted): Progress[] {
  const limit = Math.min(started.total_pages, started.page_cap);
  const out: Progress[] = [];
  let before = 0;
  started.eds.forEach((cur, i) => {
    const counts: number[] = [];
    for (let k = SCAN_BATCH; k < cur.page_count; k += SCAN_BATCH) counts.push(k);
    counts.push(cur.page_count);
    for (const k of counts) {
      const scanned = Math.min(k, Math.max(0, limit - before));
      for (const failed of [0, 1, Math.min(scanned, SCAN_BATCH), scanned]) {
        const eds: EdProgress[] = started.eds.map((e, j) => {
          if (j < i) return { ed: e.ed, page_total: e.page_count, scanned: e.page_count, complete: true, failed: [] };
          if (j > i) return { ed: e.ed, page_total: e.page_count, scanned: 0, complete: false, failed: [] };
          return { ed: e.ed, page_total: e.page_count, scanned: scanned - failed, complete: scanned === e.page_count, failed: fails(e.ed, failed) };
        });
        out.push({ eds, matches_found: 0, current_ed: cur.ed, finished: false });
      }
    }
    before += cur.page_count;
  });
  return out;
}

/** The scripted scan answers of a scenario, when it has them. */
function scriptedProgress(s: Scenario): Progress[] {
  return (s.script?.scan ?? []).flatMap((step) => (step.status === 200 && isRecord(step.body.progress) ? [step.body.progress as unknown as Progress] : []));
}

interface Checked {
  id: string;
  primary: string;
  detail: string | null;
}

/** Every ledger line pair a scenario shows while scanning. */
function ledgersOf(s: Scenario): Checked[] {
  const started = startedOf(s);
  if (started === null) return [];
  const out: Checked[] = [];
  const push = (progress: Progress | null, ed: string, timing: LedgerTiming): void => {
    const l = ledgerLines(ledgerOf(started, progress, ed, ["E. 7th", "1st Ave.", "E. 8th", "2nd Ave."], "Somewhere", timing));
    out.push({ id: s.id, ...l });
  };
  const none: LedgerTiming = { firstScanSentAt: null, lastScanAt: null };
  // Start: no scan response yet, one ledger per candidate ED.
  for (const e of started.eds) push(null, e.ed, none);
  const states = [...scriptedProgress(s), ...simulatedProgress(started)];
  for (const p of states) {
    const ed = p.current_ed ?? p.eds[p.eds.length - 1]!.ed;
    const read = p.eds.reduce((n, e) => n + e.scanned, 0);
    // Without a measured duration, then with a fast and a slow measured pace (9 s and 90 s a page).
    push(p, ed, none);
    for (const perPage of [9_000, 90_000]) push(p, ed, { firstScanSentAt: 0, lastScanAt: Math.max(1, read) * perPage });
  }
  return out;
}

describe("the ledger length caps over every Fixture_Scenario (Req 4.4)", () => {
  it("the exported caps are 40 and 48", () => {
    expect(LEDGER_PRIMARY_MAX).toBe(PRIMARY_CAP);
    expect(LEDGER_DETAIL_MAX).toBe(DETAIL_CAP);
  });

  it("every primary line is at most 40 characters and every detail line at most 48", () => {
    const scanning = file.scenarios.filter((s) => startedOf(s) !== null);
    // Not vacuous: the scenarios that scan include one ED, several EDs, scripted and Page_Index lookups.
    expect(scanning.length).toBeGreaterThanOrEqual(10);
    const all: Checked[] = [];
    for (const s of scanning) {
      const ledgers = ledgersOf(s);
      expect(ledgers.length, s.id).toBeGreaterThan(0);
      all.push(...ledgers);
    }
    const tooLong = all.filter((c) => c.primary.length > PRIMARY_CAP || (c.detail?.length ?? 0) > DETAIL_CAP);
    expect(tooLong).toEqual([]);
    // The states reached the detail parts: several-ED counts, estimates and failed pages all appeared.
    expect(all.some((c) => / of \d+ districts$/.test(c.primary))).toBe(true);
    expect(all.some((c) => c.detail?.includes("left") === true)).toBe(true);
    expect(all.some((c) => c.detail?.includes("couldn't be read") === true)).toBe(true);
  });
});

describe("the first sheet (nyc-map tasks 8.4, 8.5; Req 4.4, 4.6)", () => {
  it("counts the sheets until one is finished, then reads sheet k of n, and never sheet 0", async () => {
    const { PROGRESS_TEXT } = await import("@/lib/ui/messages");
    expect(PROGRESS_TEXT.scanning("31-533", 0, 34)).toBe("District 31-533 · 34 sheets");
    expect(PROGRESS_TEXT.scanning("31-533", 1, 34)).toBe("District 31-533 · sheet 1 of 34");
    expect(PROGRESS_TEXT.scanning("31-533", 0, 1)).toBe("District 31-533 · 1 sheet");
    for (let k = 0; k <= 40; k++) expect(PROGRESS_TEXT.scanning("31-533", k, 40)).not.toContain("sheet 0");
  });
});
