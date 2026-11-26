// @vitest-environment jsdom
// Couldn't place it, not covered, invalid input, and the zero-choice not-found answer (experience tasks 7.3 and 12.7, Req 15.1 to 15.6, 36, 37).
// The canned Resolve_Responses are the committed Fixture_Scenarios; the fetch stub answers the API routes and counts
// the reader requests. No network, no model call.
//
// Validates: Requirements 15.1, 15.2, 15.3, 15.4, 15.5, 15.6.
import { RecordSearchApp } from "@/components/SearchApp/RecordSearchApp";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeSearch } from "../../src/components/HomeSearch/HomeSearch";
import { SearchApp } from "../../src/components/SearchApp/SearchApp";
import type { LookupResult, LookupStarted, ScanResponse, SearchReport } from "../../src/lib/reader/types";
import type { ResolveResponse } from "../../src/lib/resolver/types";
import { ANSWER_TEXT, EXHIBITION_LINKS, FIXTURE_MISS_TEXT, INVALID_TEXT, NOT_COVERED_TEXT, NOT_PLACED_TEXT, TRY_EXAMPLES, exampleText, notPlacedLead } from "../../src/lib/ui/messages";
import { placementFor, placementOf } from "../../src/lib/ui/placement";
import { VERSIONS } from "./recordFixture";

interface Scenario {
  id: string;
  address: string;
  city: string;
  resolve: ResolveResponse;
}
const scenarios = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "ui", "scenarios.json"), "utf8")).scenarios as Scenario[];
const scenario = (id: string): Scenario => scenarios.find((s) => s.id === id)!;

const FILE = "43290879-New_York-009353-0008.jpg";
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let resolveBodies: Record<string, unknown>[];
let readerCalls: string[];
let resolveAnswer: (body: Record<string, unknown>) => Response;

beforeEach(() => {
  resolveBodies = [];
  readerCalls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/resolve") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        resolveBodies.push(body);
        return resolveAnswer(body);
      }
      if (url.startsWith("/api/reader/")) {
        readerCalls.push(url);
        if (url === "/api/reader/lookup") {
          return json({ lookup_id: "L1", total_pages: 1, page_cap: 200, eds: [{ ed: "31-2165", page_count: 1, pages: [FILE] }], next: { ed: "31-2165", pages: [FILE] } } satisfies LookupStarted);
        }
        if (url === "/api/reader/scan") {
          const report: SearchReport = {
            house_number: "1", street: "Arden St",
            districts: [{ ed: "31-2165", place_id: null, total_pages: 1, pages_read: 1, unread: [] }],
            pages_read: 1, total_pages: 1, stop: null,
            unread_by_cause: { fetch_failed: 0, scan_failed: 0, cap_pages: 0, cap_calls: 0, daily_budget: 0 },
            nearby: [], reasons: [{ code: "street_not_on_pages", evidence: {} }], retry: "none",
            message: "We read all 1 pages of the 1950 district around 1 Arden St and didn't find number 1.",
          };
          const result: LookupResult = { outcome: "not_found", message: report.message, candidate_eds: ["31-2165"], matches: [], unchecked_pages: [], search_report: report };
          return json({
            lookup_id: "L1",
            progress: { eds: [{ ed: "31-2165", page_total: 1, scanned: 1, complete: true, failed: [] }], matches_found: 0, current_ed: null, finished: true },
            next: null,
            notices: [],
            result,
          } satisfies ScanResponse);
        }
      }
      return new Response("nf", { status: 404 });
    }),
  );
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

const home = () =>
  render(
    <SearchApp mode="home" versions={VERSIONS}>
      <h1>Hero</h1>
      <HomeSearch />
    </SearchApp>,
  );

async function submit(address: string, city = "") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Street address"), address);
  if (city) await user.type(screen.getByLabelText("City or neighborhood"), city);
  await user.click(screen.getByRole("button", { name: "Read 1950" }));
  return user;
}

const answerWith = (resolve: ResolveResponse, status = 200) => {
  resolveAnswer = () => json(resolve, status);
};
const noPerson = () => expect(document.querySelector("[data-person], [data-household], [data-record], [data-evidence], img")).toBeNull();

describe("placementFor (Req 15.1 to 15.3, 36)", () => {
  const base = scenario("not_placed").resolve;
  const report = (outcome: "not_found" | "partial"): Pick<LookupResult, "outcome" | "matches" | "search_report"> => ({
    outcome,
    matches: [],
    search_report: { house_number: "1", street: "A St", districts: [], pages_read: 0, total_pages: 0, stop: null, unread_by_cause: { fetch_failed: 0, scan_failed: 0, cap_pages: 0, cap_calls: 0, daily_budget: 0 }, nearby: [], reasons: [], retry: "none", message: "m" },
  });
  it("maps each resolver status to its screen", () => {
    expect(placementFor(null, base)).toMatchObject({ kind: "not_placed", message: base.message });
    expect(placementFor(null, { ...base, status: "not_covered" })).toEqual({ kind: "not_covered" });
    expect(placementFor(null, { ...base, status: "invalid_request", invalid_fields: ["zip"] })).toEqual({ kind: "invalid", fields: ["zip"] });
  });

  it("every not_found is the Not_Found_Answer and every partial the Partial_Answer, whatever the number of Candidates", () => {
    const c = scenario("multi_place_washington").resolve.candidates;
    for (const n of [1, 2, 3, 6]) {
      const r: ResolveResponse = { ...base, status: "candidates", candidates: Array.from({ length: n }, (_, i) => c[i % c.length]!) };
      expect(placementFor(report("not_found"), r)).toMatchObject({ kind: "not_found" });
      expect(placementFor(report("partial"), r)).toMatchObject({ kind: "partial" });
    }
    expect(placementFor({ ...report("not_found"), matches: [{} as never] }, { ...base, status: "confident" })).toBeNull();
  });

  it("an unknown resolver status is a not_placed screen with the default reason, never a choice (Req 36.5)", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect(placementFor(null, { ...base, status: "something_new" as never, message: "" })).toEqual({ kind: "not_placed", message: "" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("unexpected_status"));
    log.mockRestore();
  });

  it("a Search that is still running has no screen", () => {
    expect(placementOf({ phase: "scanning", result: null, resolve: base })).toBeNull();
    expect(placementOf(null)).toBeNull();
  });

  it("property: the three placement statuses give their screen whatever the outcome", () => {
    const outcomes = fc.constantFrom<"not_found" | "partial" | null>(null, "not_found", "partial");
    fc.assert(
      fc.property(fc.constantFrom("not_placed", "not_covered", "invalid_request"), outcomes, fc.integer({ min: 0, max: 6 }), (status, outcome, n) => {
        const cands = scenario("multi_place_washington").resolve.candidates;
        const r = { ...base, status, candidates: Array.from({ length: n }, (_, i) => cands[i % cands.length]!) } as ResolveResponse;
        const p = placementFor(outcome === null ? null : report(outcome), r);
        expect(p?.kind).toBe(status === "not_placed" ? "not_placed" : status === "not_covered" ? "not_covered" : "invalid");
      }),
      process.env.PROPERTY_QUICK === "1" ? { seed: 20261124, numRuns: 25 } : { numRuns: 100 },
    );
  });
});

describe("not_placed (Req 15.1, 15.6)", () => {
  it("builds one lead: the message without its opening sentence, else the default reason", () => {
    expect(notPlacedLead("We couldn't place this address. No 1950 district names this street.")).toBe("No 1950 district names this street.");
    expect(notPlacedLead("We couldn't place this address.")).toBe(NOT_PLACED_TEXT.defaultReason);
    expect(notPlacedLead("")).toBe(NOT_PLACED_TEXT.defaultReason);
  });

  it("shows the heading, the resolver message and links to both Exhibition_Pages, with no person and no reader request", async () => {
    const s = scenario("not_placed");
    answerWith(s.resolve);
    home();
    await submit(s.address, s.city);
    await screen.findByRole("heading", { name: NOT_PLACED_TEXT.heading });
    expect(screen.queryByText("Hero")).toBeNull();
    expect(screen.getByText(notPlacedLead(s.resolve.message))).toBeTruthy();
    expect(document.querySelectorAll(`[data-resolve-message]`)).toHaveLength(1);
    expect(notPlacedLead(s.resolve.message)).not.toMatch(/couldn.t place/i);
    const links = within(document.querySelector("[data-exhibition-links]") as HTMLElement).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual(EXHIBITION_LINKS.map((l) => [l.label, l.href]));
    expect(screen.getByText(NOT_PLACED_TEXT.kind)).toBeTruthy();
    noPerson();
    expect(readerCalls).toEqual([]);
  });

  it("\"Try another address\" shows the hero and the form again, without repeating the API message", async () => {
    const s = scenario("not_placed");
    answerWith(s.resolve);
    home();
    const user = await submit(s.address, s.city);
    await user.click(await screen.findByRole("button", { name: NOT_PLACED_TEXT.anotherAddress }));
    expect(screen.getByText("Hero")).toBeTruthy();
    expect(screen.queryByText(notPlacedLead(s.resolve.message))).toBeNull();
  });

  it("shows it in record mode too", async () => {
    const s = scenario("not_placed");
    answerWith(s.resolve);
    render(<RecordSearchApp versions={VERSIONS} initial={{ city: "manhattan", address: s.address }} />);
    await screen.findByRole("heading", { name: NOT_PLACED_TEXT.heading });
    expect(document.querySelector("[data-record]")).toBeNull();
  });
});

describe("not_found over one Candidate (Req 36.1, 37)", () => {
  it("shows the Not_Found_Answer with the report's own message and the pages read, and no picker", async () => {
    const c = scenario("multi_place_washington").resolve.candidates[0]!;
    const cand = { ...c, ed: "31-2165" };
    answerWith({ ...scenario("not_placed").resolve, status: "confident", candidates: [cand], candidate_total: 1, message: "" });
    home();
    await submit("1 Arden St", "Manhattan");
    await screen.findByRole("heading", { name: ANSWER_TEXT.headingNotFound });
    expect(document.querySelector("[data-answer-message]")!.textContent).toContain("We read all 1 pages");
    expect(document.querySelector("[data-pages-read]")!.textContent).toContain("District 31-2165 \u00b7 1 of 1 pages");
    expect(document.querySelector("[data-searched-districts]")).not.toBeNull();
    expect(document.querySelector("[data-choice], [aria-pressed]")).toBeNull();
    expect(readerCalls).toContain("/api/reader/lookup");
    noPerson();
  });
});

describe("not_covered (Req 15.3)", () => {
  it("shows the sentence and the two Try_Chips, and starts no reader request", async () => {
    const s = scenario("not_covered");
    answerWith(s.resolve);
    home();
    await submit(s.address, s.city);
    await screen.findByRole("heading", { name: NOT_COVERED_TEXT.heading });
    expect(NOT_COVERED_TEXT.heading).toBe("We only cover Manhattan and Boston for now");
    const chips = within(document.querySelector("[data-try-chips]") as HTMLElement).getAllByRole("button");
    expect(chips.map((b) => b.textContent)).toEqual(TRY_EXAMPLES.map(exampleText));
    expect(readerCalls).toEqual([]); // the spy: no /api/reader/* request at all
    expect(resolveBodies).toHaveLength(1);
    noPerson();
  });

  it("a chip starts a new Search for its example", async () => {
    const s = scenario("not_covered");
    resolveAnswer = (b) => (b.city === "Manhattan" ? json({ ...scenario("not_placed").resolve }) : json(s.resolve));
    home();
    const user = await submit(s.address, s.city);
    await user.click(await screen.findByRole("button", { name: exampleText(TRY_EXAMPLES[0]) }));
    await waitFor(() => expect(resolveBodies).toHaveLength(2));
    expect(resolveBodies[1]).toEqual({ address: TRY_EXAMPLES[0].address, city: TRY_EXAMPLES[0].city });
    await screen.findByRole("heading", { name: NOT_PLACED_TEXT.heading });
  });
});

describe("fixture_miss (Req 24.7)", () => {
  const missResponse = (): ResolveResponse => ({ ...scenario("geocoder_unavailable").resolve, fixture_miss: true });

  it("placementFor gives the fixture_miss screen only when the flag is set", () => {
    expect(placementFor(null, missResponse())).toEqual({ kind: "fixture_miss" });
    expect(placementFor(null, scenario("geocoder_unavailable").resolve)).toBeNull();
  });

  it("shows the Offline demo text, one example search and the way back, with no reader request and no service banner", async () => {
    answerWith(missResponse(), 503);
    home();
    await submit("1 Nowhere Ave", "Manhattan");
    await screen.findByRole("heading", { name: "Offline demo" });
    expect(FIXTURE_MISS_TEXT.body).toBe(
      "This copy of the app runs on recorded data, so it only knows the addresses recorded for the demo. Try 74 E 7th St, Manhattan.",
    );
    expect(document.querySelector("[data-fixture-miss]")?.textContent).toBe(FIXTURE_MISS_TEXT.body);
    expect(screen.getByRole("button", { name: FIXTURE_MISS_TEXT.trySearch })).toBeTruthy();
    expect(screen.getByRole("button", { name: FIXTURE_MISS_TEXT.anotherAddress })).toBeTruthy();
    expect(document.querySelector("[data-service-state]")).toBeNull();
    expect(document.body.textContent).not.toContain("isn't answering");
    expect(readerCalls).toEqual([]);
    noPerson();
  });

  it("the example button starts a Search for 74 E 7th St, Manhattan", async () => {
    resolveAnswer = (b) => (b.address === "74 E 7th St" ? json({ ...scenario("not_placed").resolve }) : json(missResponse(), 503));
    home();
    const user = await submit("1 Nowhere Ave", "Manhattan");
    await user.click(await screen.findByRole("button", { name: FIXTURE_MISS_TEXT.trySearch }));
    await waitFor(() => expect(resolveBodies).toHaveLength(2));
    expect(resolveBodies[1]).toEqual({ address: "74 E 7th St", city: "Manhattan" });
  });
});

describe("multi_place (Req 36.3): no choice is offered", () => {
  it("starts the Lookup itself with every Candidate and its Place tag, and ends on one answer", async () => {
    const s = scenario("multi_place_washington");
    answerWith(s.resolve);
    let lookupBody: Record<string, unknown> | null = null;
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/reader/lookup") lookupBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return inner(url, init);
    }));
    home();
    await submit(s.address, s.city);
    await screen.findByRole("heading", { name: ANSWER_TEXT.headingNotFound });
    expect(lookupBody!.eds).toEqual(s.resolve.candidates.map((c) => c.ed));
    expect((lookupBody!.places as (string | null)[]).length).toBe(s.resolve.candidates.length);
    expect(document.querySelector("[data-choice], [aria-pressed], select, [role=radio]")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\b(pick|choose|select one)\b/i);
  });
});

describe("invalid_request (Req 15.4)", () => {
  const invalid = (fields: ("address" | "city" | "zip")[]): ResolveResponse => ({
    ...scenario("not_placed").resolve,
    status: "invalid_request",
    city: null,
    message: "The API says: bad input.",
    invalid_fields: fields,
  });

  it("shows an inline error on each named field, keeps the input, and does not repeat the API message", async () => {
    resolveAnswer = () => json(invalid(["address", "zip"]), 400);
    home();
    await submit("1 Arden St", "10003");
    const street = screen.getByLabelText("Street address") as HTMLInputElement;
    const city = screen.getByLabelText("City or neighborhood") as HTMLInputElement;
    await waitFor(() => expect(screen.getByText(INVALID_TEXT.address)).toBeTruthy());
    expect(screen.getByText(INVALID_TEXT.zip)).toBeTruthy();
    expect(screen.queryByText(INVALID_TEXT.city)).toBeNull();
    expect(street.value).toBe("1 Arden St");
    expect(city.value).toBe("10003");
    expect(street.getAttribute("aria-invalid")).toBe("true");
    expect(city.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Hero")).toBeTruthy(); // the form stays where it was
    expect(screen.queryByText("The API says: bad input.")).toBeNull();
    expect(readerCalls).toEqual([]);
    noPerson();
  });

  it("an inline error clears when that field is edited", async () => {
    resolveAnswer = () => json(invalid(["city"]), 400);
    home();
    const user = await submit("1 Arden St", "Atlantis");
    await waitFor(() => expect(screen.getByText(INVALID_TEXT.city)).toBeTruthy());
    await user.type(screen.getByLabelText("City or neighborhood"), "x");
    expect(screen.queryByText(INVALID_TEXT.city)).toBeNull();
  });
});
