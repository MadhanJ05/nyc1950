// @vitest-environment jsdom
// Zero-choice answers (experience tasks 12.7 to 12.17): the Not_Found_Answer and Partial_Answer, the progress ledger.
//   Property 16: no search-flow state renders a choice control        Validates: Requirements 36.1, 36.2, 36.5, 36.6, 41.1 to 41.4
//   Property 17: every not-found outcome lists the pages read          Validates: Requirements 37.2, 38.3
//   Property 18: every displayed person carries ED, page and line      Validates: Requirements 37.3 to 37.7, 38.4
//   Property 19: the progress counter is monotonic and equals pages read  Validates: Requirements 6.3, 6.4, 40.1 to 40.4, 40.8
// Feature: experience, Property 16 to 19. No network, no model call.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnswerFrame } from "../../src/components/answer/AnswerFrame";
import { NotPlaced } from "../../src/components/NotPlaced/NotPlaced";
import type { EdProgress, LookupStarted, NearbyHousehold, PersonOut, Progress, SearchReport, UnreadCause } from "../../src/lib/reader/types";
import { UNREAD_CAUSES } from "../../src/lib/reader/types";
import { parseSearchReport } from "../../src/lib/reader/searchReport";
import { ledgerLines, ledgerOf } from "../../src/lib/ui/ledger";
import { answerOf, compressRanges } from "../../src/lib/ui/answer";
import { VERSIONS } from "./recordFixture";
import { choiceControls, roleOf } from "../map/choiceControls";

afterEach(() => cleanup());
const RUNS = process.env.PROPERTY_QUICK === "1" ? { seed: 20261125, numRuns: 20 } : { numRuns: 60 };

const fileOf = (ed: string, i: number): string => `43290879-X-${ed}-${String(i + 1).padStart(4, "0")}.jpg`;
const EDS = ["31-533", "31-534", "15-974", "15-975", "15-131", "15-1300"];

function person(ed: string, file: string, line: number): PersonOut {
  return {
    person: {
      line, surname: "Quinn", given_name: "Ann", surname_from_ditto: false, relationship: "Head", sex: "F", age_as_written: "41",
      birthplace: "Ireland", occupation: "Clerk", industry: "Office", legibility: "clear",
    },
    evidence: {
      ed, file, image_url: `/p/${file}`, image_index: 1, line, line_crop_url: `/api/reader/line/${ed}/${file}/${line}?g=g`,
      line_box_pct: { x: 6, y: 20, w: 46, h: 1.5 }, geometry_source: "detected",
    },
  };
}

interface Gen {
  kind: "not_found" | "partial";
  report: SearchReport;
  started: LookupStarted;
}
const genArb: fc.Arbitrary<Gen> = fc
  .record({
    kind: fc.constantFrom<"not_found" | "partial">("not_found", "partial"),
    sizes: fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 6 }),
    unreadSeed: fc.array(fc.nat(), { minLength: 6, maxLength: 6 }),
    places: fc.boolean(),
    nearbyCount: fc.integer({ min: 0, max: 6 }),
    status: fc.constantFrom<NearbyHousehold["line_status"]>("read", "not_read", "read_failed", "no_persons"),
    stop: fc.constantFrom<SearchReport["stop"]>(null, "daily_budget", "cap_pages"),
  })
  .map(({ kind, sizes, unreadSeed, places, nearbyCount, status, stop }) => {
    const eds = sizes.map((_, i) => EDS[i]!);
    const counts: Record<UnreadCause, number> = { fetch_failed: 0, scan_failed: 0, cap_pages: 0, cap_calls: 0, daily_budget: 0 };
    const districts = sizes.map((n, i) => {
      const k = kind === "partial" ? unreadSeed[i]! % n : 0;
      const unread = Array.from({ length: k }, (_, j) => ({ file: fileOf(eds[i]!, n - 1 - j), cause: UNREAD_CAUSES[(unreadSeed[i]! + j) % 5]! }));
      for (const u of unread) counts[u.cause] += 1;
      return { ed: eds[i]!, place_id: places ? `m_${i % 2}` : null, total_pages: n, pages_read: n - k, unread };
    });
    const total = sizes.reduce((a, b) => a + b, 0);
    const read = districts.reduce((a, d) => a + d.pages_read, 0);
    const nearby: NearbyHousehold[] = Array.from({ length: nearbyCount }, (_, i) => {
      const ed = eds[i % eds.length]!;
      const file = fileOf(ed, 0);
      const persons = status === "read" ? [person(ed, file, i + 1), person(ed, file, i + 2)] : [];
      return {
        relation: i % 2 === 0 ? "below" : "above", house_number_as_written: String(10 + i), numeric_distance: i + 1, same_parity: true, ed, file,
        first_line: i + 1, last_line: i + 2, written_streets: ["E 7th St"], street_snapped_to: "", line_status: status, persons,
        line_evidence: [person(ed, file, i + 1).evidence, person(ed, file, i + 2).evidence], suppressed_lines: [], header: null, also_on: [],
        label: "nearby number, not the address you asked for",
      };
    });
    const report: SearchReport = {
      house_number: "9", street: "E 7th St", districts, pages_read: read, total_pages: total, stop: kind === "partial" ? stop : null,
      unread_by_cause: counts, nearby, reasons: kind === "not_found" ? [{ code: "number_gap", evidence: { a: 8, b: 12 } }] : [],
      retry: kind === "partial" ? "same_search" : "none", message: `We read ${read} of ${total}`,
    };
    const started: LookupStarted = {
      lookup_id: "L", total_pages: total, page_cap: 200,
      eds: districts.map((d) => ({ ed: d.ed, page_count: d.total_pages, pages: Array.from({ length: d.total_pages }, (_, i) => fileOf(d.ed, i)) })),
      next: null,
    };
    return { kind, report, started };
  });

const frame = (g: Gen) =>
  render(
    <AnswerFrame kind={g.kind} address="9 E 7th St" report={g.report} started={g.started} resolve={null} versions={VERSIONS} recordPath="/record/x" onRetry={() => undefined} />,
  );

describe("Property 17: every not-found outcome lists the pages read", () => {
  it("the generated reports are valid, and each answer lists every district with its pages read", () => {
    fc.assert(
      fc.property(genArb, (g) => {
        expect(parseSearchReport(JSON.parse(JSON.stringify(g.report)))).not.toBeNull();
        const { container, unmount } = frame(g);
        const list = container.querySelector("[data-pages-read]")!.textContent!;
        for (const d of g.report.districts) {
          expect(list).toContain(`District ${d.ed}`);
          expect(list).toContain(`${d.pages_read} of ${d.total_pages} pages`);
        }
        unmount();
      }),
      RUNS,
    );
  });

  it("the image ranges are exactly the pages minus the unread ones", () => {
    expect(compressRanges([1, 2, 3, 5, 7, 8])).toBe("1\u20133, 5, 7\u20138");
    const g = fc.sample(genArb, 1)[0]!;
    expect(answerOf({ outcome: g.kind, search_report: g.report, message: "", candidate_eds: [], matches: [], unchecked_pages: [] })?.kind).toBe(g.kind);
  });
});

describe("Property 18: every displayed person carries ED, page and line", () => {
  it("each person row shows its district, line and a Line_Crop", () => {
    fc.assert(
      fc.property(genArb, (g) => {
        const { container, unmount } = frame(g);
        const rows = [...container.querySelectorAll("[data-person]")];
        const expected = g.report.nearby.reduce((n, h) => n + h.persons.length, 0);
        expect(rows.length).toBe(expected);
        for (const row of rows) {
          expect(row.textContent).toMatch(/DISTRICT\s*(31|15)-\d+/i);
          expect(row.textContent).toMatch(/LINE\s*\d+/i);
          expect(row.querySelector("img")).not.toBeNull();
        }
        // A household that was not read shows no person.
        for (const h of g.report.nearby) if (h.line_status !== "read") expect(h.persons).toEqual([]);
        unmount();
      }),
      RUNS,
    );
  });

  it("an answer never shows a person outside a Nearby_Household", () => {
    const g = fc.sample(genArb, 5).find((x) => x.report.nearby.length === 0);
    if (g === undefined) return;
    const { container } = frame(g);
    expect(container.querySelector("[data-person]")).toBeNull();
  });
});

describe("Property 16: no search-flow state renders a choice control", () => {
  // Amended by nyc-map (Req 33.4, 33.5, 33.7): the Map_Controls, Card_Actions, Layers_Control checkboxes,
  // Landmarks_In_View links and Share are excluded by role and accessible name (tests/map/choiceControls.ts); besides
  // them only the Partial_Retry, the Page_Viewer openers of evidence figures and links to other pages are allowed.
  const noChoice = (root: HTMLElement): void => {
    expect(root.querySelector("[data-choice], [aria-pressed], select, [role=radio], [role=listbox], [role=option]")).toBeNull();
    const allowed = (el: Element): boolean => el.hasAttribute("data-partial-retry") || el.closest("figure") !== null || roleOf(el) === "link";
    expect(choiceControls(root, allowed)).toEqual([]);
  };
  it("the answers", () => {
    fc.assert(
      fc.property(genArb, (g) => {
        const { container, unmount } = frame(g);
        noChoice(container);
        expect(container.querySelectorAll("[data-partial-retry]").length).toBe(g.kind === "partial" ? 1 : 0);
        unmount();
      }),
      RUNS,
    );
  });
  it("Not_Placed with the default reason", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { container } = render(<NotPlaced address="1 Nowhere" message="" />);
    noChoice(container);
    log.mockRestore();
  });
});

describe("Property 19: the progress counter is monotonic and equals the pages actually read", () => {
  it("ledger.read is the sum of the server's scanned counts, never lower than before, and no estimate before a response", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 6 }),
        fc.array(fc.integer({ min: 1, max: 16 }), { minLength: 1, maxLength: 30 }),
        fc.integer({ min: 100, max: 5000 }),
        (sizes, steps, msPerStep) => {
          const eds = sizes.map((_, i) => EDS[i]!);
          const started: LookupStarted = {
            lookup_id: "L", total_pages: sizes.reduce((a, b) => a + b, 0), page_cap: 200,
            eds: eds.map((ed, i) => ({ ed, page_count: sizes[i]!, pages: [] })), next: null,
          };
          const scanned = sizes.map(() => 0);
          const timing = { firstScanSentAt: null as number | null, lastScanAt: null as number | null };
          const before = ledgerOf(started, null, eds[0]!, [], null, timing);
          expect(before.read).toBe(0);
          expect(before.etaSeconds).toBeNull();
          let prev = 0;
          let now = 1000;
          timing.firstScanSentAt = now;
          for (const s of steps) {
            const i = scanned.findIndex((n, k) => n < sizes[k]!);
            if (i < 0) break;
            scanned[i] = Math.min(sizes[i]!, scanned[i]! + s);
            now += msPerStep;
            timing.lastScanAt = now;
            const progress: Progress = {
              eds: eds.map((ed, k): EdProgress => ({ ed, page_total: sizes[k]!, scanned: scanned[k]!, complete: scanned[k] === sizes[k], failed: [] })),
              matches_found: 0, current_ed: eds[i]!, finished: false,
            };
            const l = ledgerOf(started, progress, eds[i]!, [], null, timing);
            expect(l.read).toBe(scanned.reduce((a, b) => a + b, 0));
            expect(l.read).toBeGreaterThanOrEqual(prev);
            prev = l.read;
            // The counter shown is the Lookup_Page_Count (several EDs) or the current ED's sheets (one ED).
            const lines = ledgerLines(l);
            if (l.edCount > 1) expect(lines.detail).toContain(`${l.read} of ${Math.min(l.totalPages, 200)} pages`);
            else expect(lines.primary).toContain(`sheet ${l.scanned} of ${l.total}`);
            // The estimate comes only from the counts and the two measured instants.
            const expectedEta = Math.max(0, ((now - 1000) / 1000 / l.read) * (Math.min(l.totalPages, 200) - l.read));
            expect(l.etaSeconds).toBeCloseTo(expectedEta, 6);
          }
        },
      ),
      RUNS,
    );
  });
});

// Feature: nyc-map, task 1.7. Validates: Requirements 3.3 (and 3.1, 3.2 on the real `partial` Fixture_Scenario).
describe("the Partial_Answer says each number once", () => {
  interface PartialScenario {
    id: string;
    address: string;
    script: { lookup: { body: Omit<LookupStarted, "lookup_id"> }; scan: { body: { result?: { outcome: string; search_report?: unknown } } }[] };
  }
  const file = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "ui", "scenarios.json"), "utf8")) as { scenarios: PartialScenario[] };
  const sc = file.scenarios.find((s) => s.id === "partial")!;
  const result = sc.script.scan.map((s) => s.body.result).find((r) => r !== undefined)!;
  const report = parseSearchReport(result.search_report)!;
  const started: LookupStarted = { lookup_id: "L", ...sc.script.lookup.body };
  const count = (text: string, n: number): number => (text.match(new RegExp(`(?<!\\d)${n}(?!\\d)`, "g")) ?? []).length;

  it("outside the Pages_Read_List, pages_read and total_pages each appear exactly once, in the verbatim lead", () => {
    expect(result.outcome).toBe("partial");
    expect(report).not.toBeNull();
    const { container } = render(
      <AnswerFrame kind="partial" address={sc.address} report={report} started={started} resolve={null} versions={VERSIONS} recordPath="/record/x" onRetry={() => undefined} />,
    );
    expect(container.querySelector("[data-answer-message]")!.textContent).toBe(report.message);
    const outside = container.cloneNode(true) as HTMLElement;
    const list = outside.querySelector("[data-pages-read]")!;
    expect(list).not.toBeNull();
    list.remove();
    const text = outside.textContent!;
    expect(count(text, report.pages_read)).toBe(1);
    expect(count(text, report.total_pages)).toBe(1);
    // Req 3.2: the Pages_Read_List per ED, the budget statement and the Partial_Retry stay.
    for (const d of report.districts) expect(list.textContent).toContain(`District ${d.ed}`);
    // nyc-map task 8.6 (Req 55.1): the reading limit is stated once, by the lead or by the budget statement.
    expect(container.textContent!.match(/reading limit was reached/gi)).toHaveLength(1);
    expect(container.querySelectorAll("[data-partial-retry]").length).toBe(1);
  });
});

describe("nyc-map task 8.7: the partial answer's budget sentence, and the miss screen's fonts", () => {
  it("states the reading limit once", async () => {
    const { partialStatements } = await import("../../src/lib/ui/answer");
    expect(partialStatements({ stop: "daily_budget", message: "We read 12 of 30 pages. Today's reading limit was reached." }).budget).toBe(false);
    expect(partialStatements({ stop: "daily_budget", message: "We read 12 of 30 pages." }).budget).toBe(true);
    expect(partialStatements({ stop: "cap_pages", message: "We read 12 of 30 pages." }).budget).toBe(false);
  });

  it("sets the Offline demo body in the Text_Font and only the heading in the Display_Font", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const css = readFileSync(join(__dirname, "..", "..", "src", "components", "PlacementScreen", "PlacementScreen.module.css"), "utf8");
    const tsx = readFileSync(join(__dirname, "..", "..", "src", "components", "FixtureMiss", "FixtureMiss.tsx"), "utf8");
    expect(css).toMatch(/\.leadText \{[^}]*font-family: var\(--f-text\)/);
    expect(css).toMatch(/\.heading \{[^}]*font-family: var\(--f-display\)/);
    expect(tsx).toContain("styles.leadText");
  });
});
