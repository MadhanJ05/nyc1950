// @vitest-environment jsdom
// Line_Accounting on the Fixture_Data (nyc-map task 1.3; Requirement 1.4, 1.6).
//
// The `found` Fixture_Scenario (74 E 7th St, world `main`) is driven through the real reader routes in Fixture_Mode
// (lookup, scan, read over the seeded fixture cache), and the LookupResult it ends in is rendered as a record. Lines 1
// to 10 are Person_Rows, line 12 is withheld, and lines 11, 13 and 14 sit with their Line_Crops under the statement that
// the reading's coverage data supports. That statement is derived from the fixture (the segment's `covered_lines`, which
// the server takes from the Household_Fixture's `transcribed_lines`, and its Person_Records), then checked against the
// concrete outcome of today's fixture. A not_found_nearby test checks house 76's lines 15 to 30 the same way.
//
// No network request and no model call: `fetch` and the socket are spies that must stay unused.
import net from "node:net";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as lookupPost } from "../../src/app/api/reader/lookup/route";
import { POST as readPost } from "../../src/app/api/reader/read/route";
import { POST as scanPost } from "../../src/app/api/reader/scan/route";
import { RecordView } from "../../src/components/RecordView/RecordView";
import { NearbyHouseholds } from "../../src/components/answer/NearbyHouseholds";
import { parseTranscribedLines, resetFixtureStore } from "../../src/lib/fixtures/bind";
import { loadScenarios } from "../../src/lib/fixtures/scenarios";
import { resetScriptCursors } from "../../src/lib/fixtures/script";
import { resetSharedMemoryKv } from "../../src/lib/reader/bind";
import type { LookupResult, LookupStarted, ReadResponse, ScanResponse, SegmentOut } from "../../src/lib/reader/types";
import { payloadCoverage } from "../../src/lib/ui/lineAccounting";
import { noPersonLinesText, unreadLinesText } from "../../src/lib/ui/messages";
import { household } from "./recordFixture";

const ED = "31-533";
const VERSIONS = { g: "geo-test", s: "abcd1234" };
const ENV_KEYS = ["READER_FIXTURES", "READER_FIXTURE_WORLD"] as const;
const saved: Record<string, string | undefined> = {};
let fetchSpy: ReturnType<typeof vi.fn>;
let connectSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.READER_FIXTURES = "1";
  process.env.READER_FIXTURE_WORLD = "main";
  resetFixtureStore();
  resetSharedMemoryKv();
  resetScriptCursors();
  fetchSpy = vi.fn(async () => new Response("network", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  connectSpy = vi.spyOn(net.Socket.prototype, "connect");
  for (const m of ["info", "log", "warn"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(connectSpy).not.toHaveBeenCalled();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetFixtureStore();
  resetSharedMemoryKv();
  resetScriptCursors();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const post = (path: string, body: unknown): Request =>
  new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** A scenario's LookupResult, from the reader calls the orchestrator makes. */
async function scenarioResult(id: string): Promise<LookupResult> {
  const s = (await loadScenarios()).scenarios.find((x) => x.id === id);
  if (s === undefined) throw new Error(`no scenario ${id}`);
  expect(s).toMatchObject({ world: "main", eds: [ED] });
  const lr = await lookupPost(post("/api/reader/lookup", { house_number: s.house_number, street: s.street, city: "manhattan", eds: s.eds }));
  expect(lr.status).toBe(200);
  const started = (await lr.json()) as LookupStarted;
  let next = started.next;
  while (next !== null) {
    const sr = await scanPost(post("/api/reader/scan", { lookup_id: started.lookup_id, pages: next.pages }));
    expect(sr.status).toBe(200);
    const body = (await sr.json()) as ScanResponse;
    if (body.result !== undefined) {
      if ((body.read_plan ?? []).length === 0) return body.result;
      const rd = await readPost(post("/api/reader/read", { lookup_id: started.lookup_id, pages: body.read_plan!.slice(0, 4) }));
      expect(rd.status).toBe(200);
      return ((await rd.json()) as ReadResponse).result;
    }
    next = body.next;
  }
  throw new Error("the lookup ended without a result");
}

/** The statement the fixture's coverage data supports for the segment's lines without a Person_Record or suppression. */
function expectedEmptyStatement(seg: SegmentOut, lines: number[]): { attr: string; text: string } {
  // The coverage the server sent with the segment: the lines the Household_Fixture declares it transcribed.
  expect(seg.covered_lines).toEqual(parseTranscribedLines(household));
  const covered = payloadCoverage(seg.covered_lines, seg.status);
  const isCovered = (n: number) => covered !== null && n >= covered.first && n <= covered.last;
  // All three lines get the same coverage answer on this fixture; a split would need two statements.
  expect(new Set(lines.map(isCovered)).size).toBe(1);
  return isCovered(lines[0]!)
    ? { attr: "data-no-person-lines", text: noPersonLinesText(lines) }
    : { attr: "data-unread-lines", text: unreadLinesText(lines) };
}

describe("Line_Accounting on the found Fixture_Data record (74 E 7th St, world main)", () => {
  it("shows lines 1-10 as Person_Rows, line 12 withheld, and 11, 13, 14 with crops under the coverage statement", async () => {
    const result = await scenarioResult("found");
    expect(result.outcome).toBe("found");
    const segs = result.matches.flatMap((m) => m.segments);
    expect(segs).toHaveLength(1);
    const seg = segs[0]!;
    expect(seg).toMatchObject({ ed: ED, first_line: 1, last_line: 14, geometry_source: "detected" });
    expect(seg.suppressed_lines).toEqual([12]);

    // The fixture's facts: which lines hold a Person_Record, and which lines hold neither a person nor a suppression.
    const personLines = seg.persons.map((p) => p.person.line).sort((a, b) => a - b);
    expect(personLines).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const restLines: number[] = [];
    for (let n = seg.first_line; n <= seg.last_line; n++) {
      if (!personLines.includes(n) && !seg.suppressed_lines.includes(n)) restLines.push(n);
    }
    expect(restLines).toEqual([11, 13, 14]);
    const expected = expectedEmptyStatement(seg, restLines);

    render(<RecordView address="74 E 7th St" city="manhattan" result={result} resolve={null} notices={[]} service={null} versions={VERSIONS} />);

    // Lines 1 to 10: Person_Rows, one per line.
    const rows = [...document.querySelectorAll<HTMLElement>("[data-person]")];
    const rowLines = rows.map((r) => Number(/LINE (\d+)/.exec(r.textContent ?? "")?.[1])).sort((a, b) => a - b);
    expect(rowLines).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // Line 12: withheld, stated once, with no crop.
    const withheld = [...document.querySelectorAll<HTMLElement>("[data-withheld-lines]")];
    expect(withheld.map((w) => w.textContent)).toEqual(["1 line withheld on request"]);
    expect(document.body.innerHTML).not.toMatch(/\/api\/reader\/line\/[^"]+\/12(\?|")/);

    // Lines 11, 13, 14: their crops under the statement derived from the coverage data.
    const box = document.querySelector<HTMLElement>(`[${expected.attr}]`);
    expect(box).not.toBeNull();
    expect(box!.querySelector("p")!.textContent).toBe(expected.text);
    const crops = [...box!.querySelectorAll("img")].map((img) => Number(/\/(\d+)(\?|$)/.exec(img.getAttribute("src") ?? "")?.[1]));
    expect(crops).toEqual(restLines);

    // The concrete outcome with the current fixture: it transcribed lines 1 to 10 only, so these lines were not read.
    expect(expected).toEqual({ attr: "data-unread-lines", text: "These lines weren't read: lines 11, 13 and 14" });
    expect(document.querySelector("[data-no-person-lines]")).toBeNull();
    expect(document.querySelector("[data-cannot-show-lines]")).toBeNull();

    // The reader has no field for the page's "No one at home" note (Q15): the record shows no such text.
    expect(document.body.textContent?.toLowerCase()).not.toContain("no one at home");

    // None of lines 11 to 14 is dropped: each sits in exactly one place on the record.
    const shownAt = (n: number): string[] => {
      const out: string[] = [];
      if (rowLines.includes(n)) out.push("person");
      if (n === 12 && withheld.length === 1) out.push("withheld");
      if (crops.includes(n)) out.push("statement");
      return out;
    };
    for (const n of [11, 12, 13, 14]) expect(shownAt(n)).toHaveLength(1);
  });
});

describe("Line_Accounting on the not_found_nearby Fixture_Data (75 E 7th St, world main)", () => {
  it("states house 76's lines 15-30 as unread, not as No_Person_Lines: the fixture transcribed lines 1-10 only", async () => {
    const result = await scenarioResult("not_found_nearby");
    const h76 = result.search_report?.nearby.find((n) => n.house_number_as_written === "76");
    expect(h76).toBeDefined();
    expect(h76).toMatchObject({ ed: ED, first_line: 15, last_line: 30, line_status: "no_persons", covered_lines: [1, 10] });

    render(<NearbyHouseholds nearby={[h76!]} street="E 7th St" versions={VERSIONS} recordPath="/r" />);
    const box = document.querySelector<HTMLElement>("[data-unread-lines]");
    expect(box!.querySelector("p")!.textContent).toBe("These lines weren't read: lines 15–30");
    expect(box!.querySelectorAll("img")).toHaveLength(16);
    expect(document.querySelector("[data-no-person-lines]")).toBeNull();
  });
});
