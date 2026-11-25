// Street_Snap in matching and in the Lookup (page-reader task 27.5; requirements 5.6, 9.1, 9.4, 22.4, 22.5, 22.6, 22.13).
//
// 1. interpretPages stores the snap in `street_snapped_to` only, and findLineMatches turns it into `street_snapped`.
// 2. assembleResult gives `found_unconfirmed` and the street note.
// 3. A whole Lookup through the handlers (mock model, mock S3, MemoryKv, the real Known_Street_Set of Boston ED
//    15-1029): `Blue Quill Ave` becomes a `street_snapped` match for `Blue Hill Ave`, the cached Page_Scan is not
//    touched, and the snap adds no model call, no S3 request and no spend. Nothing here touches the network or Claude.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createDatasetLoader } from "../../src/lib/resolver/dataset";
import { createReaderCache } from "../../src/lib/reader/cache";
import { handleLookup, handleScan, type ReaderDeps } from "../../src/lib/reader/handlers";
import { BOX_STRIP, cropBox } from "../../src/lib/reader/images";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import type { LogEvent } from "../../src/lib/reader/log";
import { assembleResult, startLookup } from "../../src/lib/reader/lookup";
import {
  EMPTY_ALIASES,
  carryForward,
  findLineMatches,
  interpretPages,
  type MatchRequest,
  type PageSlot,
} from "../../src/lib/reader/match";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { SCAN_MODEL } from "../../src/lib/reader/prompts";
import { buildKnownStreetSet, type KnownStreetSet } from "../../src/lib/reader/streets";
import { createKnownStreetsLoader } from "../../src/lib/reader/streetNames";
import type {
  InterpretContext,
  LookupResult,
  LookupStarted,
  PageScan,
  ScanEntry,
  ScanResponse,
} from "../../src/lib/reader/types";
import { FakeClock, PAGE_H, createMockFetch, createMockModel, createRecordingGuard, entry, scanText, smallPageJpeg } from "./helpers/mocks";

const REPO = path.resolve(__dirname, "../../..");
const set = (names: string[], city: "boston" | "manhattan" = "boston"): KnownStreetSet =>
  buildKnownStreetSet(city, [], names.map((name) => ({ name, in1950Only: false })));
const KNOWN = set(["Blue Hill Ave", "Hiawatha Rd", "Tremont St", "Mattapan St"]);
const ctxOf = (known: KnownStreetSet | null): InterpretContext => ({ city: "boston", aliases: EMPTY_ALIASES, known });
const slot = (n: number, entries: ScanEntry[]): PageSlot => ({
  state: "scanned",
  file: `p${n}.jpg`,
  image_index: n,
  scan: { v: 1, entries },
});
const req = (house: string, street: string): MatchRequest => ({ house_number: house, street, city: "boston" });
const find = (slots: PageSlot[], house: string, street: string, known: KnownStreetSet | null = KNOWN) =>
  findLineMatches("15-1029", carryForward(slots, ctxOf(known)), req(house, street), EMPTY_ALIASES);

// ---------- interpretPages and findLineMatches ----------

describe("Street_Snap in interpretPages", () => {
  const slots = [slot(1, [entry(1, "1393", "Blue Quill Ave"), entry(2, "1395", "Blue Hill Ave"), entry(3, "17", "")])];

  it("stores the snap in street_snapped_to only and never replaces the Written_Street or the Effective_Street", () => {
    const [p] = interpretPages(slots, ctxOf(KNOWN));
    expect(p.lines[0]).toMatchObject({
      street: "Blue Quill Ave",
      written_street: "Blue Quill Ave",
      street_basis: "written",
      street_snapped_to: "Blue Hill Ave",
    });
    // A carried street is snapped too, whatever its basis (requirement 22.1). A member never snaps.
    expect(p.lines[1].street_snapped_to).toBe("");
    // Line 3 (apartment 17) has no street of its own and inherits `Blue Hill Ave` from line 2 (a member): no snap either.
    expect(p.lines[2]).toMatchObject({ street: "Blue Hill Ave", street_basis: "inherited", street_snapped_to: "" });
  });

  it("snaps nothing without a Known_Street_Set, and nothing without a context", () => {
    for (const out of [interpretPages(slots, ctxOf(null)), interpretPages(slots)]) {
      expect(out[0].lines.every((l) => l.street_snapped_to === "")).toBe(true);
    }
  });

  it("does not change the entries and does not modify its input (the cached Page_Scan keeps the raw values)", () => {
    const before = JSON.stringify(slots);
    const withSnap = interpretPages(slots, ctxOf(KNOWN));
    const without = interpretPages(slots, ctxOf(null));
    expect(JSON.stringify(slots)).toBe(before);
    expect(withSnap[0].entries).toEqual(without[0].entries);
    expect(withSnap[0].lines.map((l) => [l.house, l.street, l.written_street, l.street_basis])).toEqual(
      without[0].lines.map((l) => [l.house, l.street, l.written_street, l.street_basis]),
    );
  });
});

describe("findLineMatches with a snapped street (requirement 22.5)", () => {
  const sheet = [slot(1, [entry(1, "1393", "Blue Quill Ave"), entry(2, "1395", "Tremont St")])];

  it("gives street_snapped when the house is equal, the street does not match and the snap does", () => {
    const m = find(sheet, "1393", "Blue Hill Ave");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({
      match_strength: "street_snapped",
      written_streets: ["Blue Quill Ave"],
      street_basis: "written",
      street_snapped_to: "Blue Hill Ave",
      low_confidence: false,
    });
    expect(m[0].segments).toEqual([{ file: "p1.jpg", image_index: 1, first_line: 1, last_line: 1 }]);
  });

  it("gives no match when the snapped street does not match the request (never corrected to the true street)", () => {
    // NYC_Boston_Key line 29: `Blue Quill Ave` written for Hiawatha Rd snaps to Blue Hill Ave, not to Hiawatha Rd.
    expect(find(sheet, "1393", "Hiawatha Rd")).toEqual([]);
  });

  it("gives no match when the house differs, even when the snap matches the street", () => {
    expect(find(sheet, "1394", "Blue Hill Ave")).toEqual([]);
  });

  it("gives no match when the set is not available", () => {
    expect(find(sheet, "1393", "Blue Hill Ave", null)).toEqual([]);
  });

  it("keeps a line that already matches exact, whatever the snap", () => {
    const m = find(sheet, "1393", "Blue Quill Ave");
    expect(m).toHaveLength(1);
    expect(m[0].match_strength).toBe("exact");
    expect(m[0].written_streets).toEqual(["Blue Quill Ave"]);
  });

  it("ends a run when the strength changes: an exact line then a snapped line are two Line_Matches", () => {
    const two = [slot(1, [entry(1, "1393", "Blue Hill Ave"), entry(2, "", "Blue Quill Ave"), entry(3, "1395", "Tremont St")])];
    const m = find(two, "1393", "Blue Hill Ave");
    expect(m.map((x) => [x.match_strength, x.segments[0].first_line, x.segments[0].last_line, x.street_snapped_to])).toEqual([
      ["exact", 1, 1, ""],
      ["street_snapped", 2, 2, "Blue Hill Ave"],
    ]);
  });

  it("a run carries the first non-empty snapped street of its lines", () => {
    const run = [slot(1, [entry(1, "1393", "Blue Hill Ave"), entry(2, "", "Blue Quill Ave"), entry(3, "", "Blue Hiil Ave"), entry(4, "1395", "Tremont St")])];
    const m = find(run, "1393", "Blue Hill Ave");
    expect(m).toHaveLength(2);
    expect(m[1]).toMatchObject({ match_strength: "street_snapped", street_snapped_to: "Blue Hill Ave", written_streets: ["Blue Quill Ave", "Blue Hiil Ave"] });
  });

  it("an empty Effective_Street stays street_unconfirmed with no snap", () => {
    const m = find([slot(1, [entry(1, "1393", ""), entry(2, "1395", "Tremont St")])], "1393", "Blue Hill Ave");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ match_strength: "street_unconfirmed", street_snapped_to: "", street_basis: "none" });
  });
});

// ---------- assembleResult: outcome and street note ----------

describe("assembleResult with a Known_Street_Set", () => {
  async function rig(request = { house_number: "1393", street: "Blue Hill Ave", city: "boston" as const, eds: ["15-1029"] }) {
    const clock = new FakeClock();
    const kv = new MemoryKv(clock.now);
    const cache = createReaderCache(kv, { event: () => undefined });
    const files = Array.from({ length: 3 }, (_, i) => `15-1029-${String(i).padStart(4, "0")}.jpg`);
    const index = parsePageIndex(
      JSON.stringify({ schema_version: 1, cities: { manhattan: {}, boston: { "15-1029": [{ folder: "1950census/15-1029", prefix: "", files }] } } }),
    );
    const { record } = await startLookup(request, { store: kv, pageIndex: index, now: clock.now });
    const page = (n: number) => ({ ed: "15-1029", file: files[n] });
    await cache.putScan(page(1), { v: 1, entries: [entry(2, "1393", "Blue Quill Ave")] } satisfies PageScan);
    await cache.putScan(page(2), { v: 1, entries: [entry(1, "200", "Tremont St")] } satisfies PageScan);
    return { record, deps: { cache, store: kv, pageIndex: index } };
  }

  it("is found_unconfirmed with the street note, the Written_Street and the snapped street", async () => {
    const r = await rig();
    const a = await assembleResult(r.record, { ...r.deps, known: new Map([["15-1029", KNOWN]]) });
    expect(a.result.outcome).toBe("found_unconfirmed");
    expect(a.result.matches).toHaveLength(1);
    expect(a.result.matches[0]).toMatchObject({
      match_strength: "street_snapped",
      street_note: "street read differently, matched to the nearest known street",
      written_streets: ["Blue Quill Ave"],
      street_snapped_to: "Blue Hill Ave",
    });
    expect(a.result.report_link).toBeDefined();
    expect(a.readPlan).toHaveLength(1);
  });

  it("is not_found without the set, with a null set and for a set of another ED", async () => {
    const r = await rig();
    for (const known of [undefined, new Map([["15-1029", null]]), new Map([["15-9999", KNOWN]])]) {
      const a = await assembleResult(r.record, known === undefined ? r.deps : { ...r.deps, known });
      expect(a.result.outcome).toBe("not_found");
      expect(a.result.matches).toEqual([]);
    }
  });

  it("is not_found when the snapped street does not match the request", async () => {
    const r = await rig({ house_number: "1393", street: "Hiawatha Rd", city: "boston", eds: ["15-1029"] });
    const a = await assembleResult(r.record, { ...r.deps, known: new Map([["15-1029", KNOWN]]) });
    expect(a.result.outcome).toBe("not_found");
    expect(a.result.matches).toEqual([]);
  });
});

// ---------- a whole Lookup through the handlers ----------

const ED = "15-1029";
const SHEETS = 17; // two scan batches: 16 + 1
const fileOf = (n: number): string => `${ED}-${String(n).padStart(4, "0")}.jpg`;
const widthOf = (n: number): number => 300 + 25 * n;
const scanEntriesOf = (n: number): ScanEntry[] =>
  n === 4 ? [entry(1, "1393", "Blue Quill Ave"), entry(2, "1395", "Tremont St")] : [entry(1, "200", "Tremont St")];

const post = (body: unknown): Request =>
  new Request("https://example.test/api/reader/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function makeWorld() {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const files = Array.from({ length: SHEETS + 1 }, (_, i) => fileOf(i));
  const index: PageIndex = parsePageIndex(
    JSON.stringify({ schema_version: 1, cities: { manhattan: {}, boston: { [ED]: [{ folder: `1950census/${ED}`, prefix: "", files }] } } }),
  );
  const images = new Map<string, Uint8Array>();
  const sheetBySize = new Map<string, number>();
  for (let n = 1; n <= SHEETS; n++) {
    images.set(fileOf(n), await smallPageJpeg(widthOf(n), PAGE_H));
    const box = cropBox(widthOf(n), PAGE_H, BOX_STRIP);
    sheetBySize.set(`${box.width}x${box.height}`, n);
  }
  expect(sheetBySize.size).toBe(SHEETS);
  const fetcher = createMockFetch(clock, new Uint8Array(), (_i, url) => ({
    latencyMs: 40,
    body: images.get(decodeURIComponent(url.slice(url.lastIndexOf("/") + 1))) ?? new Uint8Array([1, 2, 3]),
  }));
  const model = createMockModel(clock, (_i, r, img) => {
    const n = sheetBySize.get(`${img.width}x${img.height}`);
    if (r.model !== SCAN_MODEL || n === undefined) return { error: "api" };
    return { latencyMs: 300, text: scanText(scanEntriesOf(n)), usage: { input: 2700, output: 900 } };
  });
  const guard = createRecordingGuard();
  const events: LogEvent[] = [];
  const build = (knownStreets?: ReaderDeps["knownStreets"]): ReaderDeps => ({
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    ...(knownStreets === undefined ? {} : { knownStreets }),
    suppressions: async () => new Set<string>(),
    cache: createReaderCache(kv, { event: () => undefined }),
    store: kv,
    model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: (e: LogEvent) => void events.push(e) },
  });
  return { kv, fetcher, model, guard, events, build };
}

/** The client of the design: start the Lookup and send scan batches until the scan is finished. */
async function lookup(deps: ReaderDeps, street: string): Promise<{ result: LookupResult; scans: number }> {
  const start = await handleLookup(post({ house_number: "1393", street, city: "boston", eds: [ED] }), deps);
  expect(start.status).toBe(200);
  const started = (await start.json()) as LookupStarted;
  let next = started.next;
  let last: ScanResponse | null = null;
  let scans = 0;
  while (next !== null) {
    expect(scans).toBeLessThan(5);
    const res = await handleScan(post({ lookup_id: started.lookup_id, pages: next.pages }), deps);
    expect(res.status).toBe(200);
    last = (await res.json()) as ScanResponse;
    scans++;
    next = last.next;
  }
  expect(last?.progress.finished).toBe(true);
  return { result: last?.result as LookupResult, scans };
}

describe("end-to-end Lookup with a street read as `Blue Quill Ave` (Boston ED 15-1029)", () => {
  const realLoader = createKnownStreetsLoader({
    path: path.join(REPO, "data/ref/street_names.json"),
    dataset: createDatasetLoader({ dataRoot: path.join(REPO, "data/outlines") }),
  });

  it("returns street_snapped and found_unconfirmed, and the snap adds no call, no S3 request and no spend", async () => {
    const w = await makeWorld();

    // Lookup 1 has no Known_Street_Set: the street differs, so there is no Line_Match. It pays for the 17 scans.
    const first = await lookup(w.build(), "Blue Hill Ave");
    expect(first.result.outcome).toBe("not_found");
    expect(first.result.matches).toEqual([]);
    expect(w.model.calls).toHaveLength(SHEETS);
    expect(w.fetcher.calls).toBe(SHEETS);
    const admitted = w.guard.admitted.length;
    const settled = w.guard.settled.length;
    const pages = w.guard.pages.length;
    const snapshot = async (): Promise<string> => {
      const cache = createReaderCache(w.kv, { event: () => undefined });
      const scans = await Promise.all(Array.from({ length: SHEETS }, (_, i) => cache.getScan({ ed: ED, file: fileOf(i + 1) })));
      return JSON.stringify(scans);
    };
    const scansBefore = await snapshot();
    expect(JSON.parse(scansBefore)[3]).toEqual({ v: 1, entries: scanEntriesOf(4) }); // the raw street, as the model wrote it

    // Lookup 2 has the real set of the ED: the same cached scans now give a snapped match.
    const second = await lookup(w.build(realLoader), "Blue Hill Ave");
    expect(second.result.outcome).toBe("found_unconfirmed");
    expect(second.result.matches).toHaveLength(1);
    expect(second.result.matches[0]).toMatchObject({
      ed: ED,
      match_strength: "street_snapped",
      street_note: "street read differently, matched to the nearest known street",
      written_streets: ["Blue Quill Ave"],
      street_basis: "written",
      street_snapped_to: "Blue Hill Ave",
    });
    expect(second.result.matches[0].segments[0]).toMatchObject({ file: fileOf(4), first_line: 1, last_line: 1 });
    expect(JSON.stringify(second.result)).not.toContain('"street_note":"street not legible');
    expect(second.result.report_link).toBeDefined();

    // 0 model calls, 0 S3 requests, 0 admissions and 0 settlements on the Spend_Ledger path: $0 added by the snap.
    expect(w.model.calls).toHaveLength(SHEETS);
    expect(w.fetcher.calls).toBe(SHEETS);
    expect(w.guard.admitted.length).toBe(admitted);
    expect(w.guard.settled.length).toBe(settled);
    expect(w.guard.pages.length).toBe(pages);
    // The cached Page_Scan is unchanged: it keeps the model's `Blue Quill Ave`.
    expect(await snapshot()).toBe(scansBefore);
    expect(w.events.filter((e) => e.code === "street_names_unavailable")).toEqual([]);
  });

  it("gives no match when the snapped street is not the requested street", async () => {
    const w = await makeWorld();
    await lookup(w.build(), "Blue Hill Ave"); // pays for the scans
    const calls = w.model.calls.length;
    const { result } = await lookup(w.build(realLoader), "Hiawatha Rd");
    expect(result.outcome).toBe("not_found");
    expect(result.matches).toEqual([]);
    expect(w.model.calls).toHaveLength(calls);
  });

  it("applies no snap when the set cannot be loaded, shows no error and logs once per ED per Lookup", async () => {
    const w = await makeWorld();
    const { result } = await lookup(
      w.build(async () => null),
      "Blue Hill Ave",
    );
    expect(result.outcome).toBe("not_found");
    expect(result.matches).toEqual([]);
    // Two scan requests (16 + 1 sheets), and more than one `progress` per request, but one log line for the ED.
    const logs = w.events.filter((e) => e.code === "street_names_unavailable");
    expect(logs).toEqual([{ code: "street_names_unavailable", ed: ED }]);
  });
});
