// Tests for lookup orchestration and outcomes (page-reader task 5.7): the Lookup store, progress, the outcome
// rules and their messages, the read plan and result assembly. Mocks and fixtures only: no network, no model.
import { describe, expect, it } from "vitest";
import { createReaderCache, type PageRef } from "../../src/lib/reader/cache";
import { REPORT_LINK } from "../../src/lib/reader/config";
import { validEvidence } from "../../src/lib/reader/evidence";
import { GEOMETRY_VERSION } from "../../src/lib/reader/lineGeometry";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import {
  LOOKUP_TTL_SEC,
  MAX_READ_PLAN_PAGES,
  OUTCOME_MESSAGES,
  SCAN_BATCH,
  assembleResult,
  buildResult,
  isLookupId,
  loadLookup,
  loadLookupInputs,
  lookupCountersKey,
  lookupKey,
  markStop,
  outcome,
  parseCounters,
  progress,
  randomLookupId,
  readCounters,
  readPlan,
  startLookup,
  stopFromCounters,
  stopNotice,
  type PageRead,
} from "../../src/lib/reader/lookup";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { createAttemptLedger, lookupAttemptsKey } from "../../src/lib/reader/pageOps";
import type { LineMatch, LookupRequest, PageScan, ScanEntry } from "../../src/lib/reader/types";
import { FakeClock, entry, fullPerson } from "./helpers/mocks";

// ---------- fixtures ----------

const ED1 = "31-1450";
const ED2 = "31-1451";

/** Page_Index text for Manhattan EDs: each ED has a cover sheet and `n` Pages (image index 1..n). */
function makeIndex(spec: Record<string, number>): PageIndex {
  const manhattan: Record<string, unknown> = {};
  for (const [ed, n] of Object.entries(spec)) {
    const files = Array.from({ length: n + 1 }, (_, i) => `${String(i + 1).padStart(4, "0")}.jpg`);
    manhattan[ed] = [{ folder: `1950census/${ed}`, prefix: `${ed}-`, files }];
  }
  return parsePageIndex(JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan } }));
}

const REQUEST: LookupRequest = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED1, ED2] };
const NOT_FOUND_PHRASE = "read all";

interface Rig {
  clock: FakeClock;
  kv: MemoryKv;
  cache: ReturnType<typeof createReaderCache>;
  index: PageIndex;
  id: string;
  record: Awaited<ReturnType<typeof startLookup>>["record"];
  started: Awaited<ReturnType<typeof startLookup>>["started"];
  ref: (ed: string, n: number) => PageRef;
  scan: (ed: string, n: number, entries: ScanEntry[]) => Promise<void>;
  deps: { cache: Rig["cache"]; store: MemoryKv; pageIndex: PageIndex };
}

async function rig(spec: Record<string, number> = { [ED1]: 4, [ED2]: 2 }, request: LookupRequest = REQUEST): Promise<Rig> {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const index = makeIndex(spec);
  const { record, started } = await startLookup(request, { store: kv, pageIndex: index, now: clock.now });
  const ref = (ed: string, n: number): PageRef => ({ ed, file: index.pages("manhattan", ed)[n - 1].file });
  return {
    clock,
    kv,
    cache,
    index,
    id: record.id,
    record,
    started,
    ref,
    scan: (ed, n, entries) => cache.putScan(ref(ed, n), { v: 1, entries } satisfies PageScan),
    deps: { cache, store: kv, pageIndex: index },
  };
}

/** Page with the requested address on lines 1-2 (house 145 written on line 1, 147 on line 3). */
const hitEntries = (): ScanEntry[] => [entry(1, "145"), entry(3, "147")];
const missEntries = (): ScanEntry[] => [entry(1, "200")];

async function failPage(r: Rig, ed: string, n: number, kind: "f" | "s" | "r") {
  await createAttemptLedger(r.kv, r.id).fail(kind, r.ref(ed, n).file, true);
}

// ---------- Lookup store ----------

describe("Lookup store", () => {
  it("issues a 22-character base64url id and stores the record under rd:v1:lk:<id> for 24 h", async () => {
    const r = await rig();
    expect(r.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(isLookupId(r.id)).toBe(true);
    expect(lookupKey(r.id)).toBe(`rd:v1:lk:${r.id}`);
    expect(lookupCountersKey(r.id)).toBe(`rd:v1:lk:${r.id}:n`);
    expect(lookupAttemptsKey(r.id)).toBe(`rd:v1:lk:${r.id}:att`);
    expect(await loadLookup(r.kv, r.id)).toEqual(r.record);
    r.clock.advance(LOOKUP_TTL_SEC * 1000 - 1);
    expect(await loadLookup(r.kv, r.id)).not.toBeNull();
    r.clock.advance(2);
    expect(await loadLookup(r.kv, r.id)).toBeNull();
  });

  it("draws 128 random bits per id", () => {
    const ids = new Set(Array.from({ length: 50 }, randomLookupId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("treats an unknown, malformed or damaged id as no Lookup", async () => {
    const r = await rig();
    expect(await loadLookup(r.kv, "A".repeat(22))).toBeNull();
    expect(await loadLookup(r.kv, "short")).toBeNull();
    expect(await loadLookup(r.kv, 42)).toBeNull();
    await r.kv.set(lookupKey(r.id), "{not json");
    expect(await loadLookup(r.kv, r.id)).toBeNull();
    await r.kv.set(lookupKey(r.id), JSON.stringify({ ...r.record, eds: "x" }));
    expect(await loadLookup(r.kv, r.id)).toBeNull();
  });

  it("returns the candidate EDs in request order with their Pages from image index 1, and the first scan batch", async () => {
    const r = await rig({ [ED2]: 2, [ED1]: 40 }, { ...REQUEST, eds: [ED1, ED2] });
    expect(r.started.lookup_id).toBe(r.id);
    expect(r.started.eds.map((e) => [e.ed, e.page_count])).toEqual([
      [ED1, 40],
      [ED2, 2],
    ]);
    expect(r.started.eds[0].pages[0]).toBe(`${ED1}-0002.jpg`); // image index 0 (cover) is never a Page
    expect(r.started.next).toEqual({ ed: ED1, pages: r.started.eds[0].pages.slice(0, SCAN_BATCH) });
    expect(r.started.next?.pages).toHaveLength(16);
  });

  it("makes no write other than the record", async () => {
    const r = await rig();
    expect(await r.kv.hgetall(lookupCountersKey(r.id))).toEqual({});
    expect(await r.kv.hgetall(lookupAttemptsKey(r.id))).toEqual({});
  });
});

describe("counters and stops", () => {
  it("parses missing, damaged and set values", () => {
    expect(parseCounters({})).toEqual({ pages: 0, calls: 0, budget_stop: false, cap_pages_stop: false, cap_calls_stop: false });
    expect(parseCounters({ pages: "3", calls: "x", budget_stop: "1" })).toMatchObject({ pages: 3, calls: 0, budget_stop: true });
  });

  it("markStop sets a sticky flag with a 24 h TTL; budget wins over caps", async () => {
    const r = await rig();
    await markStop(r.kv, r.id, "cap_calls");
    expect(stopFromCounters(await readCounters(r.kv, r.id))).toBe("cap_calls");
    await markStop(r.kv, r.id, "cap_pages");
    expect(stopFromCounters(await readCounters(r.kv, r.id))).toBe("cap_pages");
    await markStop(r.kv, r.id, "budget");
    await markStop(r.kv, r.id, "budget");
    expect(stopFromCounters(await readCounters(r.kv, r.id))).toBe("budget");
    r.clock.advance(LOOKUP_TTL_SEC * 1000 + 1);
    expect(stopFromCounters(await readCounters(r.kv, r.id))).toBeNull();
  });

  it("names each stop with a notice", () => {
    expect(stopNotice("budget")).toBe("budget_exhausted");
    expect(stopNotice("cap_pages")).toBe("cap_pages");
    expect(stopNotice("cap_calls")).toBe("cap_calls");
    expect(stopNotice("unavailable")).toBe("reader_unavailable");
    expect(stopNotice(null)).toBeNull();
  });
});

// ---------- progress ----------

describe("progress (ED order, early stop, next <= 16 pages)", () => {
  it("offers only the first ED until it is complete", async () => {
    const r = await rig();
    let p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.progress.current_ed).toBe(ED1);
    expect(p.next).toEqual({ ed: ED1, pages: r.started.eds[0].pages });
    expect(p.progress.finished).toBe(false);

    for (const n of [1, 2, 3]) await r.scan(ED1, n, missEntries());
    p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.next).toEqual({ ed: ED1, pages: [r.ref(ED1, 4).file] });
    expect(p.progress.eds[0]).toMatchObject({ ed: ED1, page_total: 4, scanned: 3, complete: false });
    expect(p.progress.eds[1]).toMatchObject({ ed: ED2, scanned: 0, complete: false });
  });

  it("moves to the next ED when the first is complete with no Line_Match", async () => {
    const r = await rig();
    for (const n of [1, 2, 3, 4]) await r.scan(ED1, n, missEntries());
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.progress.current_ed).toBe(ED2);
    expect(p.next?.ed).toBe(ED2);
    expect(p.progress.eds[0].complete).toBe(true);
    expect(p.progress.finished).toBe(false);
    expect(p.scope).toEqual([ED1, ED2]);
  });

  it("stops early: a complete ED with a Line_Match finishes the scan and later EDs are never offered", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.progress.finished).toBe(true);
    expect(p.next).toBeNull();
    expect(p.progress.current_ed).toBeNull();
    expect(p.progress.matches_found).toBe(1);
    expect(p.scope).toEqual([ED1]);
    expect(p.progress.eds[1]).toMatchObject({ ed: ED2, scanned: 0, complete: false });
  });

  it("does not finish on a partial ED even when it already shows a match", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.progress.finished).toBe(false);
    expect(p.progress.matches_found).toBe(1);
    expect(p.next?.pages).toHaveLength(3);
  });

  it("finishes when every ED is complete with no Line_Match", async () => {
    const r = await rig();
    for (const n of [1, 2, 3, 4]) await r.scan(ED1, n, missEntries());
    for (const n of [1, 2]) await r.scan(ED2, n, missEntries());
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.progress).toMatchObject({ finished: true, current_ed: null, matches_found: 0 });
    expect(p.next).toBeNull();
  });

  it("counts a page with 2 failed attempts as done, lists it, and does not report the ED incomplete", async () => {
    const r = await rig();
    await r.scan(ED1, 1, missEntries());
    await failPage(r, ED1, 2, "f");
    await failPage(r, ED1, 3, "s");
    await r.scan(ED1, 4, missEntries());
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.progress.eds[0].complete).toBe(true);
    expect(p.progress.eds[0].failed).toEqual([
      { file: r.ref(ED1, 2).file, status: "fetch_failed" },
      { file: r.ref(ED1, 3).file, status: "scan_failed" },
    ]);
    expect(p.progress.current_ed).toBe(ED2);
    // One failed attempt is not final.
    await createAttemptLedger(r.kv, r.id).fail("s", r.ref(ED2, 1).file);
    const q = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(q.next?.pages).toContain(r.ref(ED2, 1).file);
  });

  it("a stop in force finishes the scan with Pages left unscanned", async () => {
    const r = await rig();
    await r.scan(ED1, 1, missEntries());
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps), undefined, { stop: "cap_pages" });
    expect(p.progress.finished).toBe(true);
    expect(p.next).toBeNull();
    expect(p.stop).toBe("cap_pages");
    expect(p.unchecked.map((u) => u.status)).toEqual(["unscanned", "unscanned", "unscanned"]);
  });

  it("reads the stop from the counters when none is passed", async () => {
    const r = await rig();
    await markStop(r.kv, r.id, "budget");
    const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
    expect(p.stop).toBe("budget");
    expect(p.progress.finished).toBe(true);
  });
});

// ---------- outcome rules ----------

describe("outcome (first applicable rule)", () => {
  const base = { finished: true, stop: null, anyScanned: true, anyUnchecked: false } as const;
  const exact = { match_strength: "exact" } as const;
  const unconfirmed = { match_strength: "street_unconfirmed" } as const;

  it("found: at least one exact match, even beside unconfirmed ones or failed pages", () => {
    expect(outcome({ ...base, matches: [unconfirmed, exact] })).toBe("found");
    expect(outcome({ ...base, matches: [exact], anyUnchecked: true })).toBe("found");
  });
  it("found_unconfirmed: no exact match and an unconfirmed one", () => {
    expect(outcome({ ...base, matches: [unconfirmed] })).toBe("found_unconfirmed");
  });
  it("budget_exhausted: no match, budget stop, no Page scanned", () => {
    expect(outcome({ ...base, matches: [], stop: "budget", anyScanned: false, anyUnchecked: true })).toBe("budget_exhausted");
  });
  it("incomplete: a budget stop after some scans, a cap stop, or a failed page", () => {
    expect(outcome({ ...base, matches: [], stop: "budget", anyScanned: true, anyUnchecked: true })).toBe("partial");
    expect(outcome({ ...base, matches: [], stop: "cap_calls", anyScanned: false, anyUnchecked: true })).toBe("partial");
    expect(outcome({ ...base, matches: [], anyUnchecked: true })).toBe("partial");
  });
  it("not_found: finished, every Page scanned, no match", () => {
    expect(outcome({ ...base, matches: [] })).toBe("not_found");
  });
  it("a lookup that is not finished is never not_found", () => {
    expect(outcome({ ...base, matches: [], finished: false })).toBe("partial");
  });
});

describe("messages", () => {
  it("only not_found says the address was not found on the census pages", () => {
    for (const [kind, msg] of Object.entries(OUTCOME_MESSAGES)) {
      if (kind === "not_found") expect(msg.toLowerCase()).toContain(NOT_FOUND_PHRASE);
      else expect(msg.toLowerCase()).not.toMatch(/not found|couldn't find|could not find|absent|no record/);
    }
  });
  it("incomplete says that not every page could be checked; budget_exhausted names today's limit", () => {
    expect(OUTCOME_MESSAGES.partial).toMatch(/not every census page could be read/i);
    expect(OUTCOME_MESSAGES.budget_exhausted).toMatch(/today's reading limit has been reached/i);
  });
  it("marks a possible match as such", () => {
    expect(OUTCOME_MESSAGES.found_unconfirmed).toMatch(/street name could not be read/);
  });
});

// ---------- assembleResult ----------

describe("assembleResult", () => {
  it("found: original line and callback-sheet line are 2 matches; people come only from the matched lines", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    await r.scan(ED1, 2, missEntries());
    await r.scan(ED1, 3, missEntries());
    await r.scan(ED1, 4, [entry(5, "145"), entry(7, "147")]); // callback sheet
    await r.cache.putReading(r.ref(ED1, 1), {
      v: 1,
      persons: [
        fullPerson({ line: 1 }),
        fullPerson({ line: 2, given_name: "Mary", relationship: "Wife", sex: "F", age_as_written: "38" }),
        fullPerson({ line: 5, surname: "Other", given_name: "Elsewhere" }),
      ],
    });
    await r.cache.putReading(r.ref(ED1, 4), { v: 1, persons: [fullPerson({ line: 5, surname: "Dunn", given_name: "Ruth" })] });

    const a = await assembleResult(r.record, r.deps);
    const res = a.result;
    expect(res.outcome).toBe("found");
    expect(res.message).toBe(OUTCOME_MESSAGES.found);
    expect(res.candidate_eds).toEqual([ED1, ED2]);
    expect(res.report_link).toBe(REPORT_LINK);
    expect(res.unchecked_pages).toEqual([]);
    expect(res.matches).toHaveLength(2);
    expect(res.matches.map((m) => m.match_strength)).toEqual(["exact", "exact"]);
    expect(res.matches.map((m) => m.low_confidence)).toEqual([false, false]);
    expect(res.matches.every((m) => m.street_note === undefined)).toBe(true);

    const [orig, callback] = res.matches;
    expect(orig.segments).toHaveLength(1);
    expect(orig.segments[0]).toMatchObject({ file: r.ref(ED1, 1).file, first_line: 1, last_line: 2, status: "read" });
    expect(orig.segments[0].persons.map((p) => p.person.line)).toEqual([1, 2]); // line 5 is not returned
    expect(callback.segments[0]).toMatchObject({ file: r.ref(ED1, 4).file, first_line: 5, last_line: 6, status: "read" });
    expect(callback.segments[0].persons.map((p) => p.person.surname)).toEqual(["Dunn"]);

    for (const m of res.matches) {
      for (const s of m.segments) {
        for (const { person, evidence } of s.persons) {
          expect(validEvidence(evidence)).toBe(true);
          expect(evidence).toMatchObject({ ed: ED1, file: s.file, line: person.line, image_index: s.image_index });
          expect(evidence.line_crop_url).toBe(`/api/reader/line/${ED1}/${encodeURIComponent(s.file)}/${person.line}?g=${GEOMETRY_VERSION}`);
        }
      }
    }
    expect(a.readPlan).toEqual([r.ref(ED1, 1).file, r.ref(ED1, 4).file]);
    expect(a.state.progress.finished).toBe(true);
  });

  it("recomputes the same result from the store every time", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
    await r.cache.putReading(r.ref(ED1, 1), { v: 1, persons: [fullPerson({ line: 1 })] });
    const first = await assembleResult(r.record, r.deps);
    const second = await assembleResult(r.record, r.deps);
    expect(second.result).toEqual(first.result);
  });

  it("found_unconfirmed: a house match with no street is a possible match with the street note", async () => {
    const r = await rig();
    await r.scan(ED1, 1, [entry(1, "145", ""), entry(3, "147", "")]);
    for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.outcome).toBe("found_unconfirmed");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ match_strength: "street_unconfirmed", street_note: "street not legible on the page" });
    expect(result.report_link).toBe(REPORT_LINK);
  });

  it("carries the low_confidence flag of the scan", async () => {
    const r = await rig();
    await r.scan(ED1, 1, [{ ...entry(1, "145"), confidence: "low" }, entry(3, "147")]);
    for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.matches[0].low_confidence).toBe(true);
  });

  it("not_found: every Page scanned, no match, no family offered and no report link", async () => {
    const r = await rig();
    for (const n of [1, 2, 3, 4]) await r.scan(ED1, n, missEntries());
    for (const n of [1, 2]) await r.scan(ED2, n, [entry(1, "145", "W 62 St")]); // same number, other street
    // A cached reading of a page with no match must never leak into the result.
    await r.cache.putReading(r.ref(ED1, 1), { v: 1, persons: [fullPerson({ line: 1, surname: "Zzyzx" })] });
    const { result, state } = await assembleResult(r.record, r.deps);
    expect(result.outcome).toBe("not_found");
    expect(result.message.toLowerCase()).toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
    expect(result.unchecked_pages).toEqual([]);
    expect(result.report_link).toBeUndefined();
    expect(result.candidate_eds).toEqual([ED1, ED2]);
    // Persons appear only inside a Nearby_Household of the Search_Report, each with Evidence (Req 25.9).
    expect(JSON.stringify({ ...result, search_report: undefined })).not.toContain("Zzyzx");
    for (const n of result.search_report!.nearby) for (const p of n.persons) expect(p.evidence.line).toBe(p.person.line);
    expect(state.progress.finished).toBe(true);
  });

  it("incomplete: lists the pages that were not checked and never says the address is absent", async () => {
    const r = await rig();
    await r.scan(ED1, 1, missEntries());
    await failPage(r, ED1, 2, "f");
    await failPage(r, ED1, 3, "s");
    await r.scan(ED1, 4, missEntries());
    for (const n of [1, 2]) await r.scan(ED2, n, missEntries());
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.outcome).toBe("partial");
    expect(result.message).toBe(result.search_report!.message);
    expect(result.message).toContain("2 pages couldn't be read");
    expect(result.message.toLowerCase()).not.toContain(NOT_FOUND_PHRASE);
    expect(result.unchecked_pages).toEqual([
      { ed: ED1, file: r.ref(ED1, 2).file, status: "fetch_failed" },
      { ed: ED1, file: r.ref(ED1, 3).file, status: "scan_failed" },
    ]);
    expect(result.matches).toEqual([]);
    expect(result.report_link).toBeUndefined();
  });

  it("incomplete: a cap stop lists the unscanned pages", async () => {
    const r = await rig();
    await r.scan(ED1, 1, missEntries());
    const a = await assembleResult(r.record, { ...r.deps, stop: "cap_calls" });
    expect(a.result.outcome).toBe("partial");
    expect(a.result.unchecked_pages.map((u) => u.file)).toEqual([2, 3, 4].map((n) => r.ref(ED1, n).file));
    expect(a.result.unchecked_pages.every((u) => u.status === "unscanned")).toBe(true);
    expect(stopNotice(a.state.stop)).toBe("cap_calls");
    expect(a.result.message.toLowerCase()).not.toContain(NOT_FOUND_PHRASE);
  });

  it("budget_exhausted: the budget stopped the lookup before any Page was scanned", async () => {
    const r = await rig();
    await markStop(r.kv, r.id, "budget");
    const { result, state } = await assembleResult(r.record, r.deps);
    expect(result.outcome).toBe("budget_exhausted");
    expect(result.message).toBe(OUTCOME_MESSAGES.budget_exhausted);
    expect(result.message.toLowerCase()).not.toContain(NOT_FOUND_PHRASE);
    expect(result.matches).toEqual([]);
    expect(result.unchecked_pages).toHaveLength(4);
    expect(stopNotice(state.stop)).toBe("budget_exhausted");
  });

  it("a budget stop after some scans is incomplete, not budget_exhausted", async () => {
    const r = await rig();
    await r.scan(ED1, 1, missEntries());
    await markStop(r.kv, r.id, "budget");
    expect((await assembleResult(r.record, r.deps)).result.outcome).toBe("partial");
  });

  it("a match found before the stop is still reported as found", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    await markStop(r.kv, r.id, "budget");
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.outcome).toBe("found");
    expect(result.unchecked_pages).toHaveLength(3);
  });

  describe("read plan and Line_Statuses", () => {
    /** One ED of 9 Pages, each with the address on line 1 only. */
    async function ninePages() {
      const r = await rig({ [ED1]: 9, [ED2]: 1 }, { ...REQUEST, eds: [ED1, ED2] });
      for (let n = 1; n <= 9; n++) await r.scan(ED1, n, [entry(1, "145"), entry(2, "147")]);
      return r;
    }

    it("a 9th matched page is not_read; the first 8 are in the plan", async () => {
      const r = await ninePages();
      for (let n = 1; n <= 8; n++) {
        await r.cache.putReading(r.ref(ED1, n), { v: 1, persons: [fullPerson({ line: 1, surname: `Fam${n}` })] });
      }
      const a = await assembleResult(r.record, r.deps);
      expect(a.result.outcome).toBe("found");
      expect(a.result.matches).toHaveLength(9);
      expect(a.readPlan).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => r.ref(ED1, n).file));
      expect(a.readPlan).toHaveLength(MAX_READ_PLAN_PAGES);
      const statuses = a.result.matches.map((m) => m.segments[0].status);
      expect(statuses).toEqual([...Array(8).fill("read"), "not_read"]);
      const ninth = a.result.matches[8];
      expect(ninth.segments[0].persons).toEqual([]);
      expect(ninth.segments[0].file).toBe(r.ref(ED1, 9).file); // evidence of the match is kept: file and lines
      expect(a.result.report_link).toBe(REPORT_LINK);
    });

    it("applies Street_Continuity on read: the blank-street lines inherit the street of the same house number", async () => {
      const r = await rig();
      await r.scan(ED1, 1, [entry(1, "145", ""), entry(4, "145", "W 61 St"), entry(6, "147", "W 61 St")]);
      for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
      const p = progress(r.record, await loadLookupInputs(r.record, r.deps));
      expect(p.matches).toHaveLength(1);
      expect(p.matches[0]).toMatchObject({
        match_strength: "exact",
        written_streets: ["W 61 St"],
        street_basis: "inherited",
        street_snapped_to: "",
        segments: [{ first_line: 1, last_line: 5 }],
      });
      const a = await assembleResult(r.record, r.deps);
      expect(a.result.outcome).toBe("found");
      expect(a.result.matches[0]).toMatchObject({ written_streets: ["W 61 St"], street_basis: "inherited", street_snapped_to: "" });
      expect(a.result.matches[0]).not.toHaveProperty("street_note");
    });

    it("a street_unconfirmed match has no Written_Street and basis none, and keeps its note", async () => {
      const r = await rig();
      await r.scan(ED1, 1, [entry(1, "145", "")]);
      for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
      const a = await assembleResult(r.record, r.deps);
      expect(a.result.outcome).toBe("found_unconfirmed");
      expect(a.result.matches[0]).toMatchObject({
        match_strength: "street_unconfirmed",
        written_streets: [],
        street_basis: "none",
        street_snapped_to: "",
        street_note: "street not legible on the page",
      });
    });

    it("counts cached pages toward the 8 and orders by candidate ED, then image order", () => {
      const m = (ed: string, ...idx: number[]): LineMatch => ({
        ed,
        match_strength: "exact",
        low_confidence: false,
        house_number: "145",
        written_streets: ["W 61 St"],
        street_basis: "written",
        street_snapped_to: "",
        segments: idx.map((i) => ({ file: `f${i}.jpg`, image_index: i, first_line: 1, last_line: 1 })),
      });
      const plan = readPlan([m(ED2, 1), m(ED1, 3), m(ED1, 2, 3)], [ED1, ED2]);
      expect(plan.map((p) => `${p.ed}/${p.file}`)).toEqual([`${ED1}/f2.jpg`, `${ED1}/f3.jpg`, `${ED2}/f1.jpg`]);
      const many = Array.from({ length: 12 }, (_, i) => m(ED1, i + 1));
      expect(readPlan(many, [ED1])).toHaveLength(8);
    });

    it("pending: a page in the plan with no reading yet; read_failed after 2 failed attempts", async () => {
      const r = await rig();
      await r.scan(ED1, 1, hitEntries());
      for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
      let a = await assembleResult(r.record, r.deps);
      expect(a.result.matches[0].segments[0]).toMatchObject({ status: "pending", persons: [] });
      await failPage(r, ED1, 1, "r");
      a = await assembleResult(r.record, r.deps);
      expect(a.result.matches[0].segments[0]).toMatchObject({ status: "read_failed", persons: [] });
      expect(a.result.report_link).toBe(REPORT_LINK); // every response with a match carries the link
    });

    it("a failed fetch of the page is also read_failed", async () => {
      const r = await rig();
      await r.scan(ED1, 1, hitEntries());
      for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
      await failPage(r, ED1, 1, "f");
      // The scan is cached, so the Page still counts as scanned; only the reading is lost.
      const a = await assembleResult(r.record, r.deps);
      expect(a.result.matches[0].segments[0].status).toBe("read_failed");
    });

    it("no_persons: a reading with nobody on the matched lines", async () => {
      const r = await rig();
      await r.scan(ED1, 1, hitEntries());
      for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
      await r.cache.putReading(r.ref(ED1, 1), { v: 1, persons: [fullPerson({ line: 9 })] });
      const a = await assembleResult(r.record, r.deps);
      expect(a.result.matches[0].segments[0]).toMatchObject({ status: "no_persons", persons: [] });
    });
  });

  describe("suppression", () => {
    async function twoLines() {
      const r = await rig();
      await r.scan(ED1, 1, hitEntries());
      for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
      await r.cache.putReading(r.ref(ED1, 1), {
        v: 1,
        persons: [
          fullPerson({ line: 1, surname: "Quigley", given_name: "Richard" }),
          fullPerson({ line: 2, surname: "Quigley", given_name: "Mary" }),
        ],
      });
      return r;
    }

    it("omits a suppressed person even though the reading is cached, and returns only the line number", async () => {
      const r = await twoLines();
      const suppressions = new Set([`${ED1}|${r.ref(ED1, 1).file}|2`]);
      const { result } = await assembleResult(r.record, { ...r.deps, suppressions });
      const seg = result.matches[0].segments[0];
      expect(seg.status).toBe("read");
      expect(seg.persons.map((p) => p.person.line)).toEqual([1]);
      expect(seg.suppressed_lines).toEqual([2]);
      const text = JSON.stringify(result);
      expect(text).not.toContain("Mary");
      expect(text).not.toContain("/2\"");
      expect(result.report_link).toBe(REPORT_LINK);
    });

    it("a segment whose every person is suppressed is `suppressed`, still carries the report link", async () => {
      const r = await twoLines();
      const file = r.ref(ED1, 1).file;
      const suppressions = new Set([`${ED1}|${file}|1`, `${ED1}|${file}|2`]);
      const { result } = await assembleResult(r.record, { ...r.deps, suppressions });
      const seg = result.matches[0].segments[0];
      expect(seg).toMatchObject({ status: "suppressed", persons: [], suppressed_lines: [1, 2] });
      expect(JSON.stringify(result)).not.toMatch(/Quigley|Richard|Mary|api\/reader\/line/);
      expect(result.report_link).toBe(REPORT_LINK);
    });

    it("suppression of another page or line changes nothing", async () => {
      const r = await twoLines();
      const suppressions = new Set([`${ED1}|${r.ref(ED1, 2).file}|1`, `${ED1}|${r.ref(ED1, 1).file}|9`]);
      const a = await assembleResult(r.record, { ...r.deps, suppressions });
      expect(a.result.matches[0].segments[0].persons).toHaveLength(2);
      expect(a.result.matches[0].segments[0].suppressed_lines).toEqual([]);
    });
  });

  it("drops a person whose Evidence cannot be built and keeps the others (Req 8.2)", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
    const state = progress(r.record, await loadLookupInputs(r.record, r.deps));
    const file = r.ref(ED1, 1).file;
    const reading = { v: 1 as const, persons: [fullPerson({ line: 1 })] };
    const dropped: unknown[] = [];

    // No Page_Index entry: no Evidence, so no person, and the segment shows nothing as read.
    const pages = new Map<string, PageRead>([[`${ED1}|${file}`, { page: undefined, reading, failed: false }]]);
    const res = buildResult(r.record, state, pages, { suppressions: new Set(), onEvidenceInvalid: (i) => dropped.push(i) });
    expect(res.matches[0].segments[0]).toMatchObject({ status: "read_failed", persons: [] });
    expect(dropped).toEqual([{ ed: ED1, file, line: 1 }]);
  });

  it("the person shape carries exactly the 11 Person_Record fields", async () => {
    const r = await rig();
    await r.scan(ED1, 1, hitEntries());
    for (const n of [2, 3, 4]) await r.scan(ED1, n, missEntries());
    await r.cache.putReading(r.ref(ED1, 1), { v: 1, persons: [fullPerson({ line: 1 })] });
    const { result } = await assembleResult(r.record, r.deps);
    expect(Object.keys(result.matches[0].segments[0].persons[0].person).sort()).toEqual(
      [
        "age_as_written",
        "birthplace",
        "given_name",
        "industry",
        "legibility",
        "line",
        "occupation",
        "relationship",
        "sex",
        "surname",
        "surname_from_ditto",
      ].sort(),
    );
  });
});
