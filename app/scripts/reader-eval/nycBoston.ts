// NYC_Boston_Key support for the Reader_Harness and the NYC_Boston_Paid_Eval script (offline code only).
// Spec: .kiro/specs/page-reader/design.md section 20; requirements 14.19 to 14.24, 15.10 to 15.17.
//
// Manhattan and Boston write the house number above the apartment or floor in one column-2 cell and the street names
// vertically in column 1; the Chicago and Detroit Answer_Keys never exercised that. The coordinator hand-transcribed
// `tests/fixtures/house_numbers_key_nyc_boston.json` (owner-controlled, never edited to make a test pass).
//
// This file calls no network and no model. It holds:
//   - the key loader and the recordings-file format (written only by scripts/record-nyc-boston.ts);
//   - `scoreNycBoston`: house number, unit, street as written and street effective, after the runtime interpretation
//     (`interpretPages` with an `InterpretContext`: Street_Continuity and Street_Snap);
//   - `loadNycContexts`: the context of each key ED, built offline from the committed files (no network, no model);
//   - the summary lines. The measures are reported only: they never gate the exit code and never enter the baseline.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadDataset } from "../../src/lib/resolver/dataset";
import { buildAliasIndex, streetMatch, type AliasIndex } from "../../src/lib/reader/match";
import { parseScan } from "../../src/lib/reader/scan";
import { createKnownStreetsLoader } from "../../src/lib/reader/streetNames";
import type { CoveredCity, EffectiveLine, InterpretContext, PageScan, ScanEntry } from "../../src/lib/reader/types";
import { AdapterError } from "./adapter";
import { interpretedSheets, nhouse, nunit, type Fraction } from "./score";

export const NYC_RECORDINGS_SCHEMA_VERSION = 1;
export const NYC_KEY_FILE = "tests/fixtures/house_numbers_key_nyc_boston.json";
export const NYC_RECORDINGS_FILE = "tests/baselines/pages_haiku_nyc_boston.json";

// ---------- key ----------

export interface NycBostonKeyEntry {
  line: number;
  street: string;
  house: string;
  unit: string;
}

export interface NycBostonKeyPage {
  ed: string;
  state: "NY" | "MA";
  /** Image index in the Page_Index. */
  idx: number;
  sheet?: string;
  file?: string;
  entries: NycBostonKeyEntry[];
}

export type NycBostonKey = Record<string, NycBostonKeyPage>;

export class NycBostonInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NycBostonInputError";
  }
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export const sha256Hex = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

/** The covered city of a key page: NY is Manhattan, MA is Boston. */
export const cityOfState = (state: "NY" | "MA"): CoveredCity => (state === "NY" ? "manhattan" : "boston");

/**
 * Parses the key. Top-level keys that start with `_` (the `_provenance` string) or whose value is not an object are
 * not pages. Throws NycBostonInputError naming the page for an entry with a line outside 1-30 or a non-string field.
 */
export function parseNycBostonKey(text: string): NycBostonKey {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new NycBostonInputError("NYC_Boston_Key is not valid JSON");
  }
  if (!isRecord(raw)) throw new NycBostonInputError("NYC_Boston_Key is not an object");
  const out: NycBostonKey = {};
  for (const [tag, page] of Object.entries(raw)) {
    if (tag.startsWith("_") || !isRecord(page)) continue;
    const { ed, state, idx, entries } = page;
    if (typeof ed !== "string" || ed === "") throw new NycBostonInputError(`NYC_Boston_Key page ${tag}: \`ed\` is missing`);
    if (state !== "NY" && state !== "MA") throw new NycBostonInputError(`NYC_Boston_Key page ${tag} (ED ${ed}): \`state\` is not NY or MA`);
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 1) throw new NycBostonInputError(`NYC_Boston_Key page ${tag} (ED ${ed}): \`idx\` is not an image index`);
    if (!Array.isArray(entries)) throw new NycBostonInputError(`NYC_Boston_Key page ${tag} (ED ${ed}): \`entries\` is not a list`);
    const list = entries.map((e: unknown, i: number): NycBostonKeyEntry => {
      if (
        !isRecord(e) ||
        typeof e.line !== "number" ||
        !Number.isInteger(e.line) ||
        e.line < 1 ||
        e.line > 30 ||
        typeof e.street !== "string" ||
        typeof e.house !== "string" ||
        typeof e.unit !== "string"
      ) {
        throw new NycBostonInputError(`NYC_Boston_Key page ${tag} (ED ${ed}): entry #${i + 1} has a line outside 1-30 or a non-string field`);
      }
      return { line: e.line, street: e.street, house: e.house, unit: e.unit };
    });
    out[tag] = {
      ed,
      state,
      idx,
      ...(typeof page.sheet === "string" ? { sheet: page.sheet } : {}),
      ...(typeof page.file === "string" ? { file: page.file } : {}),
      entries: list,
    };
  }
  if (Object.keys(out).length === 0) throw new NycBostonInputError("NYC_Boston_Key has no pages");
  return out;
}

// ---------- recordings file ----------

export interface NycBostonRecordingPage {
  ed: string;
  file: string;
  image_index: number;
  /** The raw text of the model response, exactly as returned; `parseScan` is applied when it is read. */
  response_text: string;
  stop_reason: string | null;
  usage: { input: number; output: number } | null;
  cost_micro: number;
}

export interface NycBostonRecordings {
  schema_version: number;
  /** sha256 of the bytes of the NYC_Boston_Key when recorded. */
  key_sha256: string;
  scan_model: string;
  scan_prompt_version: string;
  pages: Record<string, NycBostonRecordingPage>;
}

const isCount = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;

/** Strict reader of the recordings file. Throws NycBostonInputError (the message names the cause). */
export function parseNycBostonRecordings(text: string, key: NycBostonKey): NycBostonRecordings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new NycBostonInputError("NYC_Boston recordings file is not valid JSON");
  }
  if (!isRecord(raw)) throw new NycBostonInputError("NYC_Boston recordings file is not an object");
  if (raw.schema_version !== NYC_RECORDINGS_SCHEMA_VERSION) throw new NycBostonInputError("NYC_Boston recordings file has an unknown schema_version");
  if (typeof raw.key_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.key_sha256)) throw new NycBostonInputError("NYC_Boston recordings file has no valid key_sha256");
  if (typeof raw.scan_model !== "string" || typeof raw.scan_prompt_version !== "string") throw new NycBostonInputError("NYC_Boston recordings file lacks scan_model or scan_prompt_version");
  if (!isRecord(raw.pages)) throw new NycBostonInputError("NYC_Boston recordings file has no `pages` object");
  const pages: Record<string, NycBostonRecordingPage> = {};
  for (const [tag, p] of Object.entries(raw.pages)) {
    const k = key[tag];
    if (k === undefined) throw new NycBostonInputError(`NYC_Boston recordings file has page ${tag}, which is not in the NYC_Boston_Key`);
    const where = `ED ${k.ed} page ${tag}`;
    if (!isRecord(p)) throw new NycBostonInputError(`NYC_Boston recording for ${where} is not an object`);
    const usageOk =
      p.usage === null || (isRecord(p.usage) && isCount(p.usage.input) && isCount(p.usage.output));
    if (
      typeof p.ed !== "string" ||
      typeof p.file !== "string" ||
      !isCount(p.image_index) ||
      typeof p.response_text !== "string" ||
      !(p.stop_reason === null || typeof p.stop_reason === "string") ||
      !usageOk ||
      !isCount(p.cost_micro)
    ) {
      throw new NycBostonInputError(`NYC_Boston recording for ${where} has a missing or wrong-typed field`);
    }
    if (p.ed !== k.ed || p.image_index !== k.idx || (k.file !== undefined && p.file !== k.file)) {
      throw new NycBostonInputError(`NYC_Boston recording for ${where} does not match the key (ED, file or image index differs)`);
    }
    pages[tag] = {
      ed: p.ed,
      file: p.file,
      image_index: p.image_index,
      response_text: p.response_text,
      stop_reason: p.stop_reason as string | null,
      usage: p.usage === null ? null : { input: (p.usage as Record<string, number>).input, output: (p.usage as Record<string, number>).output },
      cost_micro: p.cost_micro,
    };
  }
  return {
    schema_version: NYC_RECORDINGS_SCHEMA_VERSION,
    key_sha256: raw.key_sha256,
    scan_model: raw.scan_model,
    scan_prompt_version: raw.scan_prompt_version,
    pages,
  };
}

/** Sorted keys at every level, two-space indent, final LF: the form the recordings file is written in. */
export function serializeNycBostonRecordings(r: NycBostonRecordings): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (isRecord(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]));
    return v;
  };
  return JSON.stringify(sort(r), null, 2) + "\n";
}

/**
 * Recorded text -> Page_Scan, by the runtime `parseScan` (as at runtime, Req 14.16). Throws AdapterError naming the
 * ED and page when the recorded response does not parse (cut off, not JSON, or off schema).
 */
export function adaptNycBostonPage(rec: NycBostonRecordingPage, tag: string, ed: string): PageScan {
  const scan = parseScan(rec.response_text, rec.stop_reason);
  if (scan === null) throw new AdapterError({ ed, page: tag }, "the recorded response does not parse as a Page_Scan");
  return scan;
}

// ---------- interpretation context (offline) ----------

/** The InterpretContext of an ED of the key (its city, the Alias_Table and the ED's Known_Street_Set). */
export type NycContextOf = (ed: string, city: CoveredCity) => InterpretContext | undefined;

/** The committed files that the context is built from, relative to a data root (`<repo>/data`). */
export const NYC_CONTEXT_FILES = {
  outlinesDir: "outlines",
  streetNames: path.join("ref", "street_names.json"),
  aliases: path.join("ref", "aliases.json"),
} as const;

/**
 * Builds the context of every ED of the key, offline: the Alias_Table from `<dataRoot>/ref/aliases.json`, and the
 * Known_Street_Set of each (city, ED) from the outlines `<dataRoot>/outlines/*.geojson` (through `loadDataset`) and the
 * Street_Name_List `<dataRoot>/ref/street_names.json`, through the runtime `createKnownStreetsLoader` and
 * `buildKnownStreetSet`. Reads files only. Unlike the product, which goes on without a snap when the set cannot be
 * loaded (requirement 22.10), the harness throws NycBostonInputError: a score taken without the set would be too low
 * and would say nothing about the interpretation.
 */
export async function loadNycContexts(key: NycBostonKey, dataRoot: string): Promise<NycContextOf> {
  let aliases: AliasIndex;
  const aliasFile = path.join(dataRoot, NYC_CONTEXT_FILES.aliases);
  try {
    aliases = buildAliasIndex(JSON.parse(await readFile(aliasFile, "utf8")) as unknown);
  } catch (e) {
    throw new NycBostonInputError(`cannot load the Alias_Table ${aliasFile}: ${e instanceof Error ? e.message : "unknown error"}`);
  }
  const loader = createKnownStreetsLoader({
    path: path.join(dataRoot, NYC_CONTEXT_FILES.streetNames),
    dataset: () => loadDataset({ dataRoot: path.join(dataRoot, NYC_CONTEXT_FILES.outlinesDir) }),
  });
  const contexts = new Map<string, InterpretContext>();
  for (const page of Object.values(key)) {
    const city = cityOfState(page.state);
    const id = `${city}|${page.ed}`;
    if (contexts.has(id)) continue;
    const known = await loader(city, page.ed);
    if (known === null) {
      throw new NycBostonInputError(
        `cannot build the Known_Street_Set of ED ${page.ed} (${city}) from ${path.join(dataRoot, NYC_CONTEXT_FILES.outlinesDir)} and ${path.join(dataRoot, NYC_CONTEXT_FILES.streetNames)}`,
      );
    }
    contexts.set(id, { city, aliases, known });
  }
  return (ed, city) => contexts.get(`${city}|${ed}`);
}

// ---------- scoring ----------

export interface NycBostonMeasures {
  house: Fraction;
  unit: Fraction;
  /** Street_Match of the Written_Street (the street the model wrote on the line itself) against the key street. */
  streetWritten: Fraction;
  /** Street_Match of the Effective_Street, or of its snapped street, against the key street. Empty Effective_Street: wrong. */
  streetEffective: Fraction;
  /** Key entries with no Scan_Entry on their line (or the line next to it). */
  missed: number;
  errors: {
    tag: string;
    line: number;
    kind: "house" | "unit" | "street_written" | "street_effective" | "missed";
    detail: string;
  }[];
}

/** The Effective_Street of a line is right when it, or the street it snapped to, is a Street_Match of the key street. */
function effectiveStreetOk(line: EffectiveLine | undefined, keyStreet: string, city: CoveredCity, aliases: AliasIndex | undefined): boolean {
  if (line === undefined || line.street.trim() === "") return false;
  return (
    streetMatch(line.street, keyStreet, city, aliases) ||
    (line.street_snapped_to !== "" && streetMatch(line.street_snapped_to, keyStreet, city, aliases))
  );
}

/**
 * Scores the adapted scans against the key (design 20.3, requirement 14.25). For each ED the sheets become PageSlots
 * and `interpretPages` runs with the InterpretContext that `ctxOf` gives for the ED (the city, the Alias_Table and the
 * Known_Street_Set), so Street_Continuity and Street_Snap apply as in the product. A key entry is matched to the entry
 * on its own line, or on a line 1 away that has no key entry of its own and was not used already (the rule of
 * `scoreHouseNumbers`). Four measures, each counted over the key entries that have a written value:
 *   - house number: `nhouse` equal, after the Unit_Split and the Apartment_Rule;
 *   - unit: `nunit` equal;
 *   - street as written: Street_Match of the Written_Street (the matched entry's `street`, never carried or inherited);
 *   - street effective: Street_Match of the Effective_Street of that line or of its `street_snapped_to`.
 * A key entry with no Scan_Entry is wrong in all four. Both street measures use the Alias_Table of the context, as
 * the product's `findLineMatches` does. Street_Snap never reaches the key's street by itself: it only gives a name of
 * the Known_Street_Set, so a street that is not close to the key's one stays wrong (requirement 22.8, 14.29).
 */
export function scoreNycBoston(
  key: NycBostonKey,
  scans: Readonly<Record<string, PageScan | undefined>>,
  ctxOf: NycContextOf,
): NycBostonMeasures {
  const tags = Object.keys(key);
  const sheets = interpretedSheets(key, scans, tags, (ed) => {
    const page = tags.map((t) => key[t]).find((p) => p.ed === ed);
    return page === undefined ? undefined : ctxOf(ed, cityOfState(page.state));
  });
  const out: NycBostonMeasures = {
    house: { correct: 0, scored: 0 },
    unit: { correct: 0, scored: 0 },
    streetWritten: { correct: 0, scored: 0 },
    streetEffective: { correct: 0, scored: 0 },
    missed: 0,
    errors: [],
  };
  for (const tag of tags) {
    const k = key[tag];
    const city = cityOfState(k.state);
    const ctx = ctxOf(k.ed, city);
    const aliases = ctx?.aliases;
    const page = sheets[tag];
    const byLine = new Map<number, ScanEntry>();
    for (const m of page?.entries ?? []) if (!byLine.has(m.line)) byLine.set(m.line, m);
    const used = new Set<number>();
    for (const e of k.entries) {
      let m = byLine.get(e.line);
      if (m === undefined) {
        for (const d of [-1, 1]) {
          const mm = byLine.get(e.line + d);
          if (mm !== undefined && !used.has(e.line + d) && !k.entries.some((x) => x.line === e.line + d)) {
            m = mm;
            break;
          }
        }
      }
      if (m === undefined) {
        out.missed++;
        out.errors.push({ tag, line: e.line, kind: "missed", detail: `key ${e.house} ${e.unit} ${e.street}` });
      } else {
        used.add(m.line);
      }
      if (e.house !== "") {
        out.house.scored++;
        if (m !== undefined && nhouse(m.house_number) === nhouse(e.house)) out.house.correct++;
        else if (m !== undefined) out.errors.push({ tag, line: e.line, kind: "house", detail: `key ${JSON.stringify(e.house)}, read ${JSON.stringify(m.house_number)} ${JSON.stringify(m.unit)}` });
      }
      if (e.unit !== "") {
        out.unit.scored++;
        if (m !== undefined && nunit(m.unit) === nunit(e.unit)) out.unit.correct++;
        else if (m !== undefined) out.errors.push({ tag, line: e.line, kind: "unit", detail: `key ${JSON.stringify(e.unit)}, read ${JSON.stringify(m.unit)}` });
      }
      if (e.street !== "") {
        out.streetWritten.scored++;
        out.streetEffective.scored++;
        if (m !== undefined && m.street.trim() !== "" && streetMatch(m.street, e.street, city, aliases)) out.streetWritten.correct++;
        else if (m !== undefined) out.errors.push({ tag, line: e.line, kind: "street_written", detail: `key ${JSON.stringify(e.street)}, written ${JSON.stringify(m.street)}` });
        const eff = m === undefined ? undefined : page?.lines.find((l) => l.line === m.line);
        if (m !== undefined && effectiveStreetOk(eff, e.street, city, aliases)) out.streetEffective.correct++;
        else if (m !== undefined) {
          out.errors.push({
            tag,
            line: e.line,
            kind: "street_effective",
            detail: `key ${JSON.stringify(e.street)}, effective ${JSON.stringify(eff?.street ?? "")} (${eff?.street_basis ?? "none"}), snapped to ${JSON.stringify(eff?.street_snapped_to ?? "")}`,
          });
        }
      }
    }
  }
  return out;
}

const ratio = (f: Fraction): string => (f.scored === 0 ? "0/0" : `${f.correct}/${f.scored} = ${f.correct / f.scored}`);

/** The summary lines of Req 14.19, 14.20 and 14.25 (four measures, then the missed-lines line): one per measure, floor and baseline shown as `none`. */
export function nycBostonSummaryLines(m: NycBostonMeasures, rec: Pick<NycBostonRecordings, "scan_model" | "scan_prompt_version">, currentVersion: string): string[] {
  const stale = rec.scan_prompt_version === currentVersion ? "" : ` STALE (current prompt is ${currentVersion})`;
  return [
    `       NYC_Boston house numbers: ${ratio(m.house)} | floor none | baseline none`,
    `       NYC_Boston units: ${ratio(m.unit)} | floor none | baseline none`,
    `       NYC_Boston streets as written: ${ratio(m.streetWritten)} | floor none | baseline none`,
    `       NYC_Boston streets effective: ${ratio(m.streetEffective)} | floor none | baseline none`,
    `       NYC_Boston key lines with no scan entry: ${m.missed} | recorded with ${rec.scan_model} ${rec.scan_prompt_version}${stale}`,
  ];
}
