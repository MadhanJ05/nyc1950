// The additive SegmentOut fields `units` and `geometry_source` (experience spec task 3.1, Requirements 9.1 to 9.5).
// Mocks only: no network, no model.
import { describe, expect, it } from "vitest";
import { createReaderCache, type PageRef } from "../../src/lib/reader/cache";
import { calibratedGeometry } from "../../src/lib/reader/lineGeometry";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { assembleResult, startLookup } from "../../src/lib/reader/lookup";
import { parsePageIndex } from "../../src/lib/reader/pageIndex";
import type { LookupRequest, PageScan, ScanEntry } from "../../src/lib/reader/types";
import { FakeClock, entry, fullPerson } from "./helpers/mocks";

const ED = "31-1450";
const REQUEST: LookupRequest = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED] };

async function rig(entries: ScanEntry[]) {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  const files = Array.from({ length: 4 }, (_, i) => `${String(i + 1).padStart(4, "0")}.jpg`);
  const pageIndex = parsePageIndex(
    JSON.stringify({
      schema_version: 1,
      cities: { boston: {}, manhattan: { [ED]: [{ folder: `1950census/${ED}`, prefix: `${ED}-`, files }] } },
    }),
  );
  const { record } = await startLookup(REQUEST, { store: kv, pageIndex, now: clock.now });
  const ref = (n: number): PageRef => ({ ed: ED, file: pageIndex.pages("manhattan", ED)[n - 1].file });
  await cache.putScan(ref(1), { v: 1, entries } satisfies PageScan);
  for (const n of [2, 3]) await cache.putScan(ref(n), { v: 1, entries: [entry(1, "200")] });
  return { cache, kv, pageIndex, record, ref, deps: { cache, store: kv, pageIndex } };
}

const withUnit = (line: number, house: string, unit: string): ScanEntry => ({ ...entry(line, house), unit });

describe("SegmentOut.units (Req 9.1, 9.5)", () => {
  it("lists { line, unit } for each line of the segment with a non-empty unit, in line order, unit as stored", async () => {
    // House 145 on line 1, a unit on line 2 and 4, none on line 3. Line 5 holds house 147, which ends the segment at line 4.
    const r = await rig([
      withUnit(1, "145", "3 Fl"),
      withUnit(2, "", " Rear"),
      entry(3, ""),
      withUnit(4, "", "B12"),
      entry(5, "147"),
      withUnit(6, "", "9"),
    ]);
    const { result } = await assembleResult(r.record, r.deps);
    const seg = result.matches[0].segments[0];
    expect([seg.first_line, seg.last_line]).toEqual([1, 4]);
    expect(seg.units).toEqual([
      { line: 1, unit: "3 Fl" },
      { line: 2, unit: " Rear" },
      { line: 4, unit: "B12" },
    ]);
  });

  it("has an empty list when no line has a unit, and ignores blank units", async () => {
    const r = await rig([entry(1, "145"), withUnit(2, "", "   ")]);
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.matches[0].segments[0].units).toEqual([]);
  });

  it("reports the unit after the Unit_Split and the Apartment_Rule", async () => {
    // "74 1F" in the unit cell with no house number is split: house 145 here, unit "1F". A lone "2" under house 145 is an apartment.
    const r = await rig([withUnit(1, "", "145 1F"), entry(2, "2"), entry(3, "")]);
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.matches[0].segments[0].units).toEqual([
      { line: 1, unit: "1F" },
      { line: 2, unit: "2" },
    ]);
  });

  it("omits the entry of a suppressed line and keeps the others", async () => {
    const r = await rig([withUnit(1, "145", "3 Fl"), withUnit(2, "", "Rear"), withUnit(3, "", "Base")]);
    const suppressions = new Set([`${ED}|${r.ref(1).file}|2`]);
    const { result } = await assembleResult(r.record, { ...r.deps, suppressions });
    const seg = result.matches[0].segments[0];
    expect(seg.suppressed_lines).toEqual([2]);
    expect(seg.units).toEqual([
      { line: 1, unit: "3 Fl" },
      { line: 3, unit: "Base" },
    ]);
    expect(JSON.stringify(result)).not.toContain("Rear");
  });

  it("is present on a segment that is not read yet (the scan is enough)", async () => {
    const r = await rig([withUnit(1, "145", "2 Fl")]);
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.matches[0].segments[0]).toMatchObject({ status: "pending", units: [{ line: 1, unit: "2 Fl" }] });
  });
});

describe("SegmentOut.geometry_source (Req 9.2)", () => {
  it("is null when the Page has no cached Page_Geometry and no reading yet", async () => {
    const r = await rig([entry(1, "145")]);
    const { result } = await assembleResult(r.record, r.deps);
    expect(result.matches[0].segments[0]).toMatchObject({ status: "pending", geometry_source: null });
  });

  it("is `calibrated` for a read Page with no cached Page_Geometry, the same as its Evidence (Req 19.12)", async () => {
    const r = await rig([entry(1, "145")]);
    await r.cache.putReading(r.ref(1), { v: 1, persons: [fullPerson({ line: 1 })] });
    const { result } = await assembleResult(r.record, r.deps);
    const seg = result.matches[0].segments[0];
    expect(seg.geometry_source).toBe("calibrated");
    expect(seg.persons[0].evidence.geometry_source).toBe("calibrated");
  });

  it("is null on a segment outside the read plan", async () => {
    // Ten matching Pages: the read plan holds eight, so the last two are not read.
    const files = Array.from({ length: 11 }, (_, i) => `${String(i + 1).padStart(4, "0")}.jpg`);
    const clock = new FakeClock();
    const kv = new MemoryKv(clock.now);
    const cache = createReaderCache(kv, { event: () => undefined });
    const pageIndex = parsePageIndex(
      JSON.stringify({ schema_version: 1, cities: { boston: {}, manhattan: { [ED]: [{ folder: `1950census/${ED}`, prefix: `${ED}-`, files }] } } }),
    );
    const { record } = await startLookup(REQUEST, { store: kv, pageIndex, now: clock.now });
    const pages = pageIndex.pages("manhattan", ED);
    for (const p of pages) await cache.putScan({ ed: ED, file: p.file }, { v: 1, entries: [entry(1, "145"), { ...entry(2, ""), unit: "Rear" }] });
    const { result } = await assembleResult(record, { cache, store: kv, pageIndex });
    const segs = result.matches[0].segments;
    expect(segs).toHaveLength(10);
    const unread = segs.find((s) => s.status === "not_read");
    expect(unread).toBeDefined();
    expect(unread?.geometry_source).toBeNull();
    expect(unread?.units).toEqual([{ line: 2, unit: "Rear" }]); // units come from the scan, so they are there
  });

  it("equals the source of the cached Page_Geometry", async () => {
    for (const source of ["detected", "calibrated"] as const) {
      const r = await rig([entry(1, "145")]);
      await r.cache.putReading(r.ref(1), { v: 1, persons: [fullPerson({ line: 1 })] });
      await r.cache.putGeometry(r.ref(1), { ...calibratedGeometry(), source });
      const { result } = await assembleResult(r.record, r.deps);
      expect(result.matches[0].segments[0].geometry_source).toBe(source);
    }
  });

  it("is available on a line with no person, and does not change any other field", async () => {
    const r = await rig([entry(1, "145")]);
    await r.cache.putReading(r.ref(1), { v: 1, persons: [] });
    await r.cache.putGeometry(r.ref(1), { ...calibratedGeometry(), source: "detected" });
    const { result } = await assembleResult(r.record, r.deps);
    const { units: _u, geometry_source: _g, covered_lines: _c, ...rest } = result.matches[0].segments[0];
    expect(result.matches[0].segments[0]).toMatchObject({ status: "no_persons", geometry_source: "detected", covered_lines: [1, 30] });
    expect(Object.keys(rest).sort()).toEqual(
      ["ed", "file", "first_line", "header", "header_crop_url", "image_index", "last_line", "persons", "status", "suppressed_lines"].sort(),
    );
  });
});
