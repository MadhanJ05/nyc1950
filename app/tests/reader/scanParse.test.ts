import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseScan } from "../../src/lib/reader/scan";

const entry = (line: number, over: Record<string, unknown> = {}) => ({
  line,
  house_number: "",
  unit: "",
  street: "",
  confidence: "high",
  ...over,
});
const text = (entries: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ entries, ...extra });

describe("parseScan", () => {
  it("drops extra fields from entries and from the top level", () => {
    const out = parseScan(
      text([entry(3, { house_number: "12", street: "Pine St", note: "x", extra: 1 })], { meta: true }),
    );
    expect(out).toEqual({
      v: 1,
      entries: [{ line: 3, house_number: "12", unit: "", street: "Pine St", confidence: "high" }],
    });
    expect(Object.keys(out!.entries[0]).sort()).toEqual(
      ["confidence", "house_number", "line", "street", "unit"],
    );
  });

  it("leaves values unchanged (no trimming, case change or correction)", () => {
    const e = entry(1, { house_number: " 12½ ", unit: "Apt  3", street: "  w 61ST st ", confidence: "low" });
    const out = parseScan(text([e]));
    expect(out!.entries[0]).toEqual(e);
  });

  it("accepts a scan with zero entries", () => {
    expect(parseScan(text([]))).toEqual({ v: 1, entries: [] });
  });

  it("keeps lines 1..30 only", () => {
    const out = parseScan(text([entry(0), entry(1), entry(30), entry(31), entry(-4), entry(2.5)]));
    expect(out!.entries.map((e) => e.line)).toEqual([1, 30]);
  });

  it("keeps the first entry of a repeated line and sorts by line", () => {
    const out = parseScan(
      text([entry(5, { street: "first" }), entry(2), entry(5, { street: "second" }), entry(1)]),
    );
    expect(out!.entries.map((e) => [e.line, e.street])).toEqual([
      [1, ""],
      [2, ""],
      [5, "first"],
    ]);
  });

  it("returns null on a max_tokens stop, even when the text is valid", () => {
    expect(parseScan(text([entry(1)]), "max_tokens")).toBeNull();
    expect(parseScan(text([entry(1)]), "end_turn")).not.toBeNull();
    expect(parseScan(text([entry(1)]), null)).not.toBeNull();
  });

  it("returns null on schema failures", () => {
    const bad: (string | null)[] = [
      null,
      "",
      "not json",
      "[]",
      "null",
      "{}",
      JSON.stringify({ entries: {} }),
      text([entry(1, { confidence: "medium" })]),
      text([entry(1, { house_number: 12 })]),
      text([entry(1, { unit: null })]),
      text([entry(1, { street: undefined })]),
      text([{ ...entry(1), line: "1" }]),
      text([entry(1), "x"]),
      text([entry(1), null]),
    ];
    for (const b of bad) expect(parseScan(b), String(b)).toBeNull();
  });

  it("round-trips: parsing the serialized scan gives an equal scan", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            line: fc.integer({ min: -5, max: 40 }),
            house_number: fc.string(),
            unit: fc.string(),
            street: fc.string(),
            confidence: fc.constantFrom("high", "low"),
          }),
          { maxLength: 40 },
        ),
        (entries) => {
          const scan = parseScan(text(entries))!;
          expect(scan).not.toBeNull();
          expect(parseScan(JSON.stringify(scan))).toEqual(scan);
          const lines = scan.entries.map((e) => e.line);
          expect(lines).toEqual([...new Set(lines)].sort((a, b) => a - b));
        },
      ),
      { numRuns: 100 },
    );
  });
});
