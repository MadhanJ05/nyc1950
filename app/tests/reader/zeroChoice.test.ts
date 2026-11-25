// Zero-choice lookup, reader side (page-reader Req 23 to 27; experience task 12.6). Offline and free: committed Page_Index,
// committed outlines, and the same `costMicro` function the Spend_Ledger uses. No network, no model call.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_CALLS, DEFAULT_MAX_PAGES } from "../../src/lib/reader/config";
import { costMicro } from "../../src/lib/reader/cost";
import { EMPTY_ALIASES, type InterpretedPage } from "../../src/lib/reader/match";
import { absenceReasons, nearbyPlan, selectNearby, type EdPages } from "../../src/lib/reader/nearby";
import { loadPageIndex } from "../../src/lib/reader/pageIndex";
import { HEADER_MODEL, READ_MODEL, SCAN_MODEL } from "../../src/lib/reader/prompts";
import { parseSearchReport } from "../../src/lib/reader/searchReport";
import type { EffectiveLine, SearchReport } from "../../src/lib/reader/types";

describe("page cap and call cap (Req 23.3, 23.4)", () => {
  it("defaults to 200 pages and 250 calls, 1.25 calls per page", () => {
    expect(DEFAULT_MAX_PAGES).toBe(200);
    expect(DEFAULT_MAX_CALLS).toBe(250);
    expect(DEFAULT_MAX_CALLS / DEFAULT_MAX_PAGES).toBe(1.25);
  });

  it.each(["boston", "manhattan"] as const)("%s: every ED, adjacent pair and adjacent triple fits the page cap (Req 23.4)", async (city) => {
    const index = await loadPageIndex();
    const gj = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "data", `${city}.geojson`), "utf8")) as {
      features: { properties: { ed: string }; geometry: { coordinates: number[][][] } | null }[];
    };
    const pages = (ed: string): number => (index.has(city, ed) ? index.pages(city, ed).length : 0);
    const owners = new Map<string, Set<string>>();
    for (const f of gj.features) {
      if (f.geometry === null) continue;
      for (const [x, y] of f.geometry.coordinates[0]!) {
        const k = `${x.toFixed(5)},${y.toFixed(5)}`;
        (owners.get(k) ?? owners.set(k, new Set()).get(k)!).add(f.properties.ed);
      }
    }
    const shared = new Map<string, number>(); // "a|b" -> shared vertices
    for (const eds of owners.values()) {
      const l = [...eds].sort();
      for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) shared.set(`${l[i]}|${l[j]}`, (shared.get(`${l[i]}|${l[j]}`) ?? 0) + 1);
    }
    const nbrs = new Map<string, string[]>();
    for (const [k, n] of shared) {
      if (n < 2) continue;
      const [a, b] = k.split("|") as [string, string];
      (nbrs.get(a) ?? nbrs.set(a, []).get(a)!).push(b);
      (nbrs.get(b) ?? nbrs.set(b, []).get(b)!).push(a);
    }
    let worst = 0;
    for (const f of gj.features) {
      const a = f.properties.ed;
      const n = (nbrs.get(a) ?? []).map(pages).sort((x, y) => y - x);
      worst = Math.max(worst, pages(a) + (n[0] ?? 0) + (n[1] ?? 0)); // an ED and its two largest neighbours
    }
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThanOrEqual(DEFAULT_MAX_PAGES);
  });
});

describe("worst-case cost per lookup (Req 23.10, 23.11), offline", () => {
  const scan = costMicro(SCAN_MODEL, 2950, 900); // 745 micro-dollars
  const read = costMicro(READ_MODEL, 5550, 2000); // 31,100
  const header = costMicro(HEADER_MODEL, 1600, 80); // 200
  it("prices one call of each kind at the measured token counts", () => {
    expect([scan, read, header]).toEqual([745, 31_100, 200]);
  });
  it("71 uncached pages, no match, 4 nearby pages with one header each: at most $0.20", () => {
    const total = 71 * scan + 4 * (read + header);
    expect(total).toBe(52_895 + 125_200);
    expect(total).toBeLessThanOrEqual(200_000);
  });
  it("200 uncached pages and 8 read pages with one header each: at most $0.42", () => {
    const total = 200 * scan + 8 * (read + header);
    expect(total).toBe(149_000 + 250_400 + 0);
    expect(total).toBeLessThanOrEqual(420_000);
  });
});

// ---------- nearby selection and reasons ----------
const line = (n: number, house: string, street = "E 7 St"): EffectiveLine => ({
  line: n, house, street, written: house !== "", confidence: "high", written_street: street, street_basis: street ? "written" : "none", street_snapped_to: "",
});
const page = (file: string, image_index: number, lines: EffectiveLine[]): InterpretedPage => ({ file, image_index, lines, entries: [] });
const REQ = { house_number: "75", street: "E 7th St", city: "manhattan" } as const;

describe("nearby numbers (Req 25)", () => {
  const eds: EdPages[] = [
    {
      ed: "31-533",
      pages: [
        page("a.jpg", 1, [line(1, "70"), line(2, "70"), line(3, "73"), line(4, "74"), line(5, "76"), line(6, "76"), line(7, "81")]),
        page("b.jpg", 2, [line(1, "77"), line(2, "75A")]),
      ],
    },
  ];
  it("takes 2 below and 2 above, same side of the street first, plus the variant, and reads at most 4 pages", () => {
    const sel = selectNearby(eds, REQ, EMPTY_ALIASES);
    expect(sel.filter((c) => c.relation === "variant").map((c) => c.house)).toEqual(["75A"]);
    expect(sel.filter((c) => c.relation === "below").map((c) => c.house)).toEqual(["73", "74"]); // 73 is the same parity, then 74
    expect(sel.filter((c) => c.relation === "above").map((c) => c.house)).toEqual(["77", "81"]); // same parity first: 81 ranks before 76
    expect(nearbyPlan(sel).length).toBeLessThanOrEqual(4);
    for (const c of sel) expect(c.last_line).toBeGreaterThanOrEqual(c.first_line);
  });
  it("a number far from the requested one does not change the selection (metamorphic)", () => {
    const more: EdPages[] = [{ ed: "31-533", pages: [...eds[0]!.pages, page("c.jpg", 3, [line(1, "999")])] }];
    expect(selectNearby(more, REQ, EMPTY_ALIASES).map((c) => c.house)).toEqual(selectNearby(eds, REQ, EMPTY_ALIASES).map((c) => c.house));
  });
  it("no Address_Line gives no nearby and no page to read", () => {
    const none: EdPages[] = [{ ed: "31-533", pages: [page("a.jpg", 1, [line(1, "7", "W 90 St")])] }];
    expect(selectNearby(none, REQ, EMPTY_ALIASES)).toEqual([]);
    expect(absenceReasons(none, REQ, EMPTY_ALIASES).map((r) => r.code)).toEqual(["street_not_on_pages"]);
  });
  it("only the street's own lines are nearby (Req 25.11)", () => {
    const mixed: EdPages[] = [{ ed: "31-533", pages: [page("a.jpg", 1, [line(1, "74", "W 90 St"), line(2, "76")])] }];
    expect(selectNearby(mixed, REQ, EMPTY_ALIASES).map((c) => c.house)).toEqual(["76"]);
  });
});

describe("absence reasons (Req 26)", () => {
  const mk = (houses: string[], blankAt: number[] = []): EdPages[] => [
    { ed: "31-533", pages: [page("a.jpg", 1, houses.map((h, i) => (blankAt.includes(i + 1) ? line(i + 1, "", "") : line(i + 1, h))))] },
  ];
  it("number_gap, above_highest_number and below_lowest_number follow their predicates", () => {
    expect(absenceReasons(mk(["71", "79"]), REQ, EMPTY_ALIASES).map((r) => r.code)).toEqual(["number_gap"]);
    expect(absenceReasons(mk(["11", "13"]), REQ, EMPTY_ALIASES).map((r) => r.code)).toEqual(["above_highest_number"]);
    expect(absenceReasons(mk(["101", "103"]), REQ, EMPTY_ALIASES).map((r) => r.code)).toEqual(["below_lowest_number"]);
  });
  it("blank_address_lines needs a blank line between two filled lines of a page that holds an Address_Line", () => {
    expect(absenceReasons(mk(["71", "x", "79"], [2]), REQ, EMPTY_ALIASES).map((r) => r.code)).toContain("blank_address_lines");
    expect(absenceReasons(mk(["71", "79", "x"], [3]), REQ, EMPTY_ALIASES).map((r) => r.code)).not.toContain("blank_address_lines");
  });
  it("never emits a reason about renumbering, demolition or later construction", () => {
    const all = [...absenceReasons(mk(["71", "79"]), REQ, EMPTY_ALIASES), ...absenceReasons(mk(["11"]), REQ, EMPTY_ALIASES)];
    expect(JSON.stringify(all)).not.toMatch(/renumber|demolish|construct/i);
  });
});

describe("Search_Report validator (Req 27.3, 27.9)", () => {
  const good: SearchReport = {
    house_number: "5", street: "A St",
    districts: [{ ed: "31-1", place_id: null, total_pages: 3, pages_read: 2, unread: [{ file: "c.jpg", cause: "cap_pages" }] }],
    pages_read: 2, total_pages: 3, stop: "cap_pages",
    unread_by_cause: { fetch_failed: 0, scan_failed: 0, cap_pages: 1, cap_calls: 0, daily_budget: 0 },
    nearby: [], reasons: [], retry: "same_search", message: "m",
  };
  it("round-trips and rejects broken counts", () => {
    expect(parseSearchReport(JSON.parse(JSON.stringify(good)))).toEqual(good);
    expect(parseSearchReport({ ...good, pages_read: 3 })).toBeNull();
    expect(parseSearchReport({ ...good, unread_by_cause: { ...good.unread_by_cause, cap_pages: 0 } })).toBeNull();
    expect(parseSearchReport({ ...good, extra: 1 })).toBeNull();
  });
});
