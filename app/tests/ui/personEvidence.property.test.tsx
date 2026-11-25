// @vitest-environment jsdom
// Feature: experience, Property 4: No person is rendered without ED, page and line
// Validates: Requirements 8.5, 8.9, 8.10, 10.5, 23.3, 25.5
//
// Subject: `RecordView` (and so MatchSection, HouseholdGroup, PersonRow, EvidenceFigure, HeaderBlock, FactsList) rendered
// in jsdom over generated LookupResults. A result holds 1 to 2 matches of 1 to 2 segments of up to 6 persons. Each person
// is valid, or broken in one way: no Evidence, null Evidence, an empty/blank/missing ED or file, a line outside 1..30
// (0, 31, 1.5, NaN, missing, a string), or no Person_Record. Every valid person carries any Legibility, any evidence
// geometry (detected line crop, calibrated thumbnail, withheld page), a ditto flag and arbitrary field text.
//
// Race-like words (Negro, White, Colored, ...) are placed where the UI must never read them: `sex`, extra properties of
// PersonRecord / PersonOut / Evidence / PageHeader / SegmentOut / MatchOut / LookupResult (`race`, `color`,
// `relationship_notes`, `nativity_raw`, raw header text, ...). Each carries the marker `⟦tag⟧`, which no generated
// text can contain, so a leak is found by a plain substring search of the text, every attribute and the serialised HTML.
//
//   4a  the rows rendered equal the persons that pass the gate; each carries SHEET s · LINE n, DISTRICT ed, the accessible
//       text "..., Sheet s, line n, district ed." and a working evidence control (an enabled button named "Open sheet s,
//       line n on the page" around an image, or the Withheld_Note); a person that fails the gate leaves no trace (no
//       name text, no row), and a result with no shown person says so.
//   4b  a row shows only the five fields (the `dd` values are the non-empty relationship, age, birthplace, occupation,
//       industry, in order); the line-crop alt is exactly "Line N: NAME, RELATIONSHIP, age A, born B"; no race-like
//       marker is in the text, in any attribute or in the serialised HTML.
//   4c  names are set as generated ("Surname, Given", no trimming of inner text, no case change, no correction); an
//       `unclear` reading shows its note and keeps its spelling; an `illegible` reading shows "illegible" and no part of
//       the stored name; a `clear` reading shows no uncertainty note.
//
// Offline: no network, no model call. Seed: a fresh seed per run, printed with console.info and passed to fast-check.
// To replay a failure set PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import { cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { RecordView } from "../../src/components/RecordView/RecordView";
import type { Evidence, LookupResult, MatchOut, PageHeader, PersonOut, PersonRecord, SegmentOut } from "../../src/lib/reader/types";
import { EVIDENCE_TEXT, NO_SHOWN_PERSONS, RECORD_TEXT } from "../../src/lib/ui/messages";
import { VERSIONS } from "./recordFixture";

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (process.env.PROPERTY_QUICK === "1") return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}
const SEED = readSeed();
console.info(`Property 4 (personEvidence.property.test.tsx): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);
const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;
const params = { seed: SEED, numRuns: RUNS };

afterEach(() => cleanup());

// ---------- generators ----------

const LETTERS = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZéñü"];
// Text of a person field: letters, digits, spaces, and characters HTML and URLs treat specially. No `⟦ ⟧ ‹ ›` (the markers).
const CHARS = [...LETTERS, ..."0123456789 '-./?&<>\"%#"];
const text = (max: number) => fc.array(fc.constantFrom(...CHARS), { maxLength: max }).map((a) => a.join(""));
/** Starts with a letter, no trailing space; inner spacing, case and punctuation are free. */
const word = (max: number) => fc.tuple(fc.constantFrom(...LETTERS), text(max)).map(([a, b]) => (a + b).trimEnd());
/** A name part: nothing, blanks only, or a word. */
const namePart = fc.oneof({ weight: 1, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.constantFrom(" ", "   ") }, { weight: 6, arbitrary: word(14) });
/** A field that is shown after trimming: any text, possibly with outer blanks or only blanks. */
const field = fc.oneof({ weight: 1, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.constantFrom(" ", "  ") }, { weight: 6, arbitrary: text(14) });
const sheetNumber = fc.oneof(
  fc.constant(null),
  fc.constantFrom("", "  "),
  fc.constantFrom("7", "70", "71", "72", "7A", "103", "1-B"),
);

const INVALID_KINDS = [
  "no_evidence",
  "null_evidence",
  "empty_ed",
  "blank_ed",
  "missing_ed",
  "empty_file",
  "missing_file",
  "line_0",
  "line_31",
  "line_negative",
  "line_fraction",
  "line_nan",
  "line_missing",
  "line_string",
  "no_person",
  "null_person",
] as const;
type Kind = "valid" | (typeof INVALID_KINDS)[number];

const personSpec = fc.record({
  kind: fc.oneof({ weight: 5, arbitrary: fc.constant<Kind>("valid") }, { weight: 3, arbitrary: fc.constantFrom<Kind>(...INVALID_KINDS) }),
  surname: namePart,
  given: namePart,
  relationship: field,
  age: field,
  birthplace: field,
  occupation: field,
  industry: field,
  legibility: fc.constantFrom<PersonRecord["legibility"]>("clear", "clear", "unclear", "illegible"),
  ditto: fc.boolean(),
  geometry: fc.constantFrom<Evidence["geometry_source"]>("detected", "calibrated"),
});

const segmentSpec = fc.record({
  status: fc.constantFrom<SegmentOut["status"]>("read", "read", "no_persons", "not_read"),
  geometry: fc.constantFrom<SegmentOut["geometry_source"]>("detected", "calibrated", null),
  suppressed: fc.boolean(),
  imageIndex: fc.integer({ min: 1, max: 20 }),
  // `null` is a header that was not read; otherwise a header with a sheet number (maybe none) and its other two fields.
  header: fc.option(
    fc.record({ sheet: sheetNumber, date: fc.option(word(10), { nil: null }), enumerator: fc.option(word(14), { nil: null }) }),
    { nil: null, freq: 5 },
  ),
  units: fc.array(fc.record({ line: fc.integer({ min: 1, max: 29 }), unit: fc.constantFrom("1F", "2F", "3B", "A", "unit 4") }), { maxLength: 4 }),
  lines: fc.shuffledSubarray(
    Array.from({ length: 29 }, (_, i) => i + 1),
    { minLength: 6, maxLength: 6 },
  ),
  persons: fc.array(personSpec, { maxLength: 6 }),
});

const resultSpec = fc.record({
  salt: fc.nat(1000),
  lowConfidence: fc.boolean(),
  matches: fc.array(fc.record({ segments: fc.array(segmentSpec, { minLength: 1, maxLength: 2 }) }), { minLength: 1, maxLength: 2 }),
});
type Spec = typeof resultSpec extends fc.Arbitrary<infer T> ? T : never;

// ---------- building a result and what it must render ----------

const RACE_WORDS = ["Negro", "White", "Colored", "Mulatto", "Race: Neg", "Indian", "Chinese", "Mexican", "W", "Neg"];
const FORBIDDEN_MARKERS = ["\u27e6", "\u27e7", "\u2039", "\u203a"]; // ⟦ ⟧ ‹ ›

interface ExpectedRow {
  id: string;
  file: string;
  ed: string;
  line: number;
  sheet: string;
  name: string;
  nameIsUncertain: boolean;
  legibility: PersonRecord["legibility"];
  ditto: boolean;
  five: string[];
  state: "withheld" | "line_crop" | "calibrated";
  alt: string;
  lineCropUrl: string;
}

function build(spec: Spec) {
  const sentinels: string[] = [];
  const hidden: string[] = []; // names that must never appear: broken persons and the stored name of an illegible reading
  let k = 0;
  let n = 0;
  const race = (tag: string): string => {
    const s = `${RACE_WORDS[(spec.salt + k++) % RACE_WORDS.length]} \u27e6${tag}\u27e7`;
    sentinels.push(s);
    return s;
  };
  const rows: ExpectedRow[] = [];
  let shownCount = 0;

  const matches: MatchOut[] = spec.matches.map((m, mi) => {
    const ed = `${31 + mi}-${533 + mi}`;
    const segments: SegmentOut[] = m.segments.map((s, si) => {
      const file = `4329-NY-${mi}${si}.jpg`;
      const suppressed_lines = s.suppressed ? [30] : [];
      const header: PageHeader | null =
        s.header === null
          ? null
          : ({
              v: 1,
              date_started: s.header.date,
              sheet_number: s.header.sheet,
              enumerator_name: s.header.enumerator,
              raw_text: race("header.raw_text"),
              race: race("header.race"),
              color: race("header.color"),
            } as PageHeader);
      const sheet = s.header?.sheet && s.header.sheet.trim() !== "" ? s.header.sheet : `image ${s.imageIndex}`;
      const withheldPage = suppressed_lines.length > 0 && s.geometry !== "detected";

      const persons = s.persons.map((p, pi): PersonOut => {
        const line = s.lines[pi]!;
        const id = n++;
        const valid = p.kind === "valid";
        const surname = valid ? (p.legibility === "illegible" ? `\u2039g${id}\u203a` : p.surname) : `\u2039x${id}\u203a`;
        const given = valid ? (p.legibility === "illegible" ? `\u2039G${id}\u203a` : p.given) : `\u2039y${id}\u203a`;
        if (!valid || p.legibility === "illegible") hidden.push(surname, given);
        const person = {
          line,
          surname,
          given_name: given,
          surname_from_ditto: p.ditto,
          relationship: p.relationship,
          sex: race("person.sex"),
          age_as_written: p.age,
          birthplace: p.birthplace,
          occupation: p.occupation,
          industry: p.industry,
          legibility: p.legibility,
          // neighbours of the shown fields and other fields a reader might one day add
          race: race("person.race"),
          color: race("person.color"),
          relationship_notes: race("person.relationship_notes"),
          nativity_raw: race("person.nativity_raw"),
        } as PersonRecord;
        const evidence = {
          ed,
          file,
          image_url: `https://example.invalid/${file}`,
          image_index: s.imageIndex,
          line,
          line_crop_url: `/api/reader/line/${ed}/${file}/${line}?g=1`,
          line_box_pct: { x: 0, y: 10, w: 100, h: 3 },
          geometry_source: p.geometry,
          race: race("evidence.race"),
          ocr_text: race("evidence.ocr_text"),
        } as Evidence;
        const out: Record<string, unknown> = { person, evidence, race: race("person_out.race"), color: race("person_out.color") };
        const bad = evidence as unknown as Record<string, unknown>;
        switch (p.kind) {
          case "no_evidence": delete out.evidence; break;
          case "null_evidence": out.evidence = null; break;
          case "empty_ed": bad.ed = ""; break;
          case "blank_ed": bad.ed = "   "; break;
          case "missing_ed": delete bad.ed; break;
          case "empty_file": bad.file = ""; break;
          case "missing_file": delete bad.file; break;
          case "line_0": bad.line = 0; break;
          case "line_31": bad.line = 31; break;
          case "line_negative": bad.line = -3; break;
          case "line_fraction": bad.line = 1.5; break;
          case "line_nan": bad.line = Number.NaN; break;
          case "line_missing": delete bad.line; break;
          case "line_string": bad.line = String(line); break;
          case "no_person": delete out.person; break;
          case "null_person": out.person = null; break;
          case "valid": break;
        }
        if (valid) {
          shownCount++;
          const name = p.legibility === "illegible" ? "illegible" : [surname, given].map((x) => x.trim()).filter((x) => x !== "").join(", ") || "illegible";
          const rel = p.relationship.trim();
          const age = p.age.trim();
          const born = p.birthplace.trim();
          rows.push({
            id: `person-${file}-${line}`,
            file,
            ed,
            line,
            sheet,
            name,
            nameIsUncertain: p.legibility !== "clear",
            legibility: p.legibility,
            ditto: p.ditto,
            five: [rel, age, born, p.occupation.trim(), p.industry.trim()].filter((x) => x !== ""),
            state: withheldPage ? "withheld" : p.geometry === "detected" ? "line_crop" : "calibrated",
            alt: `Line ${line}: ${[name, rel, age === "" ? "" : `age ${age}`, born === "" ? "" : `born ${born}`].filter((x) => x !== "").join(", ")}`,
            lineCropUrl: evidence.line_crop_url,
          });
        }
        return out as unknown as PersonOut;
      });

      return {
        file,
        image_index: s.imageIndex,
        first_line: 1,
        last_line: 30,
        ed,
        status: s.status,
        persons,
        suppressed_lines,
        header,
        header_crop_url: `/api/reader/header/${ed}/${file}`,
        units: s.units.map((u) => ({ line: u.line, unit: u.unit })),
        geometry_source: s.geometry,
        raw_header_text: race("segment.raw_header_text"),
        race_column: race("segment.race_column"),
      } as SegmentOut;
    });
    return {
      ed,
      match_strength: "exact",
      low_confidence: spec.lowConfidence,
      house_number: "74",
      written_streets: ["E 7th St"],
      street_basis: "written",
      street_snapped_to: "",
      segments,
      race_summary: race("match.race_summary"),
    } as MatchOut;
  });

  const result = {
    outcome: "found",
    message: "Found.",
    candidate_eds: matches.map((m) => m.ed),
    matches,
    unchecked_pages: [],
    race_note: race("result.race_note"),
  } as LookupResult;
  return { result, sentinels, hidden, rows, shownCount };
}

function renderRecord(result: LookupResult) {
  return render(
    <RecordView address="74 E 7th St" city="manhattan" result={result} resolve={null} notices={[]} service={null} versions={VERSIONS} />,
  );
}

/** Every place a race-like marker or a hidden name could be: the text, each attribute, the serialised HTML. */
function leaks(needles: readonly string[]): string[] {
  const found: string[] = [];
  const body = document.body;
  const text = body.textContent ?? "";
  const html = body.innerHTML;
  const attrs: string[] = [];
  for (const el of [document.documentElement, ...document.querySelectorAll("*")]) {
    for (const a of el.getAttributeNames()) attrs.push(`${a}=${el.getAttribute(a)}`);
  }
  const attrText = attrs.join("\n");
  for (const needle of [...FORBIDDEN_MARKERS, ...needles]) {
    if (needle === "") continue;
    if (text.includes(needle)) found.push(`text: ${needle}`);
    if (attrText.includes(needle)) found.push(`attribute: ${needle}`);
    if (html.includes(needle)) found.push(`html: ${needle}`);
    // an HTML-escaped or URL-encoded copy would be a leak too
    const enc = encodeURIComponent(needle);
    if (enc !== needle && (html.includes(enc) || attrText.includes(enc))) found.push(`encoded: ${needle}`);
  }
  return found;
}

const rowOf = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-person][aria-labelledby="${id}"]`);

// ---------- properties ----------

describe("Property 4: No person is rendered without ED, page and line", () => {
  it("4a: rows equal the persons that pass the gate; each has its ED, sheet, line and a working evidence control; broken persons leave no trace", () => {
    fc.assert(
      fc.property(resultSpec, (spec) => {
        const { result, rows, hidden, shownCount } = build(spec);
        renderRecord(result);
        try {
          const rendered = [...document.querySelectorAll<HTMLElement>("[data-person]")];
          expect(rendered).toHaveLength(shownCount);
          expect(new Set(rendered.map((r) => r.getAttribute("aria-labelledby")))).toEqual(new Set(rows.map((r) => r.id)));

          for (const exp of rows) {
            const row = rowOf(exp.id);
            expect(row, `row ${exp.id}`).not.toBeNull();
            const lower = (row!.textContent ?? "").toLowerCase();
            // the visible reference: sheet, line, district
            expect(lower).toContain(`sheet ${exp.sheet} \u00b7 line ${exp.line}`.toLowerCase());
            expect(lower).toContain(`district ${exp.ed}`.toLowerCase());
            expect(row!.getAttribute("data-line")).toBe(String(exp.line));
            // the accessible text
            const label = document.getElementById(exp.id)!;
            expect(label.textContent!.endsWith(`. Sheet ${exp.sheet}, line ${exp.line}, district ${exp.ed}.`)).toBe(true);
            // the evidence control
            if (exp.state === "withheld") {
              // the note is said once per sheet above the rows, not on the row
              expect(row!.textContent).not.toContain(EVIDENCE_TEXT.withheldNote);
              expect(row!.querySelector('button[aria-label^="See it on the page"]')).toBeNull();
              expect(row!.querySelector("img")).toBeNull();
              expect(row!.querySelector('button[aria-label^="Open sheet"]')).toBeNull();
            } else if (exp.state === "calibrated") {
              // text reference and a See-it button, no image in the row; the thumbnail is shown once per sheet
              expect(row!.querySelector("img")).toBeNull();
              const buttons = [...row!.querySelectorAll<HTMLButtonElement>("button")].filter(
                (b) => b.getAttribute("aria-label") === `See it on the page: sheet ${exp.sheet}, line ${exp.line}`,
              );
              expect(buttons).toHaveLength(1);
              expect(buttons[0]!.disabled).toBe(false);
              expect(buttons[0]!.textContent).toBe("See it on the page");
              fireEvent.click(buttons[0]!);
              const thumbs = [...document.querySelectorAll<HTMLImageElement>("[data-sheet-thumbnail] img")];
              expect(thumbs.some((t) => (t.getAttribute("src") ?? "").includes(`/${encodeURIComponent(exp.ed)}/${encodeURIComponent(exp.file)}?size=thumb`))).toBe(true);
            } else {
              const buttons = [...row!.querySelectorAll<HTMLButtonElement>("button")].filter(
                (b) => b.getAttribute("aria-label") === `Open sheet ${exp.sheet}, line ${exp.line} on the page`,
              );
              expect(buttons).toHaveLength(1);
              const btn = buttons[0]!;
              expect(btn.disabled).toBe(false);
              expect(btn.type).toBe("button");
              const img = btn.querySelector("img")!;
              expect(img.getAttribute("src") ?? "").not.toBe("");
              expect((img.getAttribute("alt") ?? "").trim()).not.toBe("");
              expect(img.getAttribute("src")).toContain(exp.lineCropUrl);
              fireEvent.click(btn); // the control can be activated
            }
            expect(row!.querySelector("[data-report-link]")).not.toBeNull();
          }

          // broken persons leave no name text anywhere
          expect(leaks(hidden.filter((h) => !rows.some((r) => r.name === h)))).toEqual([]);
          if (shownCount === 0) {
            expect(document.body.textContent).toContain(NO_SHOWN_PERSONS);
            expect(document.querySelectorAll("[data-person], [data-household]")).toHaveLength(0);
          }
        } finally {
          cleanup();
        }
      }),
      params,
    );
  });

  it("4b: only the five fields render, the line-crop alt reads from them only, and no race-like value reaches the text, an attribute or the HTML", () => {
    fc.assert(
      fc.property(resultSpec, (spec) => {
        const { result, rows, sentinels, hidden } = build(spec);
        renderRecord(result);
        try {
          expect(sentinels.length).toBeGreaterThan(0);
          expect(leaks([...sentinels, ...hidden])).toEqual([]);
          for (const exp of rows) {
            const row = rowOf(exp.id)!;
            const dds = [...row.querySelectorAll("dd")].map((d) => d.textContent);
            expect(dds).toEqual(exp.five);
            const dts = [...row.querySelectorAll("dt")].map((d) => d.textContent);
            for (const t of dts) expect(["Relationship", "Age", "Birthplace", "Occupation", "Industry"]).toContain(t);
            expect(dts).toHaveLength(exp.five.length);
            const img = row.querySelector("img");
            if (exp.state === "line_crop") expect(img!.getAttribute("alt")).toBe(exp.alt);
            if (exp.state === "calibrated") expect(img).toBeNull();
          }
        } finally {
          cleanup();
        }
      }),
      params,
    );
  });

  it("4c: names are set as generated; unclear keeps its spelling and says so; illegible shows no stored name", () => {
    fc.assert(
      fc.property(resultSpec, (spec) => {
        const { result, rows } = build(spec);
        renderRecord(result);
        try {
          for (const exp of rows) {
            const row = rowOf(exp.id)!;
            const heading = row.querySelector("h3")!;
            expect(heading.textContent).toBe(exp.name);
            expect(heading.getAttribute("data-legibility")).toBe(exp.legibility);
            const label = document.getElementById(exp.id)!.textContent!;
            expect(label.startsWith(`${exp.name}`)).toBe(true);
            const rowText = row.textContent ?? "";
            expect(rowText.includes(RECORD_TEXT.unclearNote)).toBe(exp.legibility === "unclear");
            expect(rowText.includes(RECORD_TEXT.dittoNote)).toBe(exp.ditto);
            if (exp.legibility === "illegible") {
              expect(exp.name).toBe("illegible");
              expect(rowText).not.toMatch(/[\u2039\u203a]/);
            }
            if (exp.legibility === "clear") expect(rowText).not.toContain("uncertain");
          }
        } finally {
          cleanup();
        }
      }),
      params,
    );
  });
});

describe("Property 4: the leak detector has teeth", () => {
  const sample = (): Spec => ({
    salt: 0,
    lowConfidence: false,
    matches: [
      {
        segments: [
          {
            status: "read",
            geometry: "detected",
            suppressed: false,
            imageIndex: 3,
            header: { sheet: "7", date: "April 27, 1950", enumerator: "Sidney Kluger" },
            units: [],
            lines: [1, 2, 3, 4, 5, 6],
            persons: [
              { kind: "valid", surname: "Prostak", given: "John", relationship: "Head", age: "45", birthplace: "Poland", occupation: "Cook", industry: "restaurant", legibility: "clear", ditto: false, geometry: "detected" },
            ],
          },
        ],
      },
    ],
  });

  it("finds a marker in the text, in an attribute and in a name that must stay hidden", () => {
    const { result, sentinels, hidden } = build(sample());
    renderRecord(result);
    expect(leaks([...sentinels, ...hidden])).toEqual([]);
    const row = document.querySelector("[data-person]")!;
    row.setAttribute("data-x", sentinels[0]!);
    expect(leaks(sentinels).length).toBeGreaterThan(0);
    row.removeAttribute("data-x");
    row.querySelector("dd")!.textContent = `${sentinels[1]}`;
    expect(leaks(sentinels).length).toBeGreaterThan(0);
  });

  it("counts a person without an ED as not shown and shows the one with an ED", () => {
    const spec = sample();
    spec.matches[0]!.segments[0]!.persons.push({ ...spec.matches[0]!.segments[0]!.persons[0]!, kind: "empty_ed" });
    const { result, shownCount, hidden } = build(spec);
    renderRecord(result);
    expect(shownCount).toBe(1);
    expect(document.querySelectorAll("[data-person]")).toHaveLength(1);
    expect(leaks(hidden)).toEqual([]);
  });
});
