// The 43-page cost scenario (page-reader task 8.3; Requirements 11.8, 18.10, 18.17).
//
// One cold Lookup over 2 candidate EDs with 43 uncached Pages and 2 Matched_Pages, driven through the real
// request handlers (handleLookup, handleScan, handleRead) and the real cost guard (`createCostGuard`) with
// MemoryKv, a mock ModelClient, a mock S3 fetcher and a fake clock. The mock model reports the measured
// token counts: scan 2,700 in / 900 out, read 5,550 in / 2,000 out, plus one header call per Matched_Page at
// the ESTIMATED 1,600 in / 80 out (not measured; the owner's live smoke lookup gives the first real numbers).
//
// The assertions read the Spend_Ledger (`rd:v1:spend:<UTC day>`) after settlement. Nothing here calls the
// network or the Claude API; the money guard (tests/setup/noAnthropic.ts) stays active.
//
// Expected, in micro-dollars (1 micro-dollar = $0.000001):
//   43 scans   x    745 = 32,035   (Haiku: 2,950 x 0.10 + 900 x 0.50 per MTok; 2,700 measured + 250 Street_Crop)
//    2 reads   x 31,100 = 62,200   (Sonnet: 5,550 x 2.00 + 2,000 x 10.00 per MTok)
//    2 headers x    200 =    400   (Haiku: 1,600 x 0.10 + 80 x 0.50 per MTok)
//   total                = 94,635   ($0.094635), ceiling 150,000 ($0.15).
//
// The 150,000 ceiling is the owner's number. This file only checks the ledger against it.
import { describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { costMicro, createCostGuard, parseLimits, readSpend, spendKey } from "../../src/lib/reader/cost";
import { handleLookup, handleRead, handleScan, type ReaderDeps } from "../../src/lib/reader/handlers";
import { BOX_HEADER, BOX_STRIP, BOX_TOP, cropBox } from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { readCounters } from "../../src/lib/reader/lookup";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { HEADER_MODEL, HEADER_PROMPT, READ_MODEL, SCAN_MODEL } from "../../src/lib/reader/prompts";
import type { LookupResult, LookupStarted, PersonRecord, ReadResponse, ScanEntry, ScanResponse } from "../../src/lib/reader/types";
import {
  FakeClock,
  PAGE_H,
  createMockFetch,
  createMockModel,
  entry,
  headerText,
  readText,
  scanText,
  smallPageJpeg,
  type ModelStep,
} from "./helpers/mocks";

// ---------- the numbers under test ----------

/** The owner's ceiling (Req 11.8, 18.17). Not changed here; the owner re-checks it with header calls in. */
const CEILING_MICRO = 150_000;

// Measured 2,700 in / 900 out on the Address_Crop, plus about 250 tokens for the Street_Crop (Req 4.10).
const SCAN_USAGE = { input: 2950, output: 900 } as const;
const READ_USAGE = { input: 5550, output: 2000 } as const; // measured
const HEADER_USAGE = { input: 1600, output: 80 } as const; // estimated, not measured

const SCANS = 43;
const READS = 2;
const HEADERS = 2;

const SCAN_TOTAL = 32_035;
const READ_TOTAL = 62_200;
const HEADER_TOTAL = 400;
const GRAND_TOTAL = 94_635;

// ---------- the synthetic world ----------

const ED1 = "31-1450"; // 25 sheets, no match
const ED2 = "31-1452"; // 18 sheets, 2 matches: an original sheet and a callback sheet
const SHEETS: Record<string, number> = { [ED1]: 25, [ED2]: 18 };
const ORIGINAL_SHEET = 3;
const CALLBACK_SHEET = 18;

const fileOf = (ed: string, n: number): string => `${ed}-${String(n).padStart(4, "0")}.jpg`;

function makeIndex(): PageIndex {
  const manhattan: Record<string, unknown> = {};
  for (const [ed, sheets] of Object.entries(SHEETS)) {
    const files = Array.from({ length: sheets + 1 }, (_, i) => fileOf(ed, i)); // files[0] is the cover sheet
    manhattan[ed] = [{ folder: `1950census/${ed}`, prefix: "", files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
}

/** Page width by sheet, so the mock model can tell which sheet a crop came from (heights are all PAGE_H). */
const widthOf = (ed: string, n: number): number => (ed === ED1 ? 300 : 1000) + 25 * n;

const scanEntriesOf = (ed: string, n: number): ScanEntry[] => {
  if (ed === ED2 && n === ORIGINAL_SHEET) return [entry(5, "145"), entry(8, "147")];
  if (ed === ED2 && n === CALLBACK_SHEET) return [entry(1, "300"), entry(2, "145"), entry(3, "147")];
  return [entry(1, ed === ED1 ? "200" : "500")];
};

const personsOf = (ed: string, n: number): Partial<PersonRecord>[] => {
  if (ed === ED2 && n === ORIGINAL_SHEET) {
    return [
      { line: 5, surname: "Quigley", given_name: "Richard", relationship: "Head" },
      { line: 6, surname: "", surname_from_ditto: true, given_name: "Mary", relationship: "Wife", sex: "F", age_as_written: "39" },
    ];
  }
  if (ed === ED2 && n === CALLBACK_SHEET) {
    return [{ line: 2, surname: "Dolan", given_name: "Agnes", relationship: "Head", sex: "F", age_as_written: "62" }];
  }
  return [];
};

// ---------- the rig: real handlers, real guard, mock model and fetcher ----------

type Kind = "scan" | "read" | "header";

interface ModelCallRecord {
  kind: Kind;
  model: string;
  ed: string;
  n: number;
  usage: { input: number; output: number };
}

const START = Date.UTC(2026, 10, 20, 12, 0, 0); // 20 Nov 2026, noon UTC: every call of the scenario is on this day
const DAY_KEY = "rd:v1:spend:2026-11-20";

async function makeRig() {
  const clock = new FakeClock(START);
  const kv = new MemoryKv(clock.now);
  const index = makeIndex();

  const images = new Map<string, Uint8Array>();
  const scanBySize = new Map<string, { ed: string; n: number }>();
  const readBySize = new Map<string, { ed: string; n: number }>();
  const headerBySize = new Map<string, { ed: string; n: number }>();
  for (const [ed, sheets] of Object.entries(SHEETS)) {
    for (let n = 1; n <= sheets; n++) {
      const w = widthOf(ed, n);
      images.set(fileOf(ed, n), await smallPageJpeg(w, PAGE_H));
      for (const [table, box] of [
        [scanBySize, BOX_STRIP],
        [readBySize, BOX_TOP],
        [headerBySize, BOX_HEADER],
      ] as const) {
        const c = cropBox(w, PAGE_H, box);
        table.set(`${c.width}x${c.height}`, { ed, n });
      }
    }
  }
  const total = SCANS; // 25 + 18
  expect(scanBySize.size).toBe(total); // the fixture must identify every sheet from its crop size
  expect(readBySize.size).toBe(total);
  expect(headerBySize.size).toBe(total);

  const recorded: ModelCallRecord[] = [];
  const unknown: string[] = [];
  const fetcher = createMockFetch(clock, new Uint8Array(), (_i, url) => {
    const file = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return { latencyMs: 20, body: images.get(file) ?? new Uint8Array([1, 2, 3]) };
  });
  const model = createMockModel(clock, (_i, req, img): ModelStep => {
    const kind: Kind = req.prompt === HEADER_PROMPT ? "header" : req.model === READ_MODEL ? "read" : "scan";
    const table = kind === "header" ? headerBySize : kind === "read" ? readBySize : scanBySize;
    const sheet = table.get(`${img.width}x${img.height}`);
    if (sheet === undefined) {
      unknown.push(`${kind} ${img.width}x${img.height}`);
      return { error: "api" };
    }
    const usage = kind === "header" ? HEADER_USAGE : kind === "read" ? READ_USAGE : SCAN_USAGE;
    recorded.push({ kind, model: req.model, ed: sheet.ed, n: sheet.n, usage });
    const text =
      kind === "header"
        ? headerText({ date_started: `April ${sheet.n}`, sheet_number: String(sheet.n), enumerator_name: "Evelyn Quinn" })
        : kind === "read"
          ? readText(personsOf(sheet.ed, sheet.n))
          : scanText(scanEntriesOf(sheet.ed, sheet.n));
    return { latencyMs: kind === "read" ? 400 : 100, text, usage };
  });

  // The real guard with the default Lookup_Caps (100 pages, 120 calls) and a Daily_Budget of $5, far above the
  // scenario, so only the cost of the scenario is measured, not a refusal.
  const limits = parseLimits({ dailyBudgetUsd: "5" });
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => new Set<string>(),
    cache: createReaderCache(kv, { event: () => undefined }),
    store: kv,
    model,
    createGuard: (lookupId) => createCostGuard({ store: kv, lookupId, limits, now: clock.now }),
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: () => undefined },
  };
  return { clock, kv, index, deps, fetcher, model, recorded, unknown, limits };
}

type Rig = Awaited<ReturnType<typeof makeRig>>;

const post = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

interface Run {
  started: LookupStarted;
  scans: ScanResponse[];
  reads: ReadResponse[];
  result: LookupResult;
  trace: string[];
  /** Spend_Ledger after the last scan request, before any household read. */
  ledgerAfterScans: number;
  /** Spend_Ledger after the last read request. */
  ledgerAfterReads: number;
}

/** The client of the design: lookup, scan batches until finished, then reads of the read plan, 4 at a time. */
async function runClient(r: Rig): Promise<Run> {
  const trace: string[] = [];
  const startRes = await handleLookup(
    post({ house_number: "145", street: "West 61st Street", city: "manhattan", eds: [ED1, ED2] }),
    r.deps,
  );
  expect(startRes.status).toBe(200);
  trace.push("lookup");
  const started = (await startRes.json()) as LookupStarted;

  const scans: ScanResponse[] = [];
  let next = started.next;
  for (let i = 0; next !== null; i++) {
    expect(i).toBeLessThan(10);
    const res = await handleScan(post({ lookup_id: started.lookup_id, pages: next.pages }), r.deps);
    expect(res.status).toBe(200);
    trace.push(`scan(${next.pages.length})`);
    const body = (await res.json()) as ScanResponse;
    scans.push(body);
    next = body.next;
  }
  const last = scans[scans.length - 1];
  expect(last.progress.finished).toBe(true);
  const ledgerAfterScans = await readSpend(r.kv, r.clock.now());

  const reads: ReadResponse[] = [];
  let result = last.result as LookupResult;
  let remaining = last.read_plan ?? [];
  for (let i = 0; remaining.length > 0; i++) {
    expect(i).toBeLessThan(10);
    const batch = remaining.slice(0, 4);
    const res = await handleRead(post({ lookup_id: started.lookup_id, pages: batch }), r.deps);
    expect(res.status).toBe(200);
    trace.push(`read(${batch.length})`);
    const body = (await res.json()) as ReadResponse;
    reads.push(body);
    result = body.result;
    remaining = body.remaining;
  }
  const ledgerAfterReads = await readSpend(r.kv, r.clock.now());
  return { started, scans, reads, result, trace, ledgerAfterScans, ledgerAfterReads };
}

const count = (r: Rig, kind: Kind): number => r.recorded.filter((c) => c.kind === kind).length;
const sumCost = (r: Rig, kind: Kind): number =>
  r.recorded
    .filter((c) => c.kind === kind)
    .reduce((s, c) => s + costMicro(c.model, c.usage.input, c.usage.output), 0);

// ---------- tests ----------

describe("43-page cost scenario (Requirements 11.8, 18.10, 18.17)", () => {
  it("prices one call of each kind at the mock token counts", () => {
    expect(costMicro(SCAN_MODEL, SCAN_USAGE.input, SCAN_USAGE.output)).toBe(745);
    expect(costMicro(READ_MODEL, READ_USAGE.input, READ_USAGE.output)).toBe(31_100);
    expect(costMicro(HEADER_MODEL, HEADER_USAGE.input, HEADER_USAGE.output)).toBe(200);
    expect(SCANS * 745).toBe(SCAN_TOTAL);
    expect(READS * 31_100).toBe(READ_TOTAL);
    expect(HEADERS * 200).toBe(HEADER_TOTAL);
    expect(SCAN_TOTAL + READ_TOTAL + HEADER_TOTAL).toBe(GRAND_TOTAL);
  });

  it("runs 43 scans, 2 reads and 2 headers through the real flow and books 94,635 micro-dollars, at most 150,000", async () => {
    const r = await makeRig();
    const run = await runClient(r);

    // The flow: ED 31-1450 (25 sheets, no match) in batches of 16 + 9, then ED 31-1452 (18 sheets) in 16 + 2, then 2 reads.
    expect(run.trace).toEqual(["lookup", "scan(16)", "scan(9)", "scan(16)", "scan(2)", "read(2)"]);
    expect(run.started.eds.map((e) => [e.ed, e.page_count])).toEqual([
      [ED1, 25],
      [ED2, 18],
    ]);
    expect(r.unknown).toEqual([]);

    // The outcome is real: both matched lines (original and callback sheet) are read, each with its header.
    expect(run.result.outcome).toBe("found");
    const segments = run.result.matches.flatMap((m) => m.segments);
    expect(segments.map((s) => [s.file, s.status, s.header !== null])).toEqual([
      [fileOf(ED2, ORIGINAL_SHEET), "read", true],
      [fileOf(ED2, CALLBACK_SHEET), "read", true],
    ]);
    expect(segments.flatMap((s) => s.persons)).toHaveLength(3);

    // Call counts of the mock model (the header model is the scan model: told apart by prompt).
    expect(r.model.calls).toHaveLength(SCANS + READS + HEADERS);
    expect(count(r, "scan")).toBe(43);
    expect(count(r, "read")).toBe(2);
    expect(count(r, "header")).toBe(2);
    expect(r.model.calls.filter((c) => c.prompt === HEADER_PROMPT)).toHaveLength(2);
    expect(r.model.calls.filter((c) => c.model === READ_MODEL)).toHaveLength(2);
    expect(r.model.calls.filter((c) => c.model === SCAN_MODEL && c.prompt !== HEADER_PROMPT)).toHaveLength(43);
    // Every scanned sheet exactly once, 43 distinct (ED, sheet) pairs.
    expect(new Set(r.recorded.filter((c) => c.kind === "scan").map((c) => `${c.ed}:${c.n}`)).size).toBe(43);
    // Headers and reads only for the 2 matched sheets of ED 31-1452.
    expect(
      r.recorded
        .filter((c) => c.kind !== "scan")
        .map((c) => `${c.kind}:${c.ed}:${c.n}`)
        .sort(),
    ).toEqual(
      [ORIGINAL_SHEET, CALLBACK_SHEET]
        .flatMap((n) => [`read:${ED2}:${n}`, `header:${ED2}:${n}`])
        .sort(),
    );

    // Breakdown by kind, from the recorded calls priced by the Price_Table, then the whole ledger.
    expect(sumCost(r, "scan")).toBe(SCAN_TOTAL);
    expect(sumCost(r, "read")).toBe(READ_TOTAL);
    expect(sumCost(r, "header")).toBe(HEADER_TOTAL);

    // The Spend_Ledger of the UTC day holds the settled total: no worst-case reservation is left booked.
    expect(spendKey(r.clock.now())).toBe(DAY_KEY);
    expect(r.clock.now()).toBeLessThan(Date.UTC(2026, 10, 21)); // the whole scenario ran on one UTC day
    const raw = await r.kv.get(DAY_KEY);
    expect(raw).toBe(String(GRAND_TOTAL));
    expect(await readSpend(r.kv, r.clock.now())).toBe(GRAND_TOTAL);
    expect(run.ledgerAfterScans).toBe(SCAN_TOTAL);
    expect(run.ledgerAfterReads).toBe(GRAND_TOTAL);
    expect(run.ledgerAfterReads - run.ledgerAfterScans).toBe(READ_TOTAL + HEADER_TOTAL);

    // The ceiling of Requirements 11.8 and 18.17 ($0.15), and the margin that is left.
    expect(GRAND_TOTAL).toBeLessThanOrEqual(CEILING_MICRO);
    expect(CEILING_MICRO - GRAND_TOTAL).toBe(55_365);

    // The Lookup_Caps counted the work: 43 pages needed a scan; 47 calls (43 + 2 reads + 2 headers), header
    // calls count a call and never a page (Req 18.10). Both stay under the defaults (100 pages, 120 calls).
    const counters = await readCounters(r.kv, run.started.lookup_id);
    expect(counters.pages).toBe(43);
    expect(counters.calls).toBe(47);
    expect(counters.calls).toBeLessThanOrEqual(r.limits.maxCalls);
    expect(counters.pages).toBeLessThanOrEqual(r.limits.maxPages);
  });

  it("books nothing for a repeat of the same Lookup_Request: 0 model calls and an unchanged ledger", async () => {
    const r = await makeRig();
    await runClient(r);
    const calls = r.model.calls.length;
    const fetches = r.fetcher.calls;
    expect(await r.kv.get(DAY_KEY)).toBe(String(GRAND_TOTAL));

    const again = await runClient(r);
    expect(again.result.outcome).toBe("found");
    expect(r.model.calls).toHaveLength(calls);
    expect(r.fetcher.calls).toBe(fetches);
    expect(await r.kv.get(DAY_KEY)).toBe(String(GRAND_TOTAL));
  });
});
