// @vitest-environment jsdom
// The Post_1950_Notice examples (nyc-map tasks 12.1, 12.2; Requirements 20.2, 20.3, 20.5, 20.6, 34.3).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnswerFrame } from "@/components/answer/AnswerFrame";
import { RecordPanel } from "@/components/map/RecordPanel";
import { fetchLotYear, lotRoutePath } from "@/lib/lot/lotClient";
import { censusFoundSentence, factsYearLine, postNotice, splitLotAddress } from "@/lib/lot/postNotice";
import type { LookupResult, SearchReport } from "@/lib/reader/types";
import { factRows } from "@/lib/ui/facts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const AT_2012 = { year: 2012, approximate: false, conflict: false };
const AT_1965 = { year: 1965, approximate: false, conflict: false };

describe("texts", () => {
  it("states the exact year after 1950, never 'about', even for a year divisible by 5", () => {
    const r = postNotice(AT_1965, { kind: "record", count: 10, house: "331" })!;
    expect(r.notice).toBe("This building went up in 1965, after the census.");
    expect(r.notice).not.toMatch(/about|around/);
    expect(postNotice({ ...AT_1965, approximate: true }, { kind: "partial" })!.notice).toBe("This building went up in 1965, after the census.");
  });

  it("follows with the census count on a record and with the nearby line on a not-found answer", () => {
    expect(postNotice(AT_2012, { kind: "record", count: 10, house: "331" })!.follow).toBe("In April 1950 the census found ten people at number 331:");
    expect(postNotice(AT_2012, { kind: "record", count: 1, house: "331" })!.follow).toBe("In April 1950 the census found one person at number 331:");
    expect(censusFoundSentence(23, "12")).toBe("In April 1950 the census found 23 people at number 12:");
    expect(postNotice(AT_2012, { kind: "not_found", house: "331", nearby: true })!.follow).toBe(
      "The census pages of April 1950 don't show number 331; here is what they show nearby.",
    );
    expect(postNotice(AT_2012, { kind: "not_found", house: "331", nearby: false })!.follow).toBe("");
  });

  it("gives no text for a conflict, no match, or a year from 1 to 1950", () => {
    expect(postNotice({ ...AT_2012, conflict: true }, { kind: "partial" })).toBeNull();
    expect(postNotice(null, { kind: "partial" })).toBeNull();
    expect(postNotice({ year: 1950, approximate: false, conflict: false }, { kind: "partial" })).toBeNull();
    expect(factsYearLine({ ...AT_2012, conflict: true })).toBe("");
  });

  it("writes the facts line for 1897 and an approximate 1910, and nothing after 1950", () => {
    expect(factsYearLine({ year: 1897, approximate: false, conflict: false })).toBe("Building there today: built 1897 (NYC PLUTO)");
    expect(factsYearLine({ year: 1910, approximate: true, conflict: false })).toBe("Building there today: built about 1910 (NYC PLUTO)");
    expect(factsYearLine(AT_2012)).toBe("");
    const rows = factRows("manhattan", [], { year: 1897, approximate: false, conflict: false });
    expect(rows.at(-1)).toEqual({ key: "built", label: "Building there today", value: "built 1897 (NYC PLUTO)" });
    expect(factRows("manhattan", [], AT_2012).some((r) => r.key === "built")).toBe(false);
  });

  it("splits the Lot_Route parameters from the address", () => {
    expect(splitLotAddress("331 E 6th St")).toEqual({ house: "331", street: "E 6th St" });
    expect(splitLotAddress("74 E 7th St, Manhattan")).toEqual({ house: "74", street: "E 7th St" });
    expect(splitLotAddress("Broadway")).toBeNull();
    expect(lotRoutePath("331 E 6th St")).toBe("/api/lot?house=331&street=E%206th%20St");
  });
});

describe("fetchLotYear", () => {
  it("reads the three fields, and treats { lot: null } and any failure as no match", async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify(AT_2012), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchLotYear("331 E 6th St", { fetch: ok })).toEqual(AT_2012);
    const none = vi.fn(async () => new Response(JSON.stringify({ lot: null }), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchLotYear("331 E 6th St", { fetch: none })).toBeNull();
    const down = vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    expect(await fetchLotYear("331 E 6th St", { fetch: down })).toBeNull();
    const boom = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchLotYear("331 E 6th St", { fetch: boom })).toBeNull();
  });
});

const VERSIONS = { s: "0", r: "0" } as never;
const EMPTY: LookupResult = { outcome: "found", matches: [], message: "" } as unknown as LookupResult;

describe("screens", () => {
  it("puts the notice first on the Record_Panel when the server read a post-1950 lot, with no client request", () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    render(<RecordPanel address="331 E 6th St" city="manhattan" result={EMPTY} resolve={null} notices={[]} service={null} versions={VERSIONS} lot={AT_2012} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This building went up in 2012, after the census.");
    expect(spy).not.toHaveBeenCalled();
  });

  it("asks the Lot_Route on the client and puts the notice first on a Not_Found_Answer", async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify(AT_2012), { status: 200 }));
    vi.stubGlobal("fetch", spy);
    const report = { house_number: "331", message: "Number 331 is not on the pages read.", nearby: [], street: "E 6th St", districts: [], pages_read: 0, total_pages: 0, unread_by_cause: {}, stop: null, retry: "none", reasons: [] } as unknown as SearchReport;
    render(<AnswerFrame kind="not_found" address="331 E 6th St" report={report} started={null} resolve={{ city: "manhattan" } as never} versions={VERSIONS} recordPath="/" />);
    await waitFor(() => expect(document.querySelector("[data-post-notice]")?.textContent).toBe("This building went up in 2012, after the census."));
    expect(spy).toHaveBeenCalledWith("/api/lot?house=331&street=E%206th%20St", expect.anything());
    const header = document.querySelector("[data-answer] header")!;
    expect(header.firstElementChild?.nextElementSibling?.hasAttribute("data-post-notice")).toBe(true);
  });
});
