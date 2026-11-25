// Example tests for lib/ui/reel.ts (experience spec task 4.4).
// Validates: Requirements 6.1, 6.2, 6.5, 6.6, 6.8, 6.10, 27.6.
import { describe, expect, it } from "vitest";
import { FIXTURE_PAGES } from "../../src/lib/fixtures/fetch";
import type { LookupResult, MatchOut, PersonOut, SegmentOut } from "../../src/lib/reader/types";
import {
  announceDelay,
  FIXTURE_STRIP_PAGES,
  firstDetectedPerson,
  foundText,
  MIN_FRAMES,
  reelFrames,
  reelSeconds,
  stripUrl,
} from "../../src/lib/ui/reel";

const V = { g: "geo1", s: "sup2" };

function person(source: "detected" | "calibrated", line = 7): PersonOut {
  return {
    person: { line } as PersonOut["person"],
    evidence: {
      ed: "31-533",
      file: "f.jpg",
      image_url: "",
      image_index: 8,
      line,
      line_crop_url: `/api/reader/line/31-533/f.jpg/${line}?g=geo1`,
      line_box_pct: { x: 0, y: 0, w: 1, h: 1 },
      geometry_source: source,
    },
  };
}
const segment = (over: Partial<SegmentOut>): SegmentOut =>
  ({ ed: "31-533", file: "f.jpg", image_index: 8, first_line: 7, last_line: 9, persons: [], suppressed_lines: [], geometry_source: "detected", ...over }) as SegmentOut;
const result = (segments: SegmentOut[]): LookupResult =>
  ({ outcome: "found", message: "", candidate_eds: [], unchecked_pages: [], matches: [{ house_number: "74", segments } as MatchOut] }) as LookupResult;

describe("strip frames", () => {
  it("builds the Strip route URL with both asset versions", () => {
    expect(stripUrl("31-533", "a b.jpg", V)).toBe("/api/reader/strip/31-533/a%20b.jpg?g=geo1&s=sup2");
  });

  it("keeps the page order and a copy of at least MIN_FRAMES frames (short EDs repeat their pages)", () => {
    const pages = ["a.jpg", "b.jpg", "c.jpg"];
    const frames = reelFrames("31-533", pages, V, null);
    expect(frames.length).toBeGreaterThanOrEqual(MIN_FRAMES);
    expect(frames.slice(0, 3).map((f) => f.file)).toEqual(pages);
    expect(frames.every((f) => pages.includes(f.file) && !f.standIn)).toBe(true);
    expect(reelFrames("31-533", [], V, null)).toEqual([]);
    expect(reelFrames("31-533", Array.from({ length: 27 }, (_, i) => `p${i}.jpg`), V, null)).toHaveLength(27);
  });

  it("in Fixture_Mode uses only the fixture strips, and marks every stand-in", () => {
    const own = FIXTURE_STRIP_PAGES[0];
    const frames = reelFrames(own.ed, [own.file, "x.jpg", "y.jpg"], V, FIXTURE_STRIP_PAGES);
    expect(frames[0]).toMatchObject({ file: own.file, standIn: false });
    expect(frames[0].src).toBe(stripUrl(own.ed, own.file, V));
    const stands = frames.filter((f) => f.standIn);
    expect(stands.length).toBeGreaterThan(0);
    const allowed = FIXTURE_STRIP_PAGES.map((p) => stripUrl(p.ed, p.file, V));
    expect(frames.every((f) => allowed.includes(f.src))).toBe(true);
    // The frame still stands for the real page, so the lamp follows the page being read.
    expect(frames[1].file).toBe("x.jpg");
  });

  it("keeps the client-safe fixture list equal to the fixture fetch list", () => {
    expect(FIXTURE_STRIP_PAGES.map((p) => [p.ed, p.file])).toEqual(FIXTURE_PAGES.map((p) => [p.ed, p.file]));
  });

  it("scales the loop time with the frames, never below 24 s", () => {
    expect(reelSeconds(14)).toBe(24);
    expect(reelSeconds(40)).toBe(50);
  });
});

describe("found moment", () => {
  it("shows the first detected person of a Page that is not withheld", () => {
    const r = result([
      segment({ persons: [person("calibrated", 3)] }),
      segment({ persons: [person("detected", 8)] }),
    ]);
    expect(firstDetectedPerson(r)?.evidence.line).toBe(8);
  });

  it("shows nothing for calibrated evidence, a withheld Page or no result", () => {
    expect(firstDetectedPerson(result([segment({ persons: [person("calibrated")] })]))).toBeNull();
    expect(firstDetectedPerson(result([segment({ persons: [person("detected")], suppressed_lines: [8], geometry_source: "calibrated" })]))).toBeNull();
    expect(firstDetectedPerson(null)).toBeNull();
  });

  it("words the ledger as 'Found · house · N lines' from the matched segments", () => {
    expect(foundText(result([segment({ first_line: 7, last_line: 9 })]))).toBe("Found \u00b7 74 \u00b7 3 lines");
    expect(foundText(result([segment({ first_line: 5, last_line: 5 })]))).toBe("Found \u00b7 74 \u00b7 1 line");
    expect(foundText({ ...result([]), matches: [] })).toBeNull();
    expect(foundText(null)).toBeNull();
  });
});

describe("announcements", () => {
  it("waits out the 5 s interval since the last announcement", () => {
    expect(announceDelay(null, 100)).toBe(0);
    expect(announceDelay(1000, 3000)).toBe(3000);
    expect(announceDelay(1000, 7000)).toBe(0);
  });
});
