// Property 23: Evidence always points at the source line.
// Validates: Requirements 8.1, 8.2
// Subject: app/src/lib/reader/evidence.ts. Pure functions only: no network, no model call.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LINE_COUNT, buildEvidence as buildEvidenceWith, validEvidence } from "../../src/lib/reader/evidence";
import { GEOMETRY_VERSION, calibratedGeometry } from "../../src/lib/reader/lineGeometry";
import type { Page } from "../../src/lib/reader/pageIndex";

const RUNS = { numRuns: 200 };

const GEOMETRY = calibratedGeometry();
/** Evidence of the Calibrated_Geometry, the geometry of a Page with no cached Page_Geometry. */
const buildEvidence = (page: Page, line: number) => buildEvidenceWith(page, line, GEOMETRY);

// ---------- generators ----------

const digits = (min: number, max: number) =>
  fc.integer({ min: 0, max: 10 ** max - 1 }).chain((n) =>
    fc.constant(String(n).padStart(min, "0").slice(-max)),
  );

/** ED such as "31-1450" or "103-4373A": 1-3 digits, a dash, 1-4 digits, optional letter. */
const edArb = fc
  .tuple(
    digits(1, 3),
    digits(1, 4),
    fc.constantFrom("", "", "", "A", "b"),
  )
  .map(([a, b, s]) => `${a}-${b}${s}`);

const alnum = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split(""));
const nameChar = fc.constantFrom(..."abcXYZ019-_. %?#&+".split(""));

/** File name with one path segment. Starts and ends with an alphanumeric, so it is never "." or "..". */
const fileArb = fc
  .tuple(alnum, fc.array(nameChar, { maxLength: 30 }), alnum)
  .map(([a, mid, z]) => `${a}${mid.join("")}${z}.jpg`);

const folderSegment = fc
  .tuple(alnum, fc.array(nameChar, { maxLength: 12 }))
  .map(([a, rest]) => a + rest.join(""));
const folderArb = fc.array(folderSegment, { minLength: 1, maxLength: 3 }).map((s) => s.join("/"));

const pageArb: fc.Arbitrary<Page> = fc.record({
  ed: edArb,
  file: fileArb,
  folder: folderArb,
  image_index: fc.integer({ min: 1, max: 500 }),
});

const lineArb = fc.integer({ min: 1, max: LINE_COUNT });

/** The part of the crop URL a mutation must not leave intact. */
function decodeCropUrl(url: string): { ed: string; file: string; line: string; g: string } {
  const parts = url.split("/");
  const [line, g] = parts[6].split("?g=");
  return {
    ed: decodeURIComponent(parts[4]),
    file: decodeURIComponent(parts[5]),
    line,
    g,
  };
}

// ---------- Property 23 ----------

describe("Property 23: Evidence always points at the source line", () => {
  it("built Evidence is valid and carries the source ED, file, image index and line", () => {
    fc.assert(
      fc.property(pageArb, lineArb, (page, line) => {
        const e = buildEvidence(page, line);
        expect(validEvidence(e)).toBe(true);
        expect(e.ed).toBe(page.ed);
        expect(e.file).toBe(page.file);
        expect(e.image_index).toBe(page.image_index);
        expect(e.line).toBe(line);
        expect(e.ed).not.toBe("");
        expect(e.file).not.toBe("");
        expect(e.image_url).not.toBe("");
        expect(e.line_crop_url).not.toBe("");
        expect(e.image_index).toBeGreaterThanOrEqual(1);
        expect(e.line).toBeGreaterThanOrEqual(1);
        expect(e.line).toBeLessThanOrEqual(LINE_COUNT);
      }),
      RUNS,
    );
  });

  it("both URLs encode the same Page and line", () => {
    fc.assert(
      fc.property(pageArb, lineArb, (page, line) => {
        const e = buildEvidence(page, line);

        // crop URL round-trips to (ed, file, line)
        expect(e.line_crop_url.startsWith("/api/reader/line/")).toBe(true);
        expect(e.line_crop_url.split("/")).toHaveLength(7); // no stray slash from ed or file
        expect(decodeCropUrl(e.line_crop_url)).toEqual({ ed: page.ed, file: page.file, line: String(line), g: GEOMETRY_VERSION });

        // image URL names the same file as its last path segment
        const last = new URL(e.image_url).pathname.split("/").pop() ?? "";
        expect(decodeURIComponent(last)).toBe(page.file);
      }),
      RUNS,
    );
  });

  it("rejects Evidence with a missing field", () => {
    fc.assert(
      fc.property(
        pageArb,
        lineArb,
        fc.constantFrom("ed", "file", "image_url", "image_index", "line", "line_crop_url", "line_box_pct", "geometry_source"),
        (page, line, key) => {
          const bad: Record<string, unknown> = { ...buildEvidence(page, line) };
          delete bad[key];
          expect(validEvidence(bad)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("rejects Evidence with an empty or blank string field", () => {
    fc.assert(
      fc.property(
        pageArb,
        lineArb,
        fc.constantFrom("ed", "file", "image_url", "line_crop_url"),
        fc.constantFrom("", " ", "   ", "\t"),
        (page, line, key, blank) => {
          expect(validEvidence({ ...buildEvidence(page, line), [key]: blank })).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("rejects an image index below 1 and a line outside 1-30", () => {
    const badIndex = fc.oneof(fc.integer({ max: 0 }), fc.double({ noInteger: true, min: 1, max: 100 }), fc.constant(NaN));
    const badLine = fc.oneof(
      fc.integer({ max: 0 }),
      fc.integer({ min: LINE_COUNT + 1 }),
      fc.double({ noInteger: true, min: 1, max: LINE_COUNT }),
      fc.constant(NaN),
    );
    fc.assert(
      fc.property(pageArb, lineArb, badIndex, badLine, (page, line, idx, outLine) => {
        const good = buildEvidence(page, line);
        expect(validEvidence({ ...good, image_index: idx })).toBe(false);
        expect(validEvidence({ ...good, line: outLine })).toBe(false);
        // built from an out-of-range line: never valid, even though the crop URL matches that line
        expect(validEvidence(buildEvidence(page, outLine))).toBe(false);
      }),
      RUNS,
    );
  });

  it("rejects a crop URL that names a different ED, file or line", () => {
    fc.assert(
      fc.property(
        pageArb,
        pageArb,
        lineArb,
        lineArb,
        fc.constantFrom("ed", "file", "line"),
        (page, other, line, otherLine, which) => {
          fc.pre(
            (which === "ed" && other.ed !== page.ed) ||
              (which === "file" && other.file !== page.file) ||
              (which === "line" && otherLine !== line),
          );
          const good = buildEvidence(page, line);
          const mixed = buildEvidence(
            { ...page, ed: which === "ed" ? other.ed : page.ed, file: which === "file" ? other.file : page.file },
            which === "line" ? otherLine : line,
          );
          expect(validEvidence({ ...good, line_crop_url: mixed.line_crop_url })).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("rejects an image URL that names a different file", () => {
    fc.assert(
      fc.property(pageArb, pageArb, lineArb, (page, other, line) => {
        fc.pre(other.file !== page.file);
        const good = buildEvidence(page, line);
        const wrong = buildEvidence({ ...page, file: other.file, folder: other.folder }, line);
        expect(validEvidence({ ...good, image_url: wrong.image_url })).toBe(false);
      }),
      RUNS,
    );
  });

  it("rejects non-objects and never throws", () => {
    fc.assert(
      fc.property(fc.anything(), (v) => {
        expect(() => validEvidence(v)).not.toThrow();
        expect(validEvidence(v)).toBe(false);
      }),
      RUNS,
    );
  });
});
