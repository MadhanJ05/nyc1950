// Prompts, schemas, model IDs, Prompt_Versions and limits for the three reader model calls (scan, read, header).
//
// Changing ANY of the prompt, schema, model or max_tokens below changes the hash in prompts.lock.json.
// A test then fails until the matching Prompt_Version is bumped and the lock is updated,
// so cached results made with an old prompt can never be served under a new version (Req 10.1).
//
// Privacy (Req 12.1, 12.4, 18.16): no prompt asks for, and no schema has a field for, the items the
// evidence-and-privacy rules forbid. tests/test_reader_privacy.py scans this file's whole text, so
// those words must not appear even in comments.

export const SCAN_MODEL = "claude-haiku-5-5";
export const READ_MODEL = "claude-sonnet-5-5";
export const HEADER_MODEL = "claude-haiku-5-5";

export const SCAN_PROMPT_VERSION = "scan-2026-11-24a";
export const READ_PROMPT_VERSION = "read-2026-11-22a";
export const HEADER_PROMPT_VERSION = "header-2026-11-23a";

export const SCAN_MAX_TOKENS = 16000; // pipeline/run_pages.py (Req 4.1)
export const READ_MAX_TOKENS = 8000; // 30 people is about 3,600 tokens (decision D6)
export const HEADER_MAX_TOKENS = 500; // three short strings are about 60 tokens (Req 18)
export const EFFORT = "low"; // the recorded baselines were made at effort "low"

/**
 * The scan prompt is three parts joined by a blank line (design section 18.4): a head that names the two images, the
 * measured prompt of the page-finder prototype kept verbatim (SCAN_PROMPT_BASE), and a tail for the Manhattan and
 * Boston layout found in the live smoke test (house number above the unit; street names read from the rotated
 * Street_Crop).
 */
export const SCAN_PROMPT_HEAD = `You are given two images of the same page of the handwritten 1950 United States census (Form P1).
Image 1 shows the address columns: the printed line numbers and column 2, the house numbers and units. It is the source of house numbers, units and line numbers.
Image 2 shows column 1, the street names, cut from the same page and rotated 90 degrees clockwise so that the vertical writing reads horizontally. Line 1 is at the right end and line 30 is at the left end. Read street names from image 2.
Both images cover the same lines: a line at a given height in image 1 is at the same distance from the right edge in image 2.
The text below describes image 1.`;

/** Verbatim copy of PROMPT in pipeline/run_pages.py. A test compares the two texts. */
export const SCAN_PROMPT_BASE = `This image is from a page of the handwritten 1950 United States census (Form P1), showing the address columns.

Column 1, "Name of street, avenue, or road": street names are usually written vertically and span several lines. A street name applies to every line it spans and to the following lines until a different street name appears.
Column 2, "House (and apartment) number": usually written only on the first line of each dwelling. It may hold a house number plus an apartment, floor or position (for example "1648 / 3 Fl", "1623 / B12", "688 / 2"), or only an apartment number when the house number was given on an earlier line.

Return one entry for every printed line (1-30) that has something written in column 2:
- line: the printed line number.
- house_number: the house number written on that line, digits (and a fraction such as 1/2 if written) only. Use "" if only an apartment/floor/position is written on that line. If a number is crossed out and corrected, give the correction.
- unit: the apartment, floor or position exactly as written ("3 Fl", "Base", "Rear", "B12", "2"), or "".
- street: the street name that applies to this line, taken from column 1; "" if no street name is written anywhere on the page.
- confidence: "high" if the house number and unit are clearly legible, "low" otherwise.

Do not infer numbers that are not written on that line. Omit lines with nothing written in column 2.`;

export const SCAN_PROMPT_TAIL = `In Manhattan and Boston, a number written above an apartment or floor designation in the same column-2 cell is the house number, and the designation below it is the unit. Examples: "74" over "1F" gives house_number "74" and unit "1F"; "1393" over "1st" gives house_number "1393" and unit "1st"; "1417" over "Apt 101" gives house_number "1417" and unit "Apt 101".
Street names: read each street name from image 2 and apply it to every line that it spans. A name written once, vertically, covers every line beside it until the next name.`;

export const SCAN_PROMPT = [SCAN_PROMPT_HEAD, SCAN_PROMPT_BASE, SCAN_PROMPT_TAIL].join("\n\n");

/** Verbatim copy of SCHEMA in pipeline/run_pages.py (Python False written as false). */
export const SCAN_SCHEMA = {
  type: "object",
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        properties: {
          line: { type: "integer" },
          house_number: { type: "string" },
          unit: { type: "string" },
          street: { type: "string" },
          confidence: { type: "string", enum: ["high", "low"] },
        },
        required: ["line", "house_number", "unit", "street", "confidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["entries"],
  additionalProperties: false,
} as const;

/**
 * The run_households.py prompt with the age line replaced (age as written, "" if unreadable), the ditto
 * rule extended with surname_from_ditto, and a legibility line added.
 */
export const READ_PROMPT = `This image shows lines 1-30 of a page of the handwritten 1950 United States census (Form P1).
Transcribe every person listed. For each line that names a person, return:
- line: printed line number
- surname, given_name: as written ("Last name first" column). A dash or ditto mark under a surname means the same surname as the line above: write that surname out and set surname_from_ditto to true; otherwise set surname_from_ditto to false.
- relationship: relationship to head as written (head, wife, son, lodger, ...). If crossed out and replaced, give the replacement; if only crossed out, give "".
- sex: "M" or "F"
- age_as_written: the age exactly as written, as text ("34", "3/12" for an infant recorded in months, "" if it cannot be read).
- birthplace: state or country, spelled out in full (e.g. "Ill." -> "Illinois").
- occupation, industry: columns 20a and 20b as written, "" if blank.
- legibility: "clear" if every value on the line is clearly legible; "unclear" if any value is uncertain or any field other than the names cannot be read; "illegible" if the surname or given name cannot be read.
If a value cannot be read, return "" for it. Never guess or correct a value.
Spell names exactly as the enumerator wrote them, even if unusual. Skip lines that say "No one home", "vacant" or similar, and lines that are struck through.`;

/**
 * Exactly the Person_Record fields. `line` is an integer; the 1-30 range is enforced by the parser, because
 * numeric bounds may not be supported by structured outputs.
 */
export const READ_SCHEMA = {
  type: "object",
  properties: {
    persons: {
      type: "array",
      items: {
        type: "object",
        properties: {
          line: { type: "integer" },
          surname: { type: "string" },
          given_name: { type: "string" },
          surname_from_ditto: { type: "boolean" },
          relationship: { type: "string" },
          sex: { type: "string" },
          age_as_written: { type: "string" },
          birthplace: { type: "string" },
          occupation: { type: "string" },
          industry: { type: "string" },
          legibility: { type: "string", enum: ["clear", "unclear", "illegible"] },
        },
        required: [
          "line",
          "surname",
          "given_name",
          "surname_from_ditto",
          "relationship",
          "sex",
          "age_as_written",
          "birthplace",
          "occupation",
          "industry",
          "legibility",
        ],
        additionalProperties: false,
      },
    },
  },
  required: ["persons"],
  additionalProperties: false,
} as const;

/**
 * Header prompt (Req 18.4, 18.5): the three handwritten entries as written, or null. The "Checked by" entries
 * are named only to tell the model to ignore them.
 */
export const HEADER_PROMPT = `This image shows the header block at the top right of a page of the handwritten 1950 United States census (Form P1).
Return three values, each exactly as written, or null if the entry is blank or cannot be read:
- date_started: the handwritten entry in "Date sheet started", for example "April 27" or "4/6/50". Copy it as written. Do not complete it, convert it or add a year.
- sheet_number: the handwritten entry in the "Sheet number" box, as text. If a number is crossed out and replaced, give the replacement.
- enumerator_name: the name handwritten in "Enumerator's signature", spelled exactly as the enumerator wrote it, even if unusual.
Ignore the "Checked by" entries and everything else on the page.
If a value cannot be read, return null for it. Never guess, complete or correct a value.`;

/** Exactly the three Page_Header fields, all required, each a string or null. */
export const HEADER_SCHEMA = {
  type: "object",
  properties: {
    date_started: { anyOf: [{ type: "string" }, { type: "null" }] },
    sheet_number: { anyOf: [{ type: "string" }, { type: "null" }] },
    enumerator_name: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["date_started", "sheet_number", "enumerator_name"],
  additionalProperties: false,
} as const;

export type ReaderCallKind = "scan" | "read" | "header";

export interface ReaderRequestSpec {
  kind: ReaderCallKind;
  model: string;
  promptVersion: string;
  maxTokens: number;
  effort: typeof EFFORT;
  prompt: string;
  schema: object;
}

export const SCAN_REQUEST: ReaderRequestSpec = {
  kind: "scan",
  model: SCAN_MODEL,
  promptVersion: SCAN_PROMPT_VERSION,
  maxTokens: SCAN_MAX_TOKENS,
  effort: EFFORT,
  prompt: SCAN_PROMPT,
  schema: SCAN_SCHEMA,
};

export const READ_REQUEST: ReaderRequestSpec = {
  kind: "read",
  model: READ_MODEL,
  promptVersion: READ_PROMPT_VERSION,
  maxTokens: READ_MAX_TOKENS,
  effort: EFFORT,
  prompt: READ_PROMPT,
  schema: READ_SCHEMA,
};

export const HEADER_REQUEST: ReaderRequestSpec = {
  kind: "header",
  model: HEADER_MODEL,
  promptVersion: HEADER_PROMPT_VERSION,
  maxTokens: HEADER_MAX_TOKENS,
  effort: EFFORT,
  prompt: HEADER_PROMPT,
  schema: HEADER_SCHEMA,
};

/** JSON with object keys sorted at every level, no whitespace. Stable input for the lock hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const body = Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${body.join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The text the prompt lock hashes: prompt + canonical schema JSON + model + max_tokens, as one canonical JSON
 * object. The version string itself is not part of the hash.
 */
export function lockInput(spec: ReaderRequestSpec): string {
  return canonicalJson({
    prompt: spec.prompt,
    schema: spec.schema,
    model: spec.model,
    max_tokens: spec.maxTokens,
  });
}
