// @vitest-environment jsdom
// SearchApp wiring (experience task 3.13): Home's form starts a Search through the orchestrator, the record shows in
// place of the hero, and the URL becomes the Record_URL with history.pushState. Record mode starts its Search on mount.
// The fetch stub answers the four API routes with a hand-made `found` result; no network and no model call.
//
// Validates: Requirements 5.9, 5.10, 5.11, 8.20, 16.5.
import { RecordSearchApp } from "@/components/SearchApp/RecordSearchApp";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeSearch } from "../../src/components/HomeSearch/HomeSearch";
import { SearchApp } from "../../src/components/SearchApp/SearchApp";
import type { LookupStarted, ScanResponse } from "../../src/lib/reader/types";
import type { ResolveResponse } from "../../src/lib/resolver/types";
import { foundResult, VERSIONS } from "./recordFixture";

const FILE = "43290879-New_York-009353-0008.jpg";
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const resolveBody = {
  status: "confident",
  city: "manhattan",
  candidates: [{ ed: "31-533", quality: "exact", reason: null, basis: "contains", confidence: "high", distance_m: 0, sides: ["E. 7th St"], geometry: null, notes: [] }],
  candidate_total: 1,
  side_point: null,
  tie_break: "none",
  address_exists_today: true,
  map_position: null,
  message: "ok",
} as unknown as ResolveResponse;

const started: LookupStarted = { lookup_id: "L1", total_pages: 1, page_cap: 200, eds: [{ ed: "31-533", page_count: 1, pages: [FILE] }], next: { ed: "31-533", pages: [FILE] } };
const scanned: ScanResponse = {
  lookup_id: "L1",
  progress: { eds: [{ ed: "31-533", page_total: 1, scanned: 1, complete: true, failed: [] }], matches_found: 1, current_ed: null, finished: true },
  next: null,
  // The model-less reader of Fixture_Mode adds this notice to every response, even for a fully cached lookup.
  notices: ["reader_unavailable"],
  result: foundResult(),
};

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async (url: string) => {
    if (url === "/api/resolve") return json(resolveBody);
    if (url === "/api/reader/lookup") return json(started);
    if (url === "/api/reader/scan") return json(scanned);
    return new Response("not found", { status: 404 }); // /suggest/*: the form falls back to a plain field
  });
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

describe("SearchApp home mode", () => {
  it("runs the Search from the form, shows the record and pushes the Record_URL, with no banner for a cached found result", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const user = userEvent.setup();
    render(
      <SearchApp mode="home" versions={VERSIONS}>
        <h1>Hero</h1>
        <HomeSearch />
      </SearchApp>,
    );
    await user.type(screen.getByLabelText("Street address"), "74 E 7th St");
    await user.type(screen.getByLabelText("City or neighborhood"), "Manhattan");
    await user.click(screen.getByRole("button", { name: "Read 1950" }));

    // Map_Home (nyc-map task 10.1): the Record_Panel on the Panel's dark ground.
    await waitFor(() => expect(document.querySelector("[data-record-panel]")).not.toBeNull());
    expect(screen.queryByText("Hero")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." })).toBeTruthy();
    expect(document.querySelectorAll("[data-person]")).toHaveLength(10);
    expect(document.body.textContent).not.toContain("resting");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0]![2]).toBe("/record/manhattan/74-E-7th-St");
    expect(setItem).not.toHaveBeenCalled();
    // nyc-map task 12.2: after the Search, the Record_Panel asks the Lot_Route for the year built.
    await waitFor(() => expect(fetchSpy.mock.calls.map((c) => c[0] as string).filter((u) => u.startsWith("/api"))).toHaveLength(4));
    const urls = fetchSpy.mock.calls.map((c) => c[0] as string).filter((u) => u.startsWith("/api"));
    expect(urls).toEqual(["/api/resolve", "/api/reader/lookup", "/api/reader/scan", "/api/lot?house=74&street=E%207th%20St"]);
  });

  it("shows the progress line with a cancel button while the Search runs, and keeps the form when it is cancelled", async () => {
    fetchSpy.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api")) {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      return new Response("nf", { status: 404 });
    });
    const user = userEvent.setup();
    render(
      <SearchApp mode="home" versions={VERSIONS}>
        <HomeSearch />
      </SearchApp>,
    );
    await user.type(screen.getByLabelText("Street address"), "74 E 7th St");
    await user.click(screen.getByRole("button", { name: "Read 1950" }));
    expect(await screen.findByText("Finding the 1950 district\u2026")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel the search" }));
    expect(screen.queryByText("Finding the 1950 district\u2026")).toBeNull();
    expect((screen.getByLabelText("Street address") as HTMLInputElement).value).toBe("74 E 7th St");
  });
});

describe("SearchApp record mode", () => {
  it("renders the heading at once, then runs the Search of the URL and fills the household area", async () => {
    render(<RecordSearchApp versions={VERSIONS} initial={{ city: "manhattan", address: "74 E 7th St" }} />);
    expect(screen.getByRole("heading", { level: 1, name: "74 E 7th St" })).toBeTruthy();
    await act(async () => {});
    await waitFor(() => expect(document.querySelectorAll("[data-person]")).toHaveLength(10));
    const body = JSON.parse((fetchSpy.mock.calls.find((c) => c[0] === "/api/resolve")![1] as RequestInit).body as string) as Record<string, string>;
    expect(body).toEqual({ address: "74 E 7th St", city: "Manhattan" });
    expect(document.body.textContent).not.toContain("resting");
  });
});
