// Exhibition_Pages: the content-flag mechanism, the quiet stylesheet and the Street_Index statement (task 7.6).
// Validates: Requirements 18.1, 18.3, 18.5, 18.6, 18.7, 18.9, 18.10, 18.11.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExhibitionView } from "@/components/Exhibition/Exhibition";
import { HOODS, SLUM_LABEL_SENTENCE, parseExhibition, type Seg } from "@/lib/content/exhibition";
import { UNREAD_STATEMENT, boundedBy, buildStreetIndex, titleCase, type ShowcaseEd } from "@/lib/content/streetIndex";
import { createReaderCache } from "@/lib/reader/cache";
import { MemoryKv } from "@/lib/reader/kv/memory";
import type { PageIndex } from "@/lib/reader/pageIndex";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..");
const MD = readFileSync(join(REPO, "docs", "content", "erased-neighborhoods.md"), "utf8");

const plain = (paras: Seg[][]): string => paras.map((p) => p.map((s) => (s.t === "text" ? s.text : "")).join("")).join("\n");

describe("the slum-label flag", () => {
  it.each([{}, { slum_label_verified: false }, { slum_label_verified: "true" }])("omits the sentence unless the flag is true (%j)", (flags) => {
    const x = parseExhibition(MD, "san-juan-hill", flags);
    expect(plain(x.paragraphs)).not.toContain("slum");
    expect(x.door).not.toContain("slum");
    expect(plain(x.paragraphs)).toContain("Japanese American community too. The densest blocks");
  });

  it("shows the sentence verbatim, with its footnote marker, when the flag is true", () => {
    const x = parseExhibition(MD, "san-juan-hill", { slum_label_verified: true });
    expect(plain(x.paragraphs)).toContain(SLUM_LABEL_SENTENCE);
    expect(SLUM_LABEL_SENTENCE).not.toMatch(/["“”]/);
    expect(x.door).not.toContain("slum");
  });

  it("leaves the West End text the same under either flag value", () => {
    expect(parseExhibition(MD, "west-end", {})).toEqual(parseExhibition(MD, "west-end", { slum_label_verified: true }));
  });

  it("drops a footnote that only the omitted sentence used, and keeps one that other sentences use", () => {
    const md = [
      "## The West End, Boston",
      "> A first sentence.[^a] " + SLUM_LABEL_SENTENCE.replace(/\.$/, ".[^b]") + " A last one.[^a]",
      "[^a]: Source A. https://example.org/a",
      "[^b]: Source B. https://example.org/b",
      "### Further reading",
      "- Item. https://example.org/f",
    ].join("\n");
    const hidden = parseExhibition(md, "west-end", { slum_label_verified: false });
    expect(hidden.footnotes.map((f) => f.url)).toEqual(["https://example.org/a"]);
    const shown = parseExhibition(md, "west-end", { slum_label_verified: true });
    expect(shown.footnotes.map((f) => f.url)).toEqual(["https://example.org/a", "https://example.org/b"]);
    expect(shown.footnotes.map((f) => f.n)).toEqual([1, 2]);
  });

  it("parses both pages with sources and further reading, and the committed flag is the coordinator's decision", () => {
    for (const h of HOODS) {
      const x = parseExhibition(MD, h, {});
      expect(x.footnotes.length).toBeGreaterThan(1);
      expect(x.footnotes.every((f) => /^https:\/\//.test(f.url))).toBe(true);
      expect(x.further.length).toBeGreaterThan(0);
      expect(x.door.length).toBeGreaterThan(20);
    }
    const flat = (h: (typeof HOODS)[number]): string => parseExhibition(MD, h, {}).further.map((f) => f.parts.map((p) => p.text).join("")).join("|");
    expect(flat("west-end")).toContain("The West End Museum");
    expect(flat("west-end")).not.toMatch(/CENTRO|Lincoln Center/);
    expect(flat("san-juan-hill")).toMatch(/CENTRO/);
    expect(flat("san-juan-hill")).toContain("Lincoln Center");
    expect(flat("san-juan-hill")).not.toContain("West End Museum");
    const flags = JSON.parse(readFileSync(join(REPO, "data", "ref", "content_flags.json"), "utf8"));
    expect(flags.slum_label_verified).toBe(true);
  });
});

describe("the Exhibition_Page stylesheet", () => {
  it("has no animation, transition or keyframes (Req 18.3)", () => {
    const css = readFileSync(join(APP, "src", "components", "Exhibition", "Exhibition.module.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/animation|transition|@keyframes|(^|[\s;{])transform\s*:/i);
  });
});

describe("the Street_Index", () => {
  const district: ShowcaseEd = { ed: "31-345", boundary: "Bounded by W. 61st; Amsterdam Ave.", sides: ["W. 61st", "Amsterdam Ave."] };
  const pageIndex: PageIndex = {
    has: () => true,
    pages: (_c, ed) => [{ ed, file: "p1.jpg", folder: "f", image_index: 1 }],
    page: () => undefined,
  };
  const exhibition = parseExhibition(MD, "san-juan-hill", { slum_label_verified: true });

  it("says the pages haven't been read, with the ED list, when nothing is cached", async () => {
    const cache = createReaderCache(new MemoryKv());
    const index = await buildStreetIndex({ city: "manhattan", districts: [district], pageIndex, cache, aliases: { manhattan: [], boston: [] } });
    expect(index.anyCached).toBe(false);
    const html = renderToStaticMarkup(<ExhibitionView exhibition={exhibition} index={index} />);
    expect(html).toContain(UNREAD_STATEMENT.replace("haven't", "haven&#x27;t"));
    expect(html).toContain("District 31-345");
    expect(html).toContain("Bounded by W. 61st");
    expect(html).not.toContain("/record/");
  });

  it("lists house numbers whose street matches a Side, each linked to its record, and shows no name", async () => {
    const cache = createReaderCache(new MemoryKv());
    await cache.putScan({ ed: "31-345", file: "p1.jpg" }, {
      v: 1,
      entries: [
        { line: 1, house_number: "112", unit: "", street: "W. 61st St", confidence: "high" },
        { line: 2, house_number: "114", unit: "", street: "W. 61st St", confidence: "high" },
        { line: 3, house_number: "9", unit: "", street: "Broadway", confidence: "high" },
      ],
    });
    const index = await buildStreetIndex({ city: "manhattan", districts: [district], pageIndex, cache, aliases: { manhattan: [], boston: [] } });
    expect(index.anyCached).toBe(true);
    expect(index.streets.map((s) => s.street)).toEqual(["Amsterdam Ave.", "W. 61st"]);
    expect(index.streets[1]!.houses.map((h) => h.house)).toEqual(["112", "114"]);
    expect(index.streets[0]!.houses).toEqual([]);
    const html = renderToStaticMarkup(<ExhibitionView exhibition={exhibition} index={index} />);
    expect(html).toContain('href="/record/manhattan/');
    expect(html).not.toContain("haven&#x27;t been read");
  });
});

describe("the exhibition fallback rows and street list", () => {
  it("builds a compact row from the Bounded by clause, never the raw description", () => {
    const boston = "Boston city - That part of Ward 3 (Tract H-4 - part) Bounded by Green; Chardon; Cambridge; Lynde. This Enumeration District consists of the following blocks: 7, 20";
    expect(boundedBy(boston)).toBe("Bounded by Green, Chardon, Cambridge, Lynde");
    const man = "Manhattan borough - That part of Assembly District 3 (Tract 149 - part) Bounded by W. 65th from and including dwelling at house number 148; Broadway, Columbus Ave.; W. 64th to and excluding dwelling at house number 151.; This Enumeration District consists of the following block: 4 - part";
    expect(boundedBy(man)).toBe("Bounded by W. 65th, Broadway, Columbus Ave, W. 64th");
    const project = "Manhattan borough - That part of Assembly District 3 (Tract 151 - part), comprising part of Amsterdam Housing Project. See boundaries shown on Map #23.; This Enumeration District consists of the following block: 1";
    expect(boundedBy(project)).toBe("Amsterdam Housing Project");
    expect(boundedBy("Manhattan borough - nothing useful")).toBe("");
  });

  it("normalises stray punctuation in the NARA text", () => {
    const d = "Manhattan borough - That part of Assembly District 3 (Tract 149 - part) Bounded by Amsterdam Ave.. W. 64th. West End Ave; Broadway. This Enumeration District consists of the following block: 4";
    expect(boundedBy(d)).toBe("Bounded by Amsterdam Ave · W. 64th · West End Ave, Broadway");
    expect(boundedBy(d)).not.toMatch(/\.\.|th\./);
  });

  it("drops non-street sides with the Suggestion_Builder rules and shows title case", async () => {
    const sides = ["Hudson River", "West boundary of play ground", "W. 58th extended", "Amsterdam Ave.. W. 64th. West End Ave", "AMSTERDAM AVE., W. 64TH, WEST END AVE", "COLUMBUS AVE", "W. 59th"];
    const d: ShowcaseEd = { ed: "31-345", boundary: "", sides };
    const index = await buildStreetIndex({ city: "manhattan", districts: [d], pageIndex: null, cache: null, aliases: { manhattan: [], boston: [] } });
    expect(index.streets.map((s) => s.display)).toEqual(["Columbus Ave", "W. 59th"]);
    expect(titleCase("McLean")).toBe("McLean");
  });
});
