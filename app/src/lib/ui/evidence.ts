// Evidence_Figure choice, captions and alt text (experience spec, design section 8; Requirements 8.10, 10.1 to 10.5, 10.9).
// Browser-safe, pure. Builds text only from Person_Record fields (name, relationship, age, birthplace, line) and from
// the Evidence reference (ED, file, line, image index) and the Header_Reading sheet number. It never reads any other
// field, so nothing outside the five shown person fields can reach an image alt text.

import type { Evidence, PersonOut, PersonRecord, SegmentOut } from "../reader/types";
import { EVIDENCE_TEXT } from "./messages";
import { displayName } from "./personLabel";

const LINES_PER_PAGE = 30;

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * The single gate of a Person_Row (Req 8.10): the person is shown only when it has a Person_Record and Evidence with
 * a non-empty ED and file and an integer line from 1 to 30. Anything else is not rendered, and not counted.
 */
export function validPerson(p: unknown): p is PersonOut {
  if (typeof p !== "object" || p === null) return false;
  const { person, evidence } = p as { person?: unknown; evidence?: unknown };
  if (typeof person !== "object" || person === null) return false;
  if (typeof evidence !== "object" || evidence === null) return false;
  const ev = evidence as Partial<Evidence>;
  return isText(ev.ed) && isText(ev.file) && Number.isInteger(ev.line) && (ev.line as number) >= 1 && (ev.line as number) <= LINES_PER_PAGE;
}

/**
 * The sheet label of a Page: the Header_Reading sheet number exactly as written, or `image I` (the Evidence image
 * index) when the header has none (Req 10.3, Calibrated_Caption).
 */
export function sheetLabel(sheetNumber: string | null | undefined, imageIndex: number): string {
  return typeof sheetNumber === "string" && sheetNumber.trim() !== "" ? sheetNumber : `image ${imageIndex}`;
}

/**
 * A Withheld_Page as the client sees it: a line on the Page is suppressed and the Page_Geometry is not `detected`
 * (a mask could not be placed). No image derived from such a page is requested, the Header_Crop included.
 */
export const isWithheldPage = (segment: Pick<SegmentOut, "suppressed_lines" | "geometry_source">): boolean =>
  segment.suppressed_lines.length > 0 && segment.geometry_source !== "detected";

/** Req 10.1: `SHEET S · LINE N`. */
export const detectedCaption = (sheet: string, line: number): string => `SHEET ${sheet} \u00b7 LINE ${line}`;

/** Calibrated_Caption: `Sheet S · line N (line numbers are printed in the left margin)`. */
export const calibratedCaption = (sheet: string, line: number): string =>
  `Sheet ${sheet} \u00b7 line ${line} (line numbers are printed in the left margin)`;

/** The text reference of a person on a calibrated page: `Sheet S · line N`. */
export const sheetLineText = (sheet: string, line: number): string => `Sheet ${sheet} \u00b7 line ${line}`;

/** `lines A\u2013B` (en dash), or `line A` when the range is one line. */
export const lineRangeText = (first: number, last: number): string => (first === last ? `line ${first}` : `lines ${first}\u2013${last}`);

/** Caption of the Name_Side_Thumbnail of a calibrated sheet: `Sheet 7 \u00b7 lines 1\u201314 (line numbers are printed in the left margin)`. */
export const calibratedSheetCaption = (sheet: string, first: number, last: number): string =>
  `Sheet ${sheet} \u00b7 ${lineRangeText(first, last)} (line numbers are printed in the left margin)`;

/** Accessible name of the "See it on the page" button of a person on a calibrated page. */
export const seeItName = (sheet: string, line: number): string => `${EVIDENCE_TEXT.seeItOnPage}: sheet ${sheet}, line ${line}`;

/** Req 10.3: the accessible name of the Evidence_Figure button. */
export const openPageName = (sheet: string, line: number): string => `Open sheet ${sheet}, line ${line} on the page`;

/** The ED, sheet and line reference that stays visible in every state of the figure (Req 10.7, 10.9). */
export const evidenceReference = (ed: string, sheet: string, line: number): string => `SHEET ${sheet} \u00b7 LINE ${line} \u00b7 DISTRICT ${ed}`;

/** Fixed image sizes of the figure, so that loading moves nothing (Req 10.6). */
export const LINE_CROP_SIZE = { width: 800, height: 60 } as const;
export const THUMB_SIZE = { width: 144, height: 360 } as const;

/** The asset versions that Page_Image URLs carry (design "Asset versions"). */
export interface AssetVersions {
  g: string;
  s: string;
}

/** `/api/reader/page/<ed>/<file>?size=thumb&g=..&s=..`. Without versions the query has only `size`. */
export function thumbUrl(ed: string, file: string, versions?: AssetVersions): string {
  const v = versions ? `&g=${encodeURIComponent(versions.g)}&s=${encodeURIComponent(versions.s)}` : "";
  return `/api/reader/page/${encodeURIComponent(ed)}/${encodeURIComponent(file)}?size=thumb${v}`;
}

interface ChoiceBase {
  /** `SHEET S · LINE N · DISTRICT ED`, always shown. */
  reference: string;
  /** The accessible name of the figure button. */
  buttonName: string;
}
export type EvidenceChoice =
  | (ChoiceBase & { kind: "withheld"; note: string | null })
  | (ChoiceBase & { kind: "line_crop"; src: string; width: number; height: number; caption: string })
  | (ChoiceBase & { kind: "calibrated"; caption: string; buttonName: string });

/**
 * What the Evidence_Figure shows (design table of section 8).
 *
 * - withheld: the `withheld` flag (a 410 seen by the client), or a segment with suppressed lines whose Geometry_Source
 *   is not `detected` (a Withheld_Page). The result has no `src`, so no image of the page is requested (Req 10.9).
 *   A Withheld_Page known at render time has `note: null`: the Withheld_Note is said once per sheet by `withheldSheets`,
 *   and the row shows its text reference only. Only a 410 seen late (the flag) carries the note on the row itself.
 * - detected evidence: the Line_Crop with `SHEET S · LINE N`.
 * - calibrated evidence: the Name_Side_Thumbnail with the Calibrated_Caption, and no Line_Crop (Req 10.2).
 */
export function chooseEvidence(
  ev: Pick<Evidence, "ed" | "file" | "line" | "image_index" | "line_crop_url" | "geometry_source">,
  segment: Pick<SegmentOut, "header" | "suppressed_lines" | "geometry_source">,
  withheld: boolean,
  versions?: AssetVersions,
): EvidenceChoice {
  const sheet = sheetLabel(segment.header?.sheet_number, ev.image_index);
  const base: ChoiceBase = {
    reference: evidenceReference(ev.ed, sheet, ev.line),
    buttonName: openPageName(sheet, ev.line),
  };
  if (withheld) return { ...base, kind: "withheld", note: EVIDENCE_TEXT.withheldNote };
  if (isWithheldPage(segment)) return { ...base, kind: "withheld", note: null };
  if (ev.geometry_source === "detected") {
    return { ...base, kind: "line_crop", src: ev.line_crop_url, ...LINE_CROP_SIZE, caption: detectedCaption(sheet, ev.line) };
  }
  // Calibrated: the row shows text only. The Name_Side_Thumbnail is shown once per sheet (`calibratedSheets`).
  return { ...base, kind: "calibrated", caption: sheetLineText(sheet, ev.line), buttonName: seeItName(sheet, ev.line) };
}

/** One calibrated sheet of a Match_Section: its Name_Side_Thumbnail is shown once, above the people of that sheet. */
export interface CalibratedSheet {
  ed: string;
  file: string;
  /** Sheet number as written, or `image I`. */
  sheet: string;
  firstLine: number;
  lastLine: number;
  src: string;
  width: number;
  height: number;
  caption: string;
  buttonName: string;
  /** The Evidence of the first person of the sheet: what the Page_Viewer opens on (without an outline). */
  evidence: Evidence;
}

/**
 * The calibrated sheets of a Match_Section, in segment order, one per file: a segment that is not a Withheld_Page and
 * has at least one valid person whose Evidence is not `detected`. The line range is the segment's, merged over
 * segments of one file.
 */
export function calibratedSheets(
  segments: readonly Pick<SegmentOut, "ed" | "file" | "image_index" | "header" | "first_line" | "last_line" | "suppressed_lines" | "geometry_source" | "persons">[],
  versions?: AssetVersions,
): CalibratedSheet[] {
  const byFile = new Map<string, CalibratedSheet>();
  for (const seg of segments) {
    if (isWithheldPage(seg)) continue;
    const first = seg.persons.find((p) => validPerson(p) && p.evidence.geometry_source !== "detected");
    if (first === undefined) continue;
    const sheet = sheetLabel(seg.header?.sheet_number, first.evidence.image_index);
    const have = byFile.get(`${seg.ed}/${seg.file}`);
    if (have !== undefined) {
      have.firstLine = Math.min(have.firstLine, seg.first_line);
      have.lastLine = Math.max(have.lastLine, seg.last_line);
    } else {
      byFile.set(`${seg.ed}/${seg.file}`, {
        ed: seg.ed,
        file: seg.file,
        sheet,
        firstLine: seg.first_line,
        lastLine: seg.last_line,
        src: thumbUrl(seg.ed, seg.file, versions),
        ...THUMB_SIZE,
        caption: "",
        buttonName: "",
        evidence: first.evidence,
      });
    }
  }
  return [...byFile.values()].map((c) => ({
    ...c,
    caption: calibratedSheetCaption(c.sheet, c.firstLine, c.lastLine),
    buttonName: `Open sheet ${c.sheet} on the page, ${lineRangeText(c.firstLine, c.lastLine)}`,
  }));
}

/** One Withheld_Page of a Match_Section: the Withheld_Note is said once for it, above the people of that sheet. */
export interface WithheldSheet {
  ed: string;
  file: string;
  /** Sheet number as written, or `image I`. */
  sheet: string;
  firstLine: number;
  lastLine: number;
  /** `Sheet 7 \u00b7 lines 1\u201314`. */
  caption: string;
}

/**
 * The Withheld_Pages of a Match_Section, in segment order, one per file, that have at least one valid person (Req 10.9).
 * The line range is the segment's, merged over segments of one file. Nothing here comes from the withheld person.
 */
export function withheldSheets(
  segments: readonly Pick<SegmentOut, "ed" | "file" | "image_index" | "header" | "first_line" | "last_line" | "suppressed_lines" | "geometry_source" | "persons">[],
): WithheldSheet[] {
  const byFile = new Map<string, WithheldSheet>();
  for (const seg of segments) {
    if (!isWithheldPage(seg)) continue;
    const first = seg.persons.find((p) => validPerson(p));
    if (first === undefined) continue;
    const key = `${seg.ed}/${seg.file}`;
    const have = byFile.get(key);
    if (have !== undefined) {
      have.firstLine = Math.min(have.firstLine, seg.first_line);
      have.lastLine = Math.max(have.lastLine, seg.last_line);
    } else {
      byFile.set(key, { ed: seg.ed, file: seg.file, sheet: sheetLabel(seg.header?.sheet_number, first.evidence.image_index), firstLine: seg.first_line, lastLine: seg.last_line, caption: "" });
    }
  }
  return [...byFile.values()].map((w) => ({ ...w, caption: `Sheet ${w.sheet} \u00b7 ${lineRangeText(w.firstLine, w.lastLine)}` }));
}

/**
 * The `alt` text of a Line_Crop (Req 10.5): `Line N: NAME, RELATIONSHIP, age AGE, born BIRTHPLACE`, from those
 * Person_Record fields only, as written, leaving out empty ones. An illegible reading gives "illegible" as the name.
 */
export function evidenceAlt(person: Pick<PersonRecord, "line" | "surname" | "given_name" | "legibility" | "relationship" | "age_as_written" | "birthplace">): string {
  const age = person.age_as_written.trim();
  const born = person.birthplace.trim();
  const parts = [displayName(person), person.relationship.trim(), age === "" ? "" : `age ${age}`, born === "" ? "" : `born ${born}`].filter((s) => s !== "");
  return `Line ${person.line}: ${parts.join(", ")}`;
}

/**
 * `/api/reader/line/<ed>/<file>/<line>?g=<Geometry_Version>`: the Line_Crop of a line that has no Evidence of its own
 * (a No_Person_Line, Req 8.15). The same path and query as `Evidence.line_crop_url`. Without versions there is no `g`.
 */
export function lineCropUrl(ed: string, file: string, line: number, versions?: AssetVersions): string {
  const g = versions ? `?g=${encodeURIComponent(versions.g)}` : "";
  return `/api/reader/line/${encodeURIComponent(ed)}/${encodeURIComponent(file)}/${line}${g}`;
}

/** Alt text of the Line_Crop of a line with no person: the line only, never a name (Req 10.5). */
export const noPersonAlt = (line: number): string => `Handwritten line ${line}, no person recorded`;
