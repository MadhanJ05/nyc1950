// @vitest-environment jsdom
// Service_State messages (experience tasks 7.4, 7.5): one test per Service_State text and per notice.
//
// Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.9, 28.1.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StatusBanner } from "../../src/components/StatusBanner/StatusBanner";
import type { LookupResult, Notice } from "../../src/lib/reader/types";
import { FETCH_FAILED_TEXT, NOTICE_TEXT, SERVICE_TEXT, TRY_AGAIN } from "../../src/lib/ui/messages";
import type { ServiceKind } from "../../src/lib/ui/orchestrator";
import { localResetTime, nextUtcMidnight, safeFallback, serviceStateModel } from "../../src/lib/ui/serviceState";
import { foundResult } from "./recordFixture";

afterEach(cleanup);

const NOW = new Date("2026-03-10T15:30:00Z");
const flat = (s: string) => s.replace(/\s/g, " ");

function unfinished(pages: { ed: string; file: string; status: "fetch_failed" | "scan_failed" | "unscanned" }[], outcome: LookupResult["outcome"] = "partial"): LookupResult {
  return { ...foundResult(), outcome, matches: [], unchecked_pages: pages };
}

function banner(p: { result?: LookupResult | null; notices?: Notice[]; service?: ServiceKind | null; onRetry?: () => void; fallbackMessage?: string }) {
  return render(
    <StatusBanner result={p.result ?? null} notices={p.notices ?? []} service={p.service ?? null} onRetry={p.onRetry} fallbackMessage={p.fallbackMessage} now={NOW} />,
  );
}
const text = () => flat(document.querySelector("[data-status-banner]")?.textContent ?? "");

describe("the next UTC midnight in the visitor's local time (Req 16.1)", () => {
  it("is the first 00:00 UTC after now, also at exactly midnight", () => {
    expect(nextUtcMidnight(NOW).toISOString()).toBe("2026-03-11T00:00:00.000Z");
    expect(nextUtcMidnight(new Date("2026-03-11T00:00:00Z")).toISOString()).toBe("2026-03-12T00:00:00.000Z");
  });

  it("is written in the visitor's zone with today or tomorrow", () => {
    expect(flat(localResetTime(NOW, { locale: "en-US", timeZone: "America/New_York" }))).toBe("8:00 PM EDT today");
    expect(flat(localResetTime(new Date("2026-03-10T10:00:00Z"), { locale: "en-US", timeZone: "Asia/Tokyo" }))).toBe("9:00 AM GMT+9 tomorrow");
  });
});

describe("Service_State texts", () => {
  it("budget_exhausted: the fixed text, the reset time and the kept results (16.1)", () => {
    banner({ service: "budget_exhausted", result: foundResult() });
    expect(text()).toContain("Today's reading budget is used up. Reading starts again at ");
    expect(text()).toMatch(/\(midnight UTC\)\. What was already read is shown below\./);
    expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
  });

  it("budget_exhausted without a result does not promise results below", () => {
    banner({ service: "budget_exhausted" });
    expect(text()).not.toContain("shown below");
  });

  it("rate_limited: the fixed text and a manual Try again, with no automatic retry (16.4)", async () => {
    const onRetry = vi.fn();
    banner({ service: "rate_limited", onRetry });
    expect(text()).toContain("Too many requests right now. Please wait a minute and try again.");
    expect(onRetry).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("reader_unavailable: the fixed text and Try again, with the cached result kept (16.5)", () => {
    banner({ service: "reader_unavailable", result: foundResult(), onRetry: () => {} });
    expect(text()).toContain("The page reader is resting right now");
    expect(screen.getByRole("button", { name: TRY_AGAIN })).toBeTruthy();
  });

  it("geocoder_unavailable: the fixed text and Try again (16.6)", () => {
    banner({ service: "geocoder_unavailable", onRetry: () => {} });
    expect(text()).toContain("The Census address service isn't answering right now");
    expect(screen.getByRole("button", { name: TRY_AGAIN })).toBeTruthy();
  });

  it("source_unavailable and network_error have their own plain texts", () => {
    banner({ service: "source_unavailable" });
    expect(text()).toBe(SERVICE_TEXT.source_unavailable);
    cleanup();
    banner({ service: "network_error" });
    expect(text()).toBe(SERVICE_TEXT.network_error);
  });

  it("says a state once when the same notice came with it", () => {
    banner({ service: "reader_unavailable", notices: ["reader_unavailable"], result: unfinished([]) });
    expect(text().match(/page reader is resting/g)).toHaveLength(1);
  });
});

describe("notices", () => {
  it("budget_exhausted as a notice carries the reset time too (16.1)", () => {
    banner({ notices: ["budget_exhausted"], result: foundResult() });
    expect(text()).toMatch(/^Today's reading budget is used up\. Reading starts again at .+ \(midnight UTC\)\./);
  });

  it("cap_pages says the search stopped at its page limit and lists the unchecked pages (16.2)", () => {
    const result = unfinished([
      { ed: "31-533", file: "p-0003.jpg", status: "unscanned" },
      { ed: "31-533", file: "p-0004.jpg", status: "unscanned" },
      { ed: "31-534", file: "q-0001.jpg", status: "unscanned" },
    ], "not_found");
    banner({ notices: ["cap_pages"], result });
    expect(text()).toContain(NOTICE_TEXT.cap_pages);
    expect(text()).toContain("District 31-533: 2 pages not checked");
    expect(text()).toContain("31-533: p-0003.jpg, p-0004.jpg");
    expect(text()).toContain("31-534: q-0001.jpg");
  });

  it("cap_calls says the search stopped at its call limit and lists the unchecked pages (16.2)", () => {
    banner({ notices: ["cap_calls"], result: unfinished([{ ed: "15-1029", file: "b-0010.jpg", status: "unscanned" }], "not_found") });
    expect(text()).toContain(NOTICE_TEXT.cap_calls);
    expect(text()).toContain("15-1029: b-0010.jpg");
  });

  it("reader_unavailable as a notice is said for an incomplete result, with Try again (16.5)", () => {
    banner({ notices: ["reader_unavailable"], result: unfinished([{ ed: "31-533", file: "p-0003.jpg", status: "scan_failed" }]), onRetry: () => {} });
    expect(text()).toContain("The page reader is resting right now");
    expect(screen.getByRole("button", { name: TRY_AGAIN })).toBeTruthy();
  });

  it("reader_unavailable as a notice is silent for a complete cached record", () => {
    banner({ notices: ["reader_unavailable"], result: foundResult() });
    expect(document.querySelector("[data-status-banner]")).toBeNull();
  });

  it("header_failed keeps its fixed text", () => {
    banner({ notices: ["header_failed"], result: foundResult() });
    expect(text()).toBe(NOTICE_TEXT.header_failed);
  });
});

describe("unchecked pages", () => {
  it("incomplete: the count per ED and a Try again that starts a new Search (16.3)", async () => {
    const onRetry = vi.fn();
    const result = unfinished([
      { ed: "31-533", file: "a.jpg", status: "scan_failed" },
      { ed: "31-533", file: "b.jpg", status: "unscanned" },
      { ed: "31-534", file: "c.jpg", status: "unscanned" },
    ]);
    banner({ result, onRetry });
    expect(text()).toContain("District 31-533: 2 pages not checked");
    expect(text()).toContain("District 31-534: 1 page not checked");
    expect(document.querySelector("[data-unchecked-files]")).toBeNull(); // no cap notice: counts only
    // The retry of a partial result is the Partial_Retry on the answer (experience Req 38.6), not a banner button.
    expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("fetch_failed: says the National Archives image store did not return the pages (16.7)", () => {
    banner({ result: unfinished([{ ed: "31-533", file: "a.jpg", status: "fetch_failed" }]) });
    expect(FETCH_FAILED_TEXT).toBe("The National Archives image store did not return these pages.");
    expect(text()).toContain(FETCH_FAILED_TEXT);
  });

  it("does not make the fetch_failed statement for pages that failed another way", () => {
    banner({ result: unfinished([{ ed: "31-533", file: "a.jpg", status: "scan_failed" }]) });
    expect(text()).not.toContain("National Archives");
  });
});

describe("API messages are a fallback only (16.9)", () => {
  it("shows the API message when nothing else explains the end of the Search", () => {
    banner({ fallbackMessage: "The address could not be matched." });
    expect(text()).toBe("The address could not be matched.");
  });

  it("does not show it next to a Service_State", () => {
    banner({ service: "rate_limited", fallbackMessage: "429 rate limited" });
    expect(text()).not.toContain("429");
  });

  it("drops a message that looks like a stack trace, code or JSON", () => {
    expect(safeFallback("TypeError: x is undefined\n    at run (file.ts:10:5)")).toBeUndefined();
    expect(safeFallback('{"error":"boom"}')).toBeUndefined();
    expect(safeFallback("x".repeat(300))).toBeUndefined();
    expect(safeFallback("  Something plain.  ")).toBe("Something plain.");
    banner({ fallbackMessage: "Error: boom at /srv/app.js:10:5" });
    expect(document.querySelector("[data-status-banner]")).toBeNull();
  });

  it("model is empty with nothing to say", () => {
    const m = serviceStateModel({ result: foundResult(), notices: [], service: null, now: NOW });
    expect(m.lines).toEqual([]);
    expect(m.unchecked.total).toBe(0);
    expect(m.retry).toBe(false);
  });
});
