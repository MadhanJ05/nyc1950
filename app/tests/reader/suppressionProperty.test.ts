// Property 25: Suppressed people never appear (header entries included).
// **Validates: Requirements 8.7, 9.6, 9.7, 18.18, 18.19**
//
// Subject: the Suppression_List filtering in lookup.ts (`assembleResult`), the result served by the handlers
// (`handleRead`, cached and fresh readings), and the 404 rules of `handleLineCrop` and `handleHeaderCrop`.
// Mocks and fixtures only: MemoryKv, a mock model, a mock S3 fetcher, a fake clock. No network, no Claude call;
// the money guard stays active.
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { REPORT_LINK } from "../../src/lib/reader/config";
import { headerSuppressionKey, suppressionKey } from "../../src/lib/reader/evidence";
import {
  handleHeaderCrop,
  handleLineCrop,
  handleLookup,
  handleRead,
  handleScan,
  type ReaderDeps,
} from "../../src/lib/reader/handlers";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { assembleResult, startLookup } from "../../src/lib/reader/lookup";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex, type PageIndex } from "../../src/lib/reader/pageIndex";
import { READ_MODEL } from "../../src/lib/reader/prompts";
import type {
  LookupRequest,
  LookupResult,
  LookupStarted,
  PageHeader,
  PersonRecord,
  ReadResponse,
  ScanEntry,
  ScanResponse,
  SegmentOut,
} from "../../src/lib/reader/types";
import {
  FakeClock,
  SAMPLE_HEADER,
  createMockFetch,
  createMockModel,
  createRecordingGuard,
  entry,
  fullPerson,
  headerText,
  readText,
  smallPageJpeg,
} from "./helpers/mocks";

const ED = "31-1450";
const OTHER_ED = "31-9999";
const LINES = 30;
const REQUEST: LookupRequest = { house_number: "145", street: "W 61st St", city: "manhattan", eds: [ED] };
const HEADER: PageHeader = { v: 1, ...SAMPLE_HEADER };

// ---------- generators ----------

const bools = fc.array(fc.boolean(), { minLength: LINES, maxLength: LINES });
/** `m` = the requested address (145 W 61 St), `o` = another house on the street, `x` = no scan entry. */
const scanLines = fc.array(fc.constantFrom("m", "m", "o", "x"), { minLength: LINES, maxLength: LINES });

interface PageSpec {
  scan: ("m" | "o" | "x")[];
  /** Line l (index l-1) holds a person in the reading. */
  persons: boolean[];
  /** Person entry on the Suppression_List for line l. */
  supLines: boolean[];
  /** Header entry on the Suppression_List for this Page. */
  supHeader: boolean;
  /** The Page has a cached header. */
  headerCached: boolean;
}

const pageSpec: fc.Arbitrary<PageSpec> = fc.record({
  scan: scanLines as fc.Arbitrary<("m" | "o" | "x")[]>,
  persons: bools,
  supLines: bools,
  supHeader: fc.boolean(),
  headerCached: fc.boolean(),
});

interface WorldSpec {
  pages: PageSpec[];
  /** Index of the Page whose reading is not cached (read fresh by a mock model), or null. */
  fresh: number | null;
}

const worldSpec = (withFresh: boolean): fc.Arbitrary<WorldSpec> =>
  fc
    .tuple(fc.array(pageSpec, { minLength: 1, maxLength: 4 }), fc.nat(3), fc.boolean())
    .map(([pages, f, useFresh]) => {
      // The first Page always has a matched line, so the read plan is never empty.
      pages[0] = { ...pages[0], scan: ["m", ...pages[0].scan.slice(1)] };
      return { pages, fresh: withFresh && useFresh ? f % pages.length : null };
    });

// ---------- the world ----------

/** A unique token per (page, line) in every person field, so a leak is found by plain substring search. */
const token = (field: string, p: number, line: number): string => `${field}${p}n${line}Q`;

function personAt(p: number, line: number): PersonRecord {
  return fullPerson({
    line,
    surname: token("Sur", p, line),
    given_name: token("Giv", p, line),
    birthplace: token("Bir", p, line),
    occupation: token("Occ", p, line),
    industry: token("Ind", p, line),
  });
}

const personsOf = (spec: PageSpec, p: number): PersonRecord[] =>
  spec.persons.flatMap((has, i) => (has ? [personAt(p, i + 1)] : []));

function makeIndex(nPages: number): PageIndex {
  const files = Array.from({ length: nPages + 1 }, (_, i) => `${String(i + 1).padStart(4, "0")}.jpg`);
  return parsePageIndex(
    JSON.stringify({
      schema_version: 1,
      cities: { boston: {}, manhattan: { [ED]: [{ folder: `1950census/${ED}`, prefix: `${ED}-`, files }] } },
    }),
  );
}

let JPEG: Uint8Array;
beforeAll(async () => {
  JPEG = await smallPageJpeg();
});

const scanEntries = (spec: PageSpec): ScanEntry[] =>
  spec.scan.flatMap((k, i): ScanEntry[] => (k === "m" ? [entry(i + 1, "145")] : k === "o" ? [entry(i + 1, "147")] : []));

/** Everything cached, except the reading of `spec.fresh` (read by the mock model when a handler asks). */
async function buildWorld(spec: WorldSpec) {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const logged: unknown[] = [];
  const cache = createReaderCache(kv, { event: (e) => void logged.push(e) });
  const index = makeIndex(spec.pages.length);
  const files = index.pages("manhattan", ED).map((p) => p.file);
  const ref = (p: number) => ({ ed: ED, file: files[p] });
  for (const [p, ps] of spec.pages.entries()) {
    await cache.putScan(ref(p), { v: 1, entries: scanEntries(ps) });
    if (p !== spec.fresh) await cache.putReading(ref(p), { v: 1, persons: personsOf(ps, p) });
    if (ps.headerCached) await cache.putHeader(ref(p), HEADER);
  }
  const { record } = await startLookup(REQUEST, { store: kv, pageIndex: index, now: clock.now });

  const freshPersons = spec.fresh === null ? [] : personsOf(spec.pages[spec.fresh], spec.fresh);
  const model = createMockModel(clock, (_i, req) => ({
    text: req.model === READ_MODEL ? readText(freshPersons) : headerText({ ...SAMPLE_HEADER }),
  }));
  const fetcher = createMockFetch(clock, JPEG);
  const guard = createRecordingGuard();
  const base = { cache, store: kv, pageIndex: index, aliases: EMPTY_ALIASES };
  const makeDeps = (suppressions: ReadonlySet<string>): ReaderDeps => ({
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => suppressions,
    cache,
    store: kv,
    model,
    createGuard: () => guard,
    fetch: fetcher.fetch,
    now: clock.now,
    log: { event: (e) => void logged.push(e) },
  });
  return { clock, kv, cache, index, files, record, model, fetcher, logged, base, makeDeps };
}
type World = Awaited<ReturnType<typeof buildWorld>>;

interface Sets {
  /** Person and header entries together (what the list holds). */
  all: Set<string>;
  persons: Set<string>;
  headers: Set<string>;
}

/** The list for a spec, plus two entries for another ED that must have no effect. */
function suppressionSets(spec: WorldSpec, files: string[]): Sets {
  const persons = new Set<string>([suppressionKey(OTHER_ED, files[0], 1)]);
  const headers = new Set<string>([headerSuppressionKey(OTHER_ED, files[0])]);
  for (const [p, ps] of spec.pages.entries()) {
    ps.supLines.forEach((on, i) => on && persons.add(suppressionKey(ED, files[p], i + 1)));
    if (ps.supHeader) headers.add(headerSuppressionKey(ED, files[p]));
  }
  return { all: new Set([...persons, ...headers]), persons, headers };
}

const segmentsOf = (r: LookupResult): SegmentOut[] => r.matches.flatMap((m) => m.segments);

// ---------- the property ----------

/**
 * `got` is the result with the Suppression_List `s`, `base` the result of the same world with an empty list.
 * Checks the whole contract of Property 25 and returns the suppressed persons that the baseline showed.
 */
function checkAgainstBaseline(base: LookupResult, got: LookupResult, s: ReadonlySet<string>): void {
  // Nothing outside the matches changes.
  expect({ ...got, matches: [] }).toEqual({ ...base, matches: [] });
  expect(got.matches).toHaveLength(base.matches.length);

  base.matches.forEach((bm, i) => {
    const gm = got.matches[i];
    const { segments: bSegs, ...bRest } = bm;
    const { segments: gSegs, ...gRest } = gm;
    expect(gRest).toEqual(bRest);
    expect(gSegs).toHaveLength(bSegs.length);

    bSegs.forEach((bs, j) => {
      const gs = gSegs[j];
      // Everything except persons, suppressed_lines, status and header is as without the list.
      const strip = (x: SegmentOut) => {
        const { persons, suppressed_lines, status, header, ...rest } = x;
        void persons, suppressed_lines, status, header;
        return rest;
      };
      expect(strip(gs)).toEqual(strip(bs));

      // Suppressed lines: exactly the listed lines of the segment, as bare line numbers.
      const expectedLines: number[] = [];
      for (let l = bs.first_line; l <= bs.last_line; l++) if (s.has(suppressionKey(bm.ed, bs.file, l))) expectedLines.push(l);
      expect(gs.suppressed_lines).toEqual(expectedLines);
      for (const l of gs.suppressed_lines) expect(Number.isInteger(l)).toBe(true);

      // Persons: the baseline persons minus the suppressed ones, each unchanged (value and Evidence).
      expect(gs.persons).toEqual(bs.persons.filter((p) => !s.has(suppressionKey(bm.ed, bs.file, p.person.line))));
      for (const p of gs.persons) expect(s.has(suppressionKey(gs.ed, gs.file, p.person.line))).toBe(false);

      // Status: `read` iff someone is left; a segment that lost every person is `suppressed`.
      if (gs.persons.length > 0) expect(gs.status).toBe("read");
      else if (bs.status === "read") expect(gs.status).toBe("suppressed");
      else expect(["suppressed", bs.status]).toContain(gs.status);
      if (gs.status === "suppressed") expect(gs.suppressed_lines.length).toBeGreaterThan(0);

      // Header: null on every segment of a Page with a header entry, as without the list otherwise.
      // The URL stays either way.
      if (s.has(headerSuppressionKey(bm.ed, bs.file))) expect(gs.header).toBeNull();
      else expect(gs.header).toEqual(bs.header);
      expect(gs.header_crop_url).toBe(bs.header_crop_url);
    });
  });

  // The report link is still there whenever there is a match (Req 9.8).
  if (got.matches.length > 0) expect(got.report_link).toBe(REPORT_LINK);
}

/** No token or Evidence URL of a suppressed person, and no header value of a suppressed header, in `text`. */
function expectNoLeak(text: string, spec: WorldSpec, files: string[], s: ReadonlySet<string>): void {
  for (const [p, ps] of spec.pages.entries()) {
    for (const [i, has] of ps.persons.entries()) {
      const line = i + 1;
      if (!has || !s.has(suppressionKey(ED, files[p], line))) continue;
      for (const f of ["Sur", "Giv", "Bir", "Occ", "Ind"]) expect(text).not.toContain(token(f, p, line));
      expect(text).not.toContain(`/api/reader/line/${ED}/${encodeURIComponent(files[p])}/${line}"`);
    }
  }
}

const RUNS = { numRuns: 100 };
const HANDLER_RUNS = { numRuns: 25 };

describe("Property 25: suppressed people never appear", () => {
  it("assembleResult: person and header entries over cached readings and headers", async () => {
    await fc.assert(
      fc.asyncProperty(worldSpec(false), async (spec) => {
        const w = await buildWorld(spec);
        const sets = suppressionSets(spec, w.files);
        const base = (await assembleResult(w.record, { ...w.base, suppressions: new Set() })).result;
        const got = (await assembleResult(w.record, { ...w.base, suppressions: sets.all })).result;
        checkAgainstBaseline(base, got, sets.all);
        expectNoLeak(JSON.stringify(got), spec, w.files, sets.all);

        // A person entry hides no header, and a header entry hides no person.
        const onlyPersons = (await assembleResult(w.record, { ...w.base, suppressions: sets.persons })).result;
        const onlyHeaders = (await assembleResult(w.record, { ...w.base, suppressions: sets.headers })).result;
        for (const [i, seg] of segmentsOf(onlyPersons).entries()) expect(seg.header).toEqual(segmentsOf(base)[i].header);
        for (const [i, seg] of segmentsOf(onlyHeaders).entries()) {
          const b = segmentsOf(base)[i];
          expect(seg.persons).toEqual(b.persons);
          expect(seg.suppressed_lines).toEqual([]);
          expect(seg.status).toBe(b.status);
        }
        // The two entry kinds together act as each alone.
        const together = segmentsOf(got);
        segmentsOf(onlyPersons).forEach((seg, i) => {
          expect(together[i].persons).toEqual(seg.persons);
          expect(together[i].suppressed_lines).toEqual(seg.suppressed_lines);
        });
        segmentsOf(onlyHeaders).forEach((seg, i) => expect(together[i].header).toEqual(seg.header));
      }),
      RUNS,
    );
  });

  it("the generated worlds are not vacuous, and the checker rejects a leak", async () => {
    let hidden = 0;
    let hiddenHeaders = 0;
    await fc.assert(
      fc.asyncProperty(worldSpec(false), async (spec) => {
        const w = await buildWorld(spec);
        const sets = suppressionSets(spec, w.files);
        const base = (await assembleResult(w.record, { ...w.base, suppressions: new Set() })).result;
        const got = (await assembleResult(w.record, { ...w.base, suppressions: sets.all })).result;
        const count = (r: LookupResult) => segmentsOf(r).reduce((n, s) => n + s.persons.length, 0);
        hidden += count(base) - count(got);
        hiddenHeaders += segmentsOf(base).filter((s, i) => s.header !== null && segmentsOf(got)[i].header === null).length;
        if (count(base) > count(got)) {
          // Put a suppressed person back: the checker must notice.
          const leaked = structuredClone(got);
          const bs = segmentsOf(base).find((s, i) => s.persons.length > segmentsOf(got)[i].persons.length)!;
          const idx = segmentsOf(base).indexOf(bs);
          segmentsOf(leaked)[idx].persons = bs.persons;
          expect(() => checkAgainstBaseline(base, leaked, sets.all)).toThrow();
        }
      }),
      RUNS,
    );
    expect(hidden).toBeGreaterThan(50);
    expect(hiddenHeaders).toBeGreaterThan(20);
  });

  it("handlers: the result and every response hide suppressed people, for cached and fresh readings", async () => {
    await fc.assert(
      fc.asyncProperty(worldSpec(true), async (spec) => {
        const post = (body: unknown): Request =>
          new Request("https://example.test/api/reader/x", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
        /** lookup, scan, read as a client does. Returns the final result and every response text. */
        const run = async (w: World, s: ReadonlySet<string>) => {
          const deps = w.makeDeps(s);
          const texts: string[] = [];
          const startRes = await handleLookup(post(REQUEST), deps);
          texts.push(await startRes.clone().text());
          const started = (await startRes.json()) as LookupStarted;
          const scanRes = await handleScan(post({ lookup_id: started.lookup_id, pages: started.next!.pages }), deps);
          texts.push(await scanRes.clone().text());
          const scan = (await scanRes.json()) as ScanResponse;
          expect(scan.read_plan?.length).toBeGreaterThan(0);
          const readRes = await handleRead(post({ lookup_id: started.lookup_id, pages: scan.read_plan }), deps);
          expect(readRes.status).toBe(200);
          texts.push(await readRes.clone().text());
          const read = (await readRes.json()) as ReadResponse;
          texts.push(JSON.stringify(w.logged));
          return { result: read.result, texts };
        };

        const plainWorld = await buildWorld(spec);
        const plain = await run(plainWorld, new Set());
        const w = await buildWorld(spec);
        const sets = suppressionSets(spec, w.files);
        const { result, texts } = await run(w, sets.all);

        checkAgainstBaseline(plain.result, result, sets.all);
        for (const t of texts) expectNoLeak(t, spec, w.files, sets.all);
      }),
      HANDLER_RUNS,
    );
  });

  it("routes: suppressed line and header keys give 404 with no S3 request; other keys are served", async () => {
    await fc.assert(
      fc.asyncProperty(worldSpec(false), async (spec) => {
        const w = await buildWorld(spec);
        const sets = suppressionSets(spec, w.files);
        const deps = w.makeDeps(sets.all);
        const get = (): Request => new Request("https://example.test/api/reader/x");

        for (const [p, ps] of spec.pages.entries()) {
          for (const [i, on] of ps.supLines.entries()) {
            if (!on) continue;
            const res = await handleLineCrop(get(), deps, { ed: ED, file: w.files[p], line: String(i + 1) });
            expect(res.status).toBe(404);
          }
          if (ps.supHeader) {
            expect((await handleHeaderCrop(get(), deps, { ed: ED, file: w.files[p] })).status).toBe(404);
          }
        }
        expect(w.fetcher.calls).toBe(0);
        expect(w.model.calls).toHaveLength(0);

        // One line and one header that are not suppressed are still served (a header entry hides no person).
        let served = 0;
        const free = spec.pages.flatMap((ps, p) =>
          ps.supLines.flatMap((on, i) => (on ? [] : [{ p, line: i + 1 }])),
        )[0];
        if (free) {
          const res = await handleLineCrop(get(), deps, { ed: ED, file: w.files[free.p], line: String(free.line) });
          expect(res.status).toBe(200);
          served++;
        }
        // A page with a suppressed line and no detected geometry is withheld: its header crop is 410, with no S3 request
        // (experience Req 7.7). Only a page without any suppressed line serves its header.
        for (const [p, ps] of spec.pages.entries()) {
          if (ps.supHeader || !ps.supLines.some(Boolean)) continue;
          const res = await handleHeaderCrop(get(), deps, { ed: ED, file: w.files[p] });
          expect(res.status).toBe(410);
        }
        const freeHeader = spec.pages.findIndex((ps) => !ps.supHeader && !ps.supLines.some(Boolean));
        if (freeHeader >= 0) {
          expect((await handleHeaderCrop(get(), deps, { ed: ED, file: w.files[freeHeader] })).status).toBe(200);
          served++;
        }
        expect(w.fetcher.calls).toBe(served);
        expect(w.model.calls).toHaveLength(0);
      }),
      HANDLER_RUNS,
    );
  });
});
