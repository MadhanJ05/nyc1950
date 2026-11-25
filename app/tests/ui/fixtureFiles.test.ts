// The committed UI fixtures (experience task 3.3, and the first assertion of 3.6): file shapes against the reader's
// own parsers, the exact `source` string, the names against the design preview they were transcribed from, and the
// two Fixture_Page_Images (count, width, size, Page_Index identity, Geometry_Source `detected`).
//
// Reads no Answer_Key and no reader baseline.
// Validates: Requirements 24.5, 24.8, 24.9, 24.11.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { decodeGray } from "../../src/lib/reader/geometryOps";
import { parseHeaderValue } from "../../src/lib/reader/header";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { computeGeometry } from "../../src/lib/reader/lineGeometry";
import { loadPageIndex } from "../../src/lib/reader/pageIndex";
import { parseCachedReadingValue } from "../../src/lib/reader/read";
import { parseTranscribedLines } from "../../src/lib/fixtures/bind";
import { silentLogger } from "../../src/lib/reader/log";
import type { PageHeader } from "../../src/lib/reader/types";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..");
const UI = join(APP, "tests", "fixtures", "ui");
const PAGES = join(UI, "pages");

const SOURCE = "transcribed from docs/design-preview/index.html (live test #2); not an answer key";
const NY_FILE = "43290879-New_York-009353-0008.jpg";
const BOS_FILE = "43290879-Massachusetts-170358-0011.jpg";

const household = JSON.parse(readFileSync(join(UI, "household_31-533_7.json"), "utf8")) as { source: string; reading: unknown };
const header = JSON.parse(readFileSync(join(UI, "header_31-533_7.json"), "utf8")) as { source: string; header: unknown };

describe("Household_Fixture", () => {
  it("carries the exact source string, the transcribed lines 1-10, and the reading", () => {
    expect(household.source).toBe(SOURCE);
    expect(Object.keys(household).sort()).toEqual(["reading", "source", "transcribed_lines"]);
    expect(parseTranscribedLines(household)).toEqual([1, 10]);
  });

  it("is a canonical Household_Reading of lines 1 to 10 (the reader's strict parser changes nothing)", () => {
    const reading = parseCachedReadingValue(household.reading);
    expect(reading).not.toBeNull();
    expect(reading?.persons.map((p) => p.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(JSON.parse(JSON.stringify(reading))).toEqual(household.reading);
  });

  it("is accepted by the Reader_Cache and read back unchanged", async () => {
    const cache = createReaderCache(new MemoryKv(), silentLogger);
    const page = { ed: "31-533", file: NY_FILE };
    const reading = parseCachedReadingValue(household.reading)!;
    await cache.putReading(page, reading);
    expect(await cache.getReading(page)).toEqual(reading);
  });

  it("holds no race field and no person key beyond the reader's eleven", () => {
    const keys = Object.keys((household.reading as { persons: object[] }).persons[0]!).sort();
    expect(keys).toEqual(
      [
        "age_as_written",
        "birthplace",
        "industry",
        "legibility",
        "line",
        "given_name",
        "occupation",
        "relationship",
        "sex",
        "surname",
        "surname_from_ditto",
      ].sort(),
    );
    expect(JSON.stringify(household)).not.toMatch(/\brace\b|\bcolor\b/i);
  });

  it("spells every name as the design preview does, with the ditto marks on lines 2 and 10", () => {
    const html = readFileSync(join(REPO, "docs", "design-preview", "index.html"), "utf8");
    const preview = new Map<number, string>();
    for (const m of html.matchAll(/<button type="button" data-line="(\d+)" data-name="([^"]+)"/g)) {
      preview.set(Number(m[1]), m[2]!);
    }
    const persons = parseCachedReadingValue(household.reading)!.persons;
    for (const p of persons) expect(`${p.surname}, ${p.given_name}`, `line ${p.line}`).toBe(preview.get(p.line));
    expect(persons.filter((p) => p.surname_from_ditto).map((p) => p.line)).toEqual([2, 10]);
  });
});

describe("Header_Fixture", () => {
  it("carries the exact source string and the three header fields of the page", () => {
    expect(header.source).toBe(SOURCE);
    expect(Object.keys(header).sort()).toEqual(["header", "source"]);
    expect(header.header).toEqual({ v: 1, date_started: "April 27", sheet_number: "7", enumerator_name: "Sidney Kluger" });
  });

  it("is what the reader's own header parser makes of it, and the Reader_Cache keeps it", async () => {
    const parsed = parseHeaderValue(header.header) as PageHeader;
    expect(parsed).toEqual(header.header);
    const cache = createReaderCache(new MemoryKv(), silentLogger);
    const page = { ed: "31-533", file: NY_FILE };
    await cache.putHeader(page, parsed);
    expect(await cache.getHeader(page)).toEqual(parsed);
  });
});

describe("Fixture_Page_Images", () => {
  it("are exactly the two named files under tests/fixtures/ui/pages", () => {
    expect(readdirSync(PAGES).sort()).toEqual([BOS_FILE, NY_FILE].sort());
  });

  it.each([NY_FILE, BOS_FILE])("%s is a 2,400 px wide JPEG of at most 1.5 MB", async (file) => {
    const path = join(PAGES, file);
    expect(statSync(path).size).toBeLessThanOrEqual(1_500_000);
    const meta = await sharp(path).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(2400);
    expect(meta.height!).toBeGreaterThan(2400); // a portrait page, not a crop
  });

  it("are the files the Page_Index gives for ED 31-533 image 7 and ED 15-1029 image 10", async () => {
    const index = await loadPageIndex();
    expect(index.page("31-533", NY_FILE)).toMatchObject({ ed: "31-533", image_index: 7 });
    expect(index.page("15-1029", BOS_FILE)).toMatchObject({ ed: "15-1029", image_index: 10 });
  });

  it.each([NY_FILE, BOS_FILE])("line geometry detection returns Geometry_Source detected on %s", async (file) => {
    const gray = await decodeGray(readFileSync(join(PAGES, file)));
    const { geometry, rules } = computeGeometry(gray);
    expect(geometry.source).toBe("detected");
    expect(rules).toBeGreaterThan(0);
  });
});
