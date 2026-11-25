import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ReaderUnavailableError,
  createPageIndexLoader,
  isReaderUnavailable,
  parsePageIndex,
  type PageIndex,
} from "../../src/lib/reader/pageIndex";
import {
  canonicalStreet,
  peekLookupId,
  validateLookupRequest,
  validateReadRequest,
  validateScanRequest,
} from "../../src/lib/reader/validate";
import type { LookupRecord } from "../../src/lib/reader/types";

const FIXTURE = fileURLToPath(new URL("./fixtures/page_index.small.json", import.meta.url));
const FIXTURE_TEXT = readFileSync(FIXTURE, "utf8");
const index: PageIndex = parsePageIndex(FIXTURE_TEXT);

const GOOD = { house_number: "123", street: "W 61st St", city: "manhattan", eds: ["31-1450"] };
const lookup = (over: Record<string, unknown>) => validateLookupRequest({ ...GOOD, ...over }, index);
const fields = (r: ReturnType<typeof lookup>) => (r.ok ? [] : r.invalid_fields);

describe("canonicalStreet", () => {
  it("removes ordinal suffixes after digits, case-insensitively", () => {
    expect(canonicalStreet("W 61st St")).toBe("W 61 St");
    expect(canonicalStreet("E 2ND St")).toBe("E 2 St");
    expect(canonicalStreet("West 123rd Street")).toBe("West 123 Street");
    expect(canonicalStreet("5th Ave")).toBe("5 Ave");
  });
  it("leaves words and unrelated digits alone", () => {
    expect(canonicalStreet("Stanton St")).toBe("Stanton St");
    expect(canonicalStreet("Third Ave")).toBe("Third Ave");
    expect(canonicalStreet("Route 9th")).toBe("Route 9");
    expect(canonicalStreet("61st2 St")).toBe("61st2 St");
  });
});

describe("validateLookupRequest", () => {
  it("accepts W 61st St and returns the trimmed values", () => {
    const r = validateLookupRequest({ ...GOOD, house_number: " 123 " }, index);
    expect(r).toEqual({
      ok: true,
      value: { house_number: "123", street: "W 61st St", city: "manhattan", eds: ["31-1450"] },
    });
  });

  it("accepts house numbers with a letter or a 1/2 fraction, and 1 to 6 digits", () => {
    for (const h of ["1", "123456", "12A", "12b", "12 1/2", "12½", "121/2"]) {
      expect(lookup({ house_number: h }).ok, h).toBe(true);
    }
  });

  it("rejects bad house numbers", () => {
    for (const h of ["", "  ", "1234567", "A12", "12AB", "12 3/4", "12.5", "-3", 12, null, undefined]) {
      expect(fields(lookup({ house_number: h })), String(h)).toEqual(["house_number"]);
    }
  });

  it("rejects bad streets", () => {
    for (const s of ["", "A", "1234", "!!", "x".repeat(101), 5, undefined]) {
      expect(fields(lookup({ street: s })), String(s)).toEqual(["street"]);
    }
    expect(lookup({ street: "x".repeat(100) }).ok).toBe(true);
    expect(lookup({ street: "Ab" }).ok).toBe(true);
  });

  it("rejects an unknown city", () => {
    for (const c of ["Manhattan", "chicago", "", null]) {
      expect(fields(lookup({ city: c })), String(c)).toEqual(["city"]);
    }
  });

  it("accepts 1 to 4 known distinct EDs of the city, in request order", () => {
    const r = lookup({ eds: ["31-1453", "31-1450", "31-1452", "31-1451"] });
    expect(r.ok && r.value.eds).toEqual(["31-1453", "31-1450", "31-1452", "31-1451"]);
    expect(lookup({ city: "boston", eds: ["15-346", "15-1029"] }).ok).toBe(true);
  });

  it("rejects 7 EDs, 0 EDs, duplicate EDs and unknown EDs", () => {
    const five = ["31-1450", "31-1451", "31-1452", "31-1453", "31-1454"];
    expect(index.has("manhattan", "31-1454")).toBe(true);
    expect(fields(lookup({ eds: five }))).toEqual([]); // up to 6 EDs since the zero-choice lookup
    expect(fields(lookup({ eds: [...five, "31-1455", "31-1456"] }))).toEqual(["eds"]);
    expect(fields(lookup({ eds: [] }))).toEqual(["eds"]);
    expect(fields(lookup({ eds: ["31-1450", "31-1450"] }))).toEqual(["eds"]);
    expect(fields(lookup({ eds: ["31-1450", "31-9999"] }))).toEqual(["eds"]);
    expect(fields(lookup({ eds: "31-1450" }))).toEqual(["eds"]);
    expect(fields(lookup({ eds: [31] }))).toEqual(["eds"]);
  });

  it("rejects an ED of the other city", () => {
    expect(fields(lookup({ eds: ["15-346"] }))).toEqual(["eds"]);
    expect(fields(lookup({ city: "boston", eds: ["31-1450"] }))).toEqual(["eds"]);
  });

  it("names every failing field, in a fixed order", () => {
    const r = validateLookupRequest(
      { house_number: "x", street: "1", city: "manhattan", eds: ["nope"] },
      index,
    );
    expect(r).toEqual({ ok: false, invalid_fields: ["house_number", "street", "eds"] });
    expect(
      validateLookupRequest({ house_number: "x", street: "1", city: "paris", eds: [] }, index),
    ).toEqual({ ok: false, invalid_fields: ["house_number", "street", "city", "eds"] });
    expect(fields(lookup({ house_number: "x", eds: [] }))).toEqual(["house_number", "eds"]);
  });

  it("judges eds by shape only when the city is invalid", () => {
    expect(fields(lookup({ city: "paris" }))).toEqual(["city"]);
    expect(fields(lookup({ city: "paris", eds: [] }))).toEqual(["city", "eds"]);
  });

  it("names all four fields for a body that is not an object", () => {
    for (const b of [null, undefined, "x", 3, [], [GOOD]]) {
      expect(validateLookupRequest(b, index)).toEqual({
        ok: false,
        invalid_fields: ["house_number", "street", "city", "eds"],
      });
    }
  });

  it("does not mutate the body", () => {
    const body = { ...GOOD, eds: ["31-1450"] };
    const copy = JSON.parse(JSON.stringify(body));
    validateLookupRequest(body, index);
    expect(body).toEqual(copy);
  });
});

const ID = "AAAAAAAAAAAAAAAAAAAAAA";
const record: LookupRecord = {
  v: 1,
  id: ID,
  created_ms: 0,
  request: { house_number: "1", street: "Main St", city: "manhattan", eds: ["31-1450", "31-1451"] },
  street_key: { dir: "", core: "main", type: "st" },
  eds: [
    { ed: "31-1450", pages: [{ file: "a.jpg", image_index: 1 }, { file: "b.jpg", image_index: 2 }] },
    { ed: "31-1451", pages: [{ file: "c.jpg", image_index: 1 }] },
  ],
};

describe("validateScanRequest", () => {
  const ctx = { record, currentEd: "31-1450" };
  it("accepts pages of the current ED", () => {
    expect(validateScanRequest({ lookup_id: ID, pages: ["a.jpg", "b.jpg"] }, ctx)).toEqual({
      ok: true,
      value: { lookup_id: ID, pages: ["a.jpg", "b.jpg"] },
    });
  });
  it("rejects an unissued lookup_id", () => {
    const r = validateScanRequest({ lookup_id: ID, pages: ["a.jpg"] }, { record: null, currentEd: null });
    expect(r).toEqual({ ok: false, invalid_fields: ["lookup_id"] });
    expect(validateScanRequest({ lookup_id: ID, pages: [] }, { record: null, currentEd: null })).toEqual({
      ok: false,
      invalid_fields: ["lookup_id", "pages"],
    });
    expect(validateScanRequest({ lookup_id: "short", pages: ["a.jpg"] }, ctx)).toEqual({
      ok: false,
      invalid_fields: ["lookup_id"],
    });
    expect(validateScanRequest({ pages: ["a.jpg"] }, ctx)).toEqual({ ok: false, invalid_fields: ["lookup_id"] });
  });
  it("rejects 0 pages, 17 pages, duplicates and pages of another ED", () => {
    const bad = (pages: unknown) =>
      validateScanRequest({ lookup_id: ID, pages }, ctx).ok === false;
    expect(bad([])).toBe(true);
    expect(bad(Array.from({ length: 17 }, (_, i) => `p${i}.jpg`))).toBe(true);
    expect(bad(["a.jpg", "a.jpg"])).toBe(true);
    expect(bad(["c.jpg"])).toBe(true);
    expect(bad("a.jpg")).toBe(true);
    expect(bad([1])).toBe(true);
  });
  it("accepts exactly 16 pages", () => {
    const pages = Array.from({ length: 16 }, (_, i) => ({ file: `p${i}.jpg`, image_index: i + 1 }));
    const rec = { ...record, eds: [{ ed: "31-1450", pages }] };
    const r = validateScanRequest({ lookup_id: ID, pages: pages.map((p) => p.file) }, { record: rec, currentEd: "31-1450" });
    expect(r.ok).toBe(true);
  });
  it("rejects every page when no ED is current", () => {
    const r = validateScanRequest({ lookup_id: ID, pages: ["a.jpg"] }, { record, currentEd: null });
    expect(r).toEqual({ ok: false, invalid_fields: ["pages"] });
  });
});

describe("validateReadRequest", () => {
  const ctx = { record, readPlan: ["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg"] };
  it("accepts 1 to 4 pages from the read plan", () => {
    expect(validateReadRequest({ lookup_id: ID, pages: ["a.jpg", "d.jpg"] }, ctx).ok).toBe(true);
    expect(validateReadRequest({ lookup_id: ID, pages: ["a.jpg", "b.jpg", "c.jpg", "d.jpg"] }, ctx).ok).toBe(true);
  });
  it("rejects 5 pages, none, duplicates, pages outside the plan and a missing plan", () => {
    const pages = (p: unknown) => validateReadRequest({ lookup_id: ID, pages: p }, ctx);
    expect(pages(["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg"]).ok).toBe(false);
    expect(pages([]).ok).toBe(false);
    expect(pages(["a.jpg", "a.jpg"]).ok).toBe(false);
    expect(pages(["z.jpg"]).ok).toBe(false);
    expect(validateReadRequest({ lookup_id: ID, pages: ["a.jpg"] }, { record, readPlan: null }).ok).toBe(false);
  });
  it("names lookup_id for an unissued id", () => {
    expect(validateReadRequest({ lookup_id: ID, pages: ["a.jpg"] }, { record: null, readPlan: ["a.jpg"] })).toEqual({
      ok: false,
      invalid_fields: ["lookup_id"],
    });
  });
});

describe("peekLookupId", () => {
  it("returns only ids shaped like issued ones", () => {
    expect(peekLookupId({ lookup_id: ID })).toBe(ID);
    expect(peekLookupId({ lookup_id: "has space 0000000000" })).toBeNull();
    expect(peekLookupId({ lookup_id: 5 })).toBeNull();
    expect(peekLookupId(null)).toBeNull();
  });
});

describe("Page_Index expansion (fixture)", () => {
  it("keeps the cover sheet out of the Pages and numbers images from 1", () => {
    const pages = index.pages("boston", "15-1029");
    expect(pages.map((p) => p.image_index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(pages[0].file).toBe("00000001-Massachusetts-100001-0002.jpg");
    expect(pages[0]).toMatchObject({
      ed: "15-1029",
      folder: "1950census/00000001-Massachusetts/00000001-Massachusetts-100001",
    });
  });

  it("keeps callback sheets at the end, in file order", () => {
    const files = index.pages("boston", "15-1029").map((p) => p.file.slice(-8));
    expect(files).toEqual(["0002.jpg", "0003.jpg", "0004.jpg", "0005.jpg", "0071.jpg", "0072.jpg"]);
  });

  it("joins the runs of a split-roll ED and keeps each run's folder", () => {
    const pages = index.pages("boston", "15-346");
    expect(pages.map((p) => p.image_index)).toEqual([1, 2, 3, 4]);
    expect(pages.map((p) => p.folder.slice(-6))).toEqual(["100002", "100002", "100003", "100003"]);
    expect(pages[2].file).toBe("00000003-Massachusetts-100003-0001.jpg");
  });

  it("lists an ED with a cover sheet only, with no Page", () => {
    expect(index.has("boston", "15-9000")).toBe(true);
    expect(index.pages("boston", "15-9000")).toEqual([]);
  });

  it("finds a Page by ED and file name, and not a cover sheet or other ED's file", () => {
    const f = "00000003-Massachusetts-100003-0002.jpg";
    expect(index.page("15-346", f)).toMatchObject({ image_index: 4 });
    expect(index.page("15-346", "00000002-Massachusetts-100002-0001.jpg")).toBeUndefined();
    expect(index.page("15-1029", f)).toBeUndefined();
    expect(index.page("nope", f)).toBeUndefined();
  });

  it("returns [] for an unknown ED or the other city's ED", () => {
    expect(index.pages("boston", "nope")).toEqual([]);
    expect(index.pages("manhattan", "15-346")).toEqual([]);
    expect(index.has("manhattan", "15-346")).toBe(false);
  });
});

// Shared with tests/test_page_index_builder.py (page-reader task 13.1). The Python test builds
// page_index.small.metadata.json into page_index.small.json byte for byte. Here the loader expands that
// output and the result must equal the file lists read straight from the raw metadata records.
describe("Page_Index builder output (shared fixture)", () => {
  type Rec = { ed: string; schedule_image: { folder: string; files: string[] } };
  const metadata = JSON.parse(
    readFileSync(fileURLToPath(new URL("./fixtures/page_index.small.metadata.json", import.meta.url)), "utf8"),
  ) as Record<"ny" | "ma", { "county/city": { name: string; enumeration: Rec[] }[] }>;

  const cases = [
    { city: "manhattan", file: "ny", place: "New York" },
    { city: "boston", file: "ma", place: "Boston, Suffolk" },
  ] as const;

  for (const { city, file, place } of cases) {
    it(`expands ${city} runs to the metadata file lists, in order, from image index 1`, () => {
      const wanted = new Map<string, { file: string; folder: string; image_index: number }[]>();
      for (const c of metadata[file]["county/city"].filter((x) => x.name === place)) {
        for (const rec of c.enumeration) {
          const rows = wanted.get(rec.ed) ?? [];
          for (const f of rec.schedule_image.files) {
            rows.push({ file: f, folder: rec.schedule_image.folder, image_index: rows.length });
          }
          wanted.set(rec.ed, rows);
        }
      }
      expect(wanted.size).toBeGreaterThan(0);
      for (const [ed, rows] of wanted) {
        expect(index.has(city, ed), ed).toBe(true);
        const got = index.pages(city, ed).map(({ file: f, folder, image_index }) => ({ file: f, folder, image_index }));
        expect(got, ed).toEqual(rows.slice(1)); // the cover sheet (index 0) is not a Page
      }
    });
  }

  it("holds no ED of the decoy places and keeps the split-roll ED in both folders", () => {
    for (const ed of ["41-1", "31-9999", "15-8888", "1-1"]) {
      expect(index.has("manhattan", ed) || index.has("boston", ed), ed).toBe(false);
    }
    expect(index.pages("boston", "15-346").map((p) => p.folder.slice(-6))).toEqual([
      "100002", "100002", "100003", "100003",
    ]);
  });
});

describe("Page_Index loader", () => {
  it("loads the fixture file from disk", async () => {
    const load = createPageIndexLoader({ path: FIXTURE });
    const idx = await load();
    expect(idx.has("manhattan", "31-1450")).toBe(true);
    expect(await load()).toBe(idx);
  });

  it("throws reader_unavailable when the file is missing", async () => {
    const load = createPageIndexLoader({ path: FIXTURE + ".missing" });
    const err = await load().catch((e) => e);
    expect(err).toBeInstanceOf(ReaderUnavailableError);
    expect(isReaderUnavailable(err)).toBe(true);
    expect(err.code).toBe("reader_unavailable");
  });

  it("throws reader_unavailable for corrupt or unsupported content", async () => {
    for (const text of [
      "",
      "{not json",
      "[]",
      '{"schema_version":2,"cities":{"boston":{},"manhattan":{}}}',
      '{"schema_version":1,"cities":{"boston":{}}}',
      '{"schema_version":1,"cities":{"boston":{"1-1":[{"folder":"f","prefix":"p","files":[1]}]},"manhattan":{}}}',
      '{"schema_version":1,"cities":{"boston":{"1-1":"x"},"manhattan":{}}}',
    ]) {
      const load = createPageIndexLoader({ readFile: async () => text });
      await expect(load(), text).rejects.toMatchObject({ code: "reader_unavailable" });
    }
  });

  it("does not cache a failure: the next call loads again", async () => {
    let calls = 0;
    const load = createPageIndexLoader({
      readFile: async () => {
        calls += 1;
        if (calls === 1) throw new Error("ENOENT");
        if (calls === 2) return "{broken";
        return FIXTURE_TEXT;
      },
    });
    await expect(load()).rejects.toMatchObject({ code: "reader_unavailable" });
    await expect(load()).rejects.toMatchObject({ code: "reader_unavailable" });
    const idx = await load();
    expect(idx.pages("manhattan", "31-1450")).toHaveLength(4);
    await load();
    expect(calls).toBe(3);
  });

  it("shares one load between concurrent callers", async () => {
    let calls = 0;
    const load = createPageIndexLoader({
      readFile: async () => {
        calls += 1;
        return FIXTURE_TEXT;
      },
    });
    await Promise.all([load(), load(), load()]);
    expect(calls).toBe(1);
  });
});
