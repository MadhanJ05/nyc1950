// @vitest-environment jsdom
// The District_Picker (experience task 7.2, Req 14.1 to 14.6): when it is shown, the one map with every outline labelled
// by ED, the list with Sides as written, the why-sentence, "Try reading again", no person, and selection by keyboard.
// Hand-made districts and results; the fetch stub answers the four API routes. No network, no model call.
//
// Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.6.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DistrictPicker } from "../../src/components/DistrictPicker/DistrictPicker";
import { HomeSearch } from "../../src/components/HomeSearch/HomeSearch";
import { SearchApp } from "../../src/components/SearchApp/SearchApp";
import type { LookupResult, LookupStarted, ScanResponse } from "../../src/lib/reader/types";
import type { Candidate, ResolveResponse } from "../../src/lib/resolver/types";
import { PICKER_TEXT } from "../../src/lib/ui/messages";
import { pickerFor } from "../../src/lib/ui/picker";
import { VERSIONS } from "./recordFixture";

const square = (lon: number, lat: number): Candidate["geometry"] => ({
  type: "Polygon",
  coordinates: [[[lon, lat], [lon + 0.002, lat], [lon + 0.002, lat + 0.002], [lon, lat + 0.002], [lon, lat]]],
});
const cand = (ed: string, sides: string[], geometry: Candidate["geometry"]): Candidate => ({
  ed,
  quality: "exact",
  reason: null,
  basis: "contains",
  confidence: "medium",
  distance_m: 0,
  sides,
  geometry,
  notes: [],
});
const A = cand("31-2165", ["E. 2nd St", "Avenue A", "E. 3rd St", "Avenue B"], square(-73.985, 40.722));
const B = cand("31-2164", ["E. 3rd St", "Avenue A", "E. 4th St", "Avenue B"], square(-73.985, 40.7245));
const C = cand("31-2163", ["E. 4th St", "Avenue A"], null);

const resolveOf = (candidates: Candidate[]): ResolveResponse =>
  ({
    status: "candidates",
    city: "manhattan",
    candidates,
    candidate_total: candidates.length,
    side_point: null,
    tie_break: "none",
    address_exists_today: true,
    map_position: { kind: "point", lat: 40.7235, lon: -73.984 },
    message: "",
  }) as unknown as ResolveResponse;

const resultOf = (over: Partial<LookupResult>): LookupResult => ({
  outcome: "not_found",
  message: "",
  candidate_eds: ["31-2165", "31-2164"],
  matches: [],
  unchecked_pages: [],
  ...over,
});

const ADDRESS = "1 Arden St";

describe("pickerFor (Req 14.1)", () => {
  const two = resolveOf([A, B]);
  it("is shown for not_found and for incomplete with 2 to 4 Candidates and no match", () => {
    expect(pickerFor(ADDRESS, resultOf({}), two)?.kind).toBe("not_found");
    expect(pickerFor(ADDRESS, resultOf({ outcome: "incomplete" }), resolveOf([A, B, C]))?.kind).toBe("incomplete");
    expect(pickerFor(ADDRESS, resultOf({}), resolveOf([A, B, C, A]))?.candidates).toHaveLength(4);
  });

  it("is not shown for 1 or 5 Candidates, another outcome, a match, or no result", () => {
    expect(pickerFor(ADDRESS, resultOf({}), resolveOf([A]))).toBeNull();
    expect(pickerFor(ADDRESS, resultOf({}), resolveOf([A, B, C, A, B]))).toBeNull();
    expect(pickerFor(ADDRESS, resultOf({ outcome: "found" }), two)).toBeNull();
    expect(pickerFor(ADDRESS, resultOf({ outcome: "budget_exhausted" }), two)).toBeNull();
    expect(pickerFor(ADDRESS, resultOf({ matches: [{} as never] }), two)).toBeNull();
    expect(pickerFor(ADDRESS, null, two)).toBeNull();
  });
});

describe("DistrictPicker", () => {
  const view = (over: { result?: Partial<LookupResult>; cands?: Candidate[]; onReread?: (ed: string) => void } = {}) => {
    const resolve = resolveOf(over.cands ?? [A, B]);
    const picker = pickerFor(ADDRESS, resultOf(over.result ?? {}), resolve)!;
    return render(<DistrictPicker address={ADDRESS} city="manhattan" picker={picker} resolve={resolve} onReread={over.onReread ?? (() => {})} />);
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nf", { status: 404 }))); // no map tile: outlines and labels remain
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("draws every outline on one map, each labelled with its ED, and lists each with its Sides as written (14.2)", async () => {
    const { container } = view({ cands: [A, B, C] });
    await screen.findByRole("img", { name: /31-2165/ });
    expect(container.querySelectorAll("svg")).toHaveLength(1);
    expect(container.querySelectorAll("[data-map] [data-ed]")).toHaveLength(2); // C has no outline to draw
    const labels = [...container.querySelectorAll("[data-map] .ref")].map((l) => l.textContent);
    expect(labels).toEqual(expect.arrayContaining(["31-2165", "31-2164"]));
    const items = within(screen.getByRole("list", { name: PICKER_TEXT.listLabel })).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]!.textContent).toContain("District 31-2165");
    expect(items[0]!.textContent).toContain("E. 2nd St \u00b7 Avenue A \u00b7 E. 3rd St \u00b7 Avenue B");
    // A district without an outline says so, and its Sides appear once (in the list).
    expect(items[2]!.textContent).toContain("couldn't be rebuilt");
    expect(container.textContent!.split("E. 4th St \u00b7 Avenue A").length - 1).toBe(1);
  });

  it("says why it is shown: the address for not_found, the number of unchecked pages for incomplete (14.3)", () => {
    view();
    expect(screen.getByText("We read every page of these districts and didn't find house number 1 on street Arden St.")).toBeTruthy();
    cleanup();
    view({ result: { outcome: "incomplete", unchecked_pages: [{ ed: "31-2165", file: "a.jpg", status: "fetch_failed" }, { ed: "31-2165", file: "b.jpg", status: "scan_failed" }, { ed: "31-2164", file: "c.jpg", status: "unscanned" }] } });
    expect(document.querySelector("[data-picker-why]")!.textContent).toMatch(/^3 pages couldn't be checked/);
    cleanup();
    view({ result: { outcome: "incomplete", unchecked_pages: [{ ed: "31-2165", file: "a.jpg", status: "fetch_failed" }] } });
    expect(document.querySelector("[data-picker-why]")!.textContent).toMatch(/^1 page couldn't be checked/);
  });

  it("names the one district a re-reading Search read, not 'these districts' (14.3)", () => {
    view({ result: { candidate_eds: ["31-2164"] } });
    expect(document.querySelector("[data-picker-why]")!.textContent).toBe("We read every page of district 31-2164 and didn't find house number 1 on street Arden St.");
  });

  it("offers \"Try reading again\" only for a district with unchecked pages, and starts a Search over that ED (14.4)", async () => {
    const onReread = vi.fn();
    view({ onReread, result: { outcome: "incomplete", unchecked_pages: [{ ed: "31-2164", file: "c.jpg", status: "unscanned" }] } });
    const buttons = screen.getAllByRole("button", { name: /Try reading again/ });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe("Try reading again");
    expect(buttons[0]!.closest("li")!.getAttribute("data-ed")).toBe("31-2164");
    await userEvent.setup().click(buttons[0]!);
    expect(onReread).toHaveBeenCalledWith("31-2164");
  });

  it("shows no person, household or name (14.5)", async () => {
    const { container } = view({ result: { outcome: "incomplete", unchecked_pages: [{ ed: "31-2164", file: "c.jpg", status: "unscanned" }] } });
    await screen.findByRole("img", { name: /31-2165/ });
    expect(container.querySelector("[data-person], [data-household], [data-evidence], img")).toBeNull();
    expect(screen.queryByText(/household|age \d|born/i)).toBeNull();
  });

  it("selects a district from the list by keyboard: aria-pressed, and its outline is highlighted on the map (14.6)", async () => {
    const user = userEvent.setup();
    const { container } = view();
    await screen.findByRole("img", { name: /31-2165/ });
    const buttons = screen.getAllByRole("button");
    expect(buttons.every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(container.querySelector("[data-selected]")).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(buttons[0]);
    await user.keyboard("{ArrowDown}"); // arrows do nothing special; Tab walks the list
    await user.tab();
    expect(document.activeElement).toBe(buttons[1]);
    await user.keyboard("{Enter}");
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelectorAll("[data-selected]")).toHaveLength(1);
    expect(container.querySelector("[data-selected]")!.getAttribute("data-ed")).toBe("31-2164");
    await user.keyboard(" "); // pressing again clears it
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("[data-selected]")).toBeNull();
  });
});

describe("SearchApp with the District_Picker (Req 14.1, 14.4)", () => {
  const FILE = "43290879-New_York-009353-0008.jpg";
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const started = (eds: string[]): LookupStarted => ({
    lookup_id: "L1",
    eds: eds.map((ed) => ({ ed, page_count: 1, pages: [FILE] })),
    next: { ed: eds[0]!, pages: [FILE] },
  });
  const scanned = (eds: string[], result: LookupResult): ScanResponse => ({
    lookup_id: "L1",
    progress: { eds: eds.map((ed) => ({ ed, page_total: 1, scanned: 1, complete: true, failed: [] })), matches_found: 0, current_ed: null, finished: true },
    next: null,
    notices: [],
    result,
  });
  let lookups: { eds: string[] }[];

  beforeEach(() => {
    lookups = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/resolve") return json(resolveOf([A, B]));
        if (url === "/api/reader/lookup") {
          const body = JSON.parse(String(init?.body)) as { eds: string[] };
          lookups.push(body);
          return json(started(body.eds));
        }
        if (url === "/api/reader/scan") {
          // The first Search could not check one page of 31-2164; the Search over 31-2164 alone reads it all.
          const first = lookups.length === 1;
          const eds = lookups[lookups.length - 1]!.eds;
          return json(
            scanned(eds, resultOf(first ? { outcome: "incomplete", candidate_eds: eds, unchecked_pages: [{ ed: "31-2164", file: FILE, status: "fetch_failed" }] } : { candidate_eds: eds })),
          );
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

  it("shows the picker in place of the hero, and \"Try reading again\" runs a Search over that ED only", async () => {
    const user = userEvent.setup();
    render(
      <SearchApp mode="home" versions={VERSIONS}>
        <h1>Hero</h1>
        <HomeSearch />
      </SearchApp>,
    );
    await user.type(screen.getByLabelText("Street address"), ADDRESS);
    await user.type(screen.getByLabelText("City or neighborhood"), "Manhattan");
    await user.click(screen.getByRole("button", { name: "Read 1950" }));

    await waitFor(() => expect(document.querySelector("[data-district-picker]")).not.toBeNull());
    expect(screen.queryByText("Hero")).toBeNull();
    expect(lookups[0]!.eds).toEqual(["31-2165", "31-2164"]);
    expect(document.querySelector("[data-picker-why]")!.textContent).toMatch(/^1 page couldn't be checked/);

    await user.click(screen.getByRole("button", { name: "Try reading again: district 31-2164" }));
    await waitFor(() => expect(lookups).toHaveLength(2));
    expect(lookups[1]!.eds).toEqual(["31-2164"]);
    await waitFor(() => expect(document.querySelector("[data-picker-why]")?.textContent).toContain("every page of district 31-2164"));
    expect(screen.queryByRole("button", { name: /Try reading again/ })).toBeNull();
  });

  it("shows the picker in record mode too", async () => {
    render(<SearchApp mode="record" versions={VERSIONS} initial={{ city: "manhattan", address: ADDRESS }} />);
    await act(async () => {});
    await waitFor(() => expect(document.querySelector("[data-district-picker]")).not.toBeNull());
    expect(document.querySelector("[data-record]")).toBeNull();
  });
});
