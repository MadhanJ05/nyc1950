// @vitest-environment jsdom
// The calm ledger (nyc-map task 1.8): ledgerLines' primary and detail texts, and the two-line LedgerLine and
// ProgressLine. Validates: Requirements 4.1, 4.2, 4.3, 4.5. No network, no model call.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LedgerLine } from "../../src/components/LedgerLine/LedgerLine";
import { ProgressLine } from "../../src/components/ProgressLine/ProgressLine";
import { ledgerLines, type Ledger } from "../../src/lib/ui/ledger";

afterEach(cleanup);

const base: Ledger = {
  ed: "31-533", scanned: 0, total: 35, sides: ["E. 7th", "1st Ave.", "E. 8th", "2nd Ave."], edIndex: 1, edCount: 1,
  placeLabel: null, read: 0, totalPages: 35, pageCap: 200, failed: 0, etaSeconds: null,
};
const several = (over: Partial<Ledger>): Ledger =>
  ({ ...base, ed: "15-974", edCount: 2, total: 37, totalPages: 69, placeLabel: "South End", ...over });

describe("ledgerLines", () => {
  it("one ED: the sheet counter, then the estimate and the failed pages on the detail line", () => {
    // nyc-map task 8.5: no "sheet 0"; the sheets are counted until the first one is finished.
    expect(ledgerLines(base)).toEqual({ primary: "District 31-533 \u00b7 35 sheets", detail: null });
    expect(ledgerLines({ ...base, scanned: 18, read: 18, etaSeconds: 140 })).toEqual({
      primary: "District 31-533 \u00b7 sheet 18 of 35",
      detail: "About 3 minutes left",
    });
    expect(ledgerLines({ ...base, scanned: 18, read: 18, failed: 2, etaSeconds: 30 }).detail).toBe("Less than a minute left \u00b7 2 couldn't be read");
  });

  it("several EDs: the district position, the Lookup_Page_Count with the total, no Place_Label and no Sides", () => {
    const l = ledgerLines(several({ scanned: 16, read: 16, etaSeconds: 130 }));
    expect(l).toEqual({ primary: "District 15-974 \u00b7 1 of 2 districts", detail: "16 of 69 pages \u00b7 About 3 minutes left" });
    expect(`${l.primary} ${l.detail}`).not.toMatch(/South End|Bounded|E\. 7th/);
  });

  it("before the first scan response: the count alone, the few-minutes sentence from 100 pages, the cap sentence", () => {
    expect(ledgerLines(several({})).detail).toBe("0 of 69 pages");
    expect(ledgerLines(several({ totalPages: 171 })).detail).toBe("0 of 171 pages \u00b7 This can take a few minutes");
    expect(ledgerLines(several({ totalPages: 250 })).detail).toBe("We'll read up to 200 of 250 pages");
  });

  it("the counter respects the page cap, and the failed count wins over the estimate when both do not fit", () => {
    expect(ledgerLines(several({ totalPages: 250, read: 38, etaSeconds: 90 })).detail).toBe("38 of 200 pages \u00b7 About 2 minutes left");
    expect(ledgerLines(several({ read: 35, failed: 2, etaSeconds: 200 })).detail).toBe("35 of 69 pages \u00b7 2 couldn't be read");
  });
});

describe("LedgerLine and ProgressLine", () => {
  const scanning = { phase: "scanning" as const, ledger: { ...base, scanned: 18, read: 18, etaSeconds: 140 } };

  it("render the primary line and one detail line, without the Sides", () => {
    for (const ui of [<LedgerLine key="l" state={scanning} found={null} />, <ProgressLine key="p" state={scanning} onCancel={() => {}} />]) {
      const { container, unmount } = render(ui);
      expect(container.querySelector("[data-ledger-primary]")!.textContent).toBe("District 31-533 \u00b7 sheet 18 of 35");
      expect(container.querySelector("[data-ledger-detail]")!.textContent).toBe("About 3 minutes left");
      expect(container.textContent).not.toContain("Bounded by");
      unmount();
    }
  });

  it("the found line replaces the primary line and drops the detail line", () => {
    const { container } = render(<LedgerLine state={scanning} found={"Found \u00b7 74 \u00b7 10 lines"} />);
    expect(container.querySelector("[data-ledger-primary]")!.textContent).toBe("Found \u00b7 74 \u00b7 10 lines");
    expect(container.querySelector("[data-ledger-detail]")).toBeNull();
  });

  it("only a changed line is replaced: the unchanged primary node survives a new estimate", () => {
    const { container, rerender } = render(<LedgerLine state={scanning} found={null} />);
    const primary = container.querySelector("[data-ledger-primary]");
    const detail = container.querySelector("[data-ledger-detail]");
    rerender(<LedgerLine state={{ ...scanning, ledger: { ...scanning.ledger, etaSeconds: 30 } }} found={null} />);
    expect(container.querySelector("[data-ledger-primary]")).toBe(primary);
    expect(container.querySelector("[data-ledger-detail]")).not.toBe(detail);
  });

  it("style the detail in the label size and --smoke, with a 300 ms opacity fade and none under reduced motion", () => {
    for (const name of ["LedgerLine", "ProgressLine"]) {
      const css = readFileSync(join(__dirname, "..", "..", "src", "components", name, `${name}.module.css`), "utf8");
      expect(css).toMatch(/\.detail\s*{[^}]*font-size: var\(--text-label\);[^}]*color: var\(--smoke\);/);
      expect(css).toContain("animation: line-in 300ms");
      expect(css).toMatch(/@keyframes line-in\s*{\s*from\s*{\s*opacity: 0;\s*}\s*to\s*{\s*opacity: 1;\s*}\s*}/);
      expect(css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"))).toContain("animation: none");
    }
  });
});
