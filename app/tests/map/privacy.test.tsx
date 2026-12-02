// @vitest-environment jsdom
// The Map_App privacy sweep (nyc-map task 19.4; Requirements 30.1 to 30.5, 30.7 to 30.10). Offline, component level.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnswerFrame } from "@/components/answer/AnswerFrame";
import { RecordPanel } from "@/components/map/RecordPanel";
import { regionDescription, regionName } from "@/lib/map/region";
import { DEFAULT_TOGGLES } from "@/lib/map/controller";
import type { LookupResult, SearchReport } from "@/lib/reader/types";
import { foundResult, foundSegment, VERSIONS } from "../ui/recordFixture";

const SRC = join(__dirname, "..", "..", "src");
const REPO = join(__dirname, "..", "..", "..");
const RACE = ["Negro", "White", "Colored", "Mulatto", "Race: Neg", "Chinese", "Mexican"];

/** The found fixture with race-like values in every field a reader might carry, each tagged so a leak is named. */
function racyResult(): LookupResult {
  const seg = foundSegment();
  const persons = seg.persons.map((p, i) => ({
    ...p,
    person: { ...p.person, race: `${RACE[i % RACE.length]} ⟦person.race⟧`, color: `${RACE[(i + 1) % RACE.length]} ⟦person.color⟧` },
  }));
  const header = seg.header ? { ...seg.header, race: "Negro ⟦header.race⟧", raw_text: "White ⟦header.raw_text⟧" } : seg.header;
  return foundResult({ ...seg, persons, header } as typeof seg);
}

const props = { address: "74 E 7th St", city: "manhattan" as const, resolve: null, notices: [], service: null, versions: VERSIONS, lot: null };

describe("no race text (Req 30.1)", () => {
  it("the Record_Panel shows no race value in any text, label, alt or aria-label", () => {
    const html = renderToStaticMarkup(<RecordPanel {...props} result={racyResult()} rendering="server" />);
    expect(html).not.toContain("⟦");
    for (const w of ["Negro", "Mulatto", "Colored", "Race:"]) expect(html, w).not.toContain(w);
  });

  it("the Map_View's name and description name places, years and layers only", () => {
    const text = [regionName({ eds: ["31-533"], year: "1951", base: "photo" }), regionDescription(DEFAULT_TOGGLES, 3)].join(" ");
    for (const w of RACE) expect(text).not.toContain(w);
  });
});

describe("Report_Link everywhere (Req 30.7)", () => {
  it("is on every Record_Panel, Not_Found_Answer and Partial_Answer", () => {
    expect(renderToStaticMarkup(<RecordPanel {...props} result={foundResult()} rendering="server" />)).toMatch(/href="\/report\?/);
    const report = { house_number: "92", message: "m", nearby: [], street: "E 7th St", districts: [], pages_read: 0, total_pages: 0, unread_by_cause: {}, stop: null, retry: "none", reasons: [] } as unknown as SearchReport;
    for (const kind of ["not_found", "partial"] as const) {
      const html = renderToStaticMarkup(<AnswerFrame kind={kind} address="92 E 7th St" report={report} started={null} resolve={null} versions={VERSIONS} recordPath="/record/manhattan/92-E-7th-St" />);
      expect(html, kind).toMatch(/href="\/report\?/);
    }
  });
});

describe("suppressed lines (Req 30.3)", () => {
  it("are withheld in the Record_Panel: the person on a suppressed line is not shown", () => {
    const seg = foundSegment();
    const target = seg.persons[1];
    const html = renderToStaticMarkup(
      <RecordPanel {...props} rendering="server" result={foundResult({ ...seg, suppressed_lines: [target.evidence.line] })} />,
    );
    // Its row is gone (family members may share the surname, so the row's line is what is checked).
    expect(html).not.toMatch(new RegExp(`data-person=""[^>]*data-line="${target.evidence.line}"`));
    expect(html).toMatch(/data-person=""/);
  });
});

describe("no new page-derived image route (Req 30.4)", () => {
  it("lists exactly the API routes of the experience reader plus the Map_App's here, lot, photo, block, thumb and tiles", () => {
    const routes: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (e === "route.ts") routes.push(relative(join(SRC, "app", "api"), p));
      }
    };
    walk(join(SRC, "app", "api"));
    expect(routes.sort()).toEqual(
      [
        "here/route.ts",
        "lot/route.ts",
        // nyc-map Req 62 (30 Nov 2026): the Lot_Photo, the Archives' 1939–41 building photo of a lot. It reads no census
        // page and holds no person, so it is not a page-derived image.
        "photo/route.ts",
        // nyc-map Req 67 (2 Dec 2026): the Block_Walk's listing of a block's 1939–41 building photos and their portal
        // thumbnails. Neither reads a census page or holds a person.
        "block/route.ts",
        "photo/thumb/route.ts",
        "reader/header/[ed]/[file]/route.ts",
        "reader/line/[ed]/[file]/[line]/route.ts",
        "reader/lookup/route.ts",
        "reader/page/[ed]/[file]/route.ts",
        "reader/read/route.ts",
        "reader/scan/route.ts",
        "reader/strip/[ed]/[file]/route.ts",
        "removal/route.ts",
        "resolve/route.ts",
        "tiles/[layer]/[z]/[x]/[y]/route.ts",
      ].sort(),
    );
  });
});

describe("no Person_Record value in the Here_Route, the Landmark_Set or the Place_Card (Req 30.9)", () => {
  const PERSON_KEYS = ["surname", "given_name", "relationship", "age_as_written", "birthplace", "occupation", "industry", "race", "sex", "persons"];
  it("the Landmark_Set server copy and Map_Data carry only landmark and neighbourhood fields", () => {
    const set = JSON.parse(readFileSync(join(REPO, "data", "ref", "landmarks.json"), "utf8")) as { landmarks: Record<string, unknown>[]; neighbourhoods: Record<string, unknown>[] };
    const keys = new Set([...set.landmarks, ...set.neighbourhoods].flatMap((o) => Object.keys(o)));
    for (const k of PERSON_KEYS) expect(keys.has(k), k).toBe(false);
  });

  it("the Here_Route answer type holds lot, districts, neighbourhood, landmark and vanished only", () => {
    const src = readFileSync(join(SRC, "lib", "here", "here.ts"), "utf8");
    const start = src.indexOf("export interface HereResponse");
    const iface = src.slice(start, src.indexOf("\n}", start));
    expect(iface.match(/^ {2}(\w+):/gm)?.map((m) => m.trim().replace(":", "")).sort()).toEqual(["districts", "landmark", "lot", "neighbourhood", "vanished"]);
    const lot = src.slice(src.indexOf("export interface HereLot"), src.indexOf("}", src.indexOf("export interface HereLot")) + 1);
    for (const k of PERSON_KEYS) expect(lot, k).not.toMatch(new RegExp(`\\b${k}\\b`));
  });
});
