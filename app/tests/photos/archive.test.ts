// The Lot_Photo's names, words and the Archives' search page (nyc-map task 23.1; Req 62.2, 62.5, 62.6). Pure.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  archiveDownloadUrl,
  archiveFileName,
  archiveSearchUrl,
  blockLotOf,
  IO_RE,
  PHOTO_BBL_RE,
  PHOTO_TEXT,
  photoAlt,
  photoCredit,
  photoPath,
  archiveTitlePhrase,
  CITY_PHOTO_BBL_RE,
  lotName,
  photoMetaPath,
} from "@/lib/photos/archive";
import { findRecord, parseSearchPage } from "@/lib/photos/search";

const PAGE = readFileSync(path.join(__dirname, "data", "search-74-e-7th.html"), "utf8");
const IO_74 = "IO_eba6192b-412f-4a5d-83bc-8d1351c9e435";

describe("archive names", () => {
  it("names a lot's photo by borough, 5-digit block and 4-digit lot", () => {
    expect(archiveFileName("1004480021")).toBe("nynyma_rec0040_1_00448_0021");
    expect(archiveFileName("1012427501")).toBe("nynyma_rec0040_1_01242_7501");
    expect(blockLotOf("1004480021")).toEqual({ boro: 1, block: 448, lot: 21 });
  });

  it("builds the portal search, the download and the Photo_Route path", () => {
    expect(archiveSearchUrl("1004480021")).toBe("https://nycrecords.access.preservica.com/?s=nynyma_rec0040_1_00448_0021%2A");
    expect(archiveDownloadUrl(IO_74)).toBe(`https://nycrecords.access.preservica.com/download/file/${IO_74}`);
    expect(photoPath("1004480021")).toBe("/api/photo?bbl=1004480021&v=2");
  });

  it("accepts Manhattan BBLs and Preservica references only", () => {
    expect(PHOTO_BBL_RE.test("1004480021")).toBe(true);
    for (const bad of ["2004480021", "100448002", "10044800211", "1004480021 ", "abc"]) expect(PHOTO_BBL_RE.test(bad)).toBe(false);
    expect(IO_RE.test(IO_74)).toBe(true);
    expect(IO_RE.test("IO_../../etc")).toBe(false);
  });

  it("credits the Archives as they require, and says 1939–41, never 1950", () => {
    expect(photoCredit("1004480021")).toBe("Block 448, Lot 21, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York");
    expect(photoAlt("74 East 7th Street")).toBe("74 East 7th Street, photographed by the city tax department, 1939–41");
    expect(PHOTO_TEXT.caption).toBe("Photographed 1939–41 · Courtesy of the Municipal Archives, City of New York");
    for (const t of Object.values(PHOTO_TEXT)) expect(t).not.toMatch(/\b1950\b/);
  });
});

describe("the search page", () => {
  it("reads the record, title and identifier of the real page", () => {
    expect(parseSearchPage(PAGE)).toEqual([{ io: IO_74, title: "74 East 7 Street", identifier: "nynyma_rec0040_1_00448_0021" }]);
    expect(findRecord(PAGE, "nynyma_rec0040_1_00448_0021")?.io).toBe(IO_74);
  });

  it("takes no near name: another lot's photo is not this lot's", () => {
    expect(findRecord(PAGE, "nynyma_rec0040_1_00448_0002")).toBeNull();
    expect(findRecord(PAGE, "nynyma_rec0040_1_00448_002")).toBeNull();
  });

  it("searches with a trailing wildcard, so a lot with only lettered files (338 Fifth Avenue: …_0041a, …_0041b) is found", () => {
    expect(archiveSearchUrl("1008350041")).toBe("https://nycrecords.access.preservica.com/?s=nynyma_rec0040_1_00835_0041%2A");
    const two = PAGE.replace("<p>nynyma_rec0040_1_00448_0021</p>", "<p>nynyma_rec0040_1_00448_0021a</p>");
    expect(findRecord(two, "nynyma_rec0040_1_00448_0021")?.identifier).toBe("nynyma_rec0040_1_00448_0021a");
  });

  it("takes a lettered second photo when the exact name is missing", () => {
    const lettered = PAGE.replace("<p>nynyma_rec0040_1_00448_0021</p>", "<p>nynyma_rec0040_1_00448_0021a</p>");
    expect(findRecord(lettered, "nynyma_rec0040_1_00448_0021")?.io).toBe(IO_74);
  });

  it("finds nothing on an empty result page or junk", () => {
    expect(findRecord('<div id="search-results"><p>This search returned no results.</p></div>', "nynyma_rec0040_1_00448_0021")).toBeNull();
    expect(parseSearchPage("")).toEqual([]);
    expect(parseSearchPage('<div class="result-item"><a href="/uncategorized/IO_x/">x</a></div>')).toEqual([]);
  });
});

// nyc-map task 27: the five boroughs.
describe("the archive names of lots outside Manhattan", () => {
  it("credits a lot with its borough, since block numbers repeat across boroughs", () => {
    expect(lotName("3012020041")).toBe("Brooklyn, Block 1202, Lot 41");
    expect(lotName("1004480021")).toBe("Block 448, Lot 21");
    expect(photoCredit("5000160054")).toBe("Staten Island, Block 16, Lot 54, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York");
    expect(archiveFileName("3012020041")).toBe("nynyma_rec0040_3_01202_0041");
  });

  it("adds the Photo_Token and the meta flag to the photo URL", () => {
    expect(photoPath("3012020041", "abcdef0123456789")).toBe("/api/photo?bbl=3012020041&v=2&t=abcdef0123456789");
    expect(photoMetaPath("3012020041", "abcdef0123456789")).toBe("/api/photo?bbl=3012020041&v=2&t=abcdef0123456789&meta=1");
    expect(CITY_PHOTO_BBL_RE.test("5000160054")).toBe(true);
    expect(CITY_PHOTO_BBL_RE.test("6000160054")).toBe(false);
  });

  it("sets the Archives' 1940 title as a heading: title case, an ordinal on a bare street number", () => {
    expect(archiveTitlePhrase("338 5 Avenue")).toBe("338 5th Avenue");
    expect(archiveTitlePhrase("30-13 31 AVENUE")).toBe("30-13 31st Avenue");
    expect(archiveTitlePhrase("58 BROOKLYN AVENUE")).toBe("58 Brooklyn Avenue");
    expect(archiveTitlePhrase("74 East 7 Street")).toBe("74 East 7th Street");
    expect(archiveTitlePhrase("12 West 112 Street")).toBe("12 West 112th Street");
    expect(archiveTitlePhrase("Beach 102 St")).toBe("Beach 102nd St");
    expect(archiveTitlePhrase("1728  Hunt   Avenue")).toBe("1728 Hunt Avenue");
    for (const none of [null, "", "   ", "448-21"]) expect(archiveTitlePhrase(none)).toBeNull();
  });
});
