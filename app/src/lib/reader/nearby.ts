// Nearby-numbers selection and Absence_Reasons (page-reader design 24.4 and 24.5, Req 25 and 26). Pure: no store, no
// S3 request, no model call.
import { houseEqual, streetMatch, type AliasIndex, type InterpretedPage } from "./match";
import type { LookupRequest } from "./types";

export interface EdPages {
  ed: string;
  /** Pages with a Page_Scan, interpreted, in any order. */
  pages: readonly InterpretedPage[];
}
export interface AddressLine {
  /** Position of the ED in Scan_Order. */
  edPos: number;
  ed: string;
  file: string;
  image_index: number;
  line: number;
  house: string;
  value: number;
  written_street: string;
  street_snapped_to: string;
  /** The house number was written on this line itself, not taken by Carry_Forward (`EffectiveLine.written`). */
  written: boolean;
}

/** The integer of the 1 to 6 leading digits of a house number, or null. */
export function numericValue(house: string): number | null {
  const m = /^\s*(\d{1,6})(?!\d)/.exec(house);
  return m === null ? null : Number(m[1]);
}

/** Address_Lines of the requested street (glossary): a Street_Match on the Effective_Street or on `street_snapped_to`. */
export function addressLines(eds: readonly EdPages[], req: Pick<LookupRequest, "street" | "city">, aliases: AliasIndex): AddressLine[] {
  const out: AddressLine[] = [];
  eds.forEach(({ ed, pages }, edPos) => {
    for (const page of [...pages].sort((a, b) => a.image_index - b.image_index)) {
      for (const l of page.lines) {
        const value = numericValue(l.house);
        if (value === null || l.street.trim() === "") continue;
        const ok =
          streetMatch(l.street, req.street, req.city, aliases) ||
          (l.street_snapped_to.trim() !== "" && streetMatch(l.street_snapped_to, req.street, req.city, aliases));
        if (!ok) continue;
        out.push({
          edPos, ed, file: page.file, image_index: page.image_index, line: l.line, house: l.house, value,
          written_street: l.written_street, street_snapped_to: l.street_snapped_to, written: l.written,
        });
      }
    }
  });
  return out;
}

export interface NearbyChoice {
  relation: "variant" | "below" | "above";
  house: string;
  distance: number;
  samePar: boolean;
  ed: string;
  file: string;
  image_index: number;
  first_line: number;
  last_line: number;
  written_streets: string[];
  street_snapped_to: string;
  /** Other runs of the same number whose first line has the number written on it (nyc-map Req 2.1). */
  also_on: { ed: string; file: string; image_index: number; first_line: number }[];
}
/** At most 4 distinct Pages are read (Req 25.6). */
export const MAX_NEARBY_PAGES = 4;

interface Run extends AddressLine {
  last: number;
  streets: string[];
  snapped: string;
}

/** Maximal runs of consecutive Address_Lines on one Page with equal house numbers (Req 25.1). */
function runsOf(lines: readonly AddressLine[]): Run[] {
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (const l of lines) {
    if (cur !== null && cur.ed === l.ed && cur.file === l.file && l.line === cur.last + 1 && houseEqual(cur.house, l.house)) {
      cur.last = l.line;
      if (l.written_street.trim() !== "" && !cur.streets.includes(l.written_street)) cur.streets.push(l.written_street);
      if (cur.snapped === "") cur.snapped = l.street_snapped_to;
      continue;
    }
    cur = { ...l, last: l.line, streets: l.written_street.trim() !== "" ? [l.written_street] : [], snapped: l.street_snapped_to };
    runs.push(cur);
  }
  return runs;
}

export function selectNearby(
  eds: readonly EdPages[],
  req: Pick<LookupRequest, "house_number" | "street" | "city">,
  aliases: AliasIndex,
): NearbyChoice[] {
  const t = numericValue(req.house_number);
  if (t === null) return [];
  const runs = runsOf(addressLines(eds, req, aliases));
  const key = (r: Run) => {
    const samePar = r.value % 2 === t % 2;
    return { samePar, d: Math.abs(r.value - t) };
  };
  const cmp = (a: Run, b: Run): number => {
    const ka = key(a);
    const kb = key(b);
    return (
      Number(!ka.samePar) - Number(!kb.samePar) || ka.d - kb.d || a.edPos - b.edPos || a.image_index - b.image_index || a.line - b.line
    );
  };
  const pick = (relation: NearbyChoice["relation"], cands: Run[]): NearbyChoice[] => {
    const sorted = [...cands].sort(cmp);
    const chosen: NearbyChoice[] = [];
    for (const r of sorted) {
      const first = chosen.find((c) => houseEqual(c.house, r.house));
      if (first !== undefined) {
        // Only a run that starts at a written house number counts; a run carried forward from an earlier line or page
        // repeats a number the enumerator did not write there (nyc-map Req 2.1).
        if (r.written) first.also_on.push({ ed: r.ed, file: r.file, image_index: r.image_index, first_line: r.line });
        continue;
      }
      if (chosen.length >= 2) continue;
      const k = key(r);
      chosen.push({
        relation, house: r.house, distance: k.d, samePar: k.samePar, ed: r.ed, file: r.file, image_index: r.image_index,
        first_line: r.line, last_line: r.last, written_streets: r.streets, street_snapped_to: r.snapped, also_on: [],
      });
    }
    return chosen;
  };
  return [
    ...pick("variant", runs.filter((r) => r.value === t && !houseEqual(r.house, req.house_number))),
    ...pick("below", runs.filter((r) => r.value < t)),
    ...pick("above", runs.filter((r) => r.value > t)),
  ];
}

/** The distinct Pages of the choices in order, at most 4 (Req 25.6). */
export function nearbyPlan(choices: readonly NearbyChoice[]): { ed: string; file: string; image_index: number }[] {
  const seen = new Set<string>();
  const out: { ed: string; file: string; image_index: number }[] = [];
  for (const c of choices) {
    const id = `${c.ed}|${c.file}`;
    if (seen.has(id) || out.length >= MAX_NEARBY_PAGES) continue;
    seen.add(id);
    out.push({ ed: c.ed, file: c.file, image_index: c.image_index });
  }
  return out;
}

// ---------- Absence_Reasons ----------

export type Reason = { code: import("./types").AbsenceCode; evidence: Record<string, unknown> };

/** Req 26.2 to 26.6, a pure function of the interpreted Pages. Emits nothing for `partial` (the caller's choice). */
export function absenceReasons(
  eds: readonly EdPages[],
  req: Pick<LookupRequest, "house_number" | "street" | "city">,
  aliases: AliasIndex,
): Reason[] {
  const lines = addressLines(eds, req, aliases);
  if (lines.length === 0) return [{ code: "street_not_on_pages", evidence: {} }];
  const t = numericValue(req.house_number);
  if (t === null) return [];
  const out: Reason[] = [];
  const max = lines.reduce((m, l) => (l.value > m.value ? l : m));
  const min = lines.reduce((m, l) => (l.value < m.value ? l : m));
  // number_gap: a window is one Page or two Pages of one ED consecutive in image order.
  for (const { ed, pages } of eds) {
    const sorted = [...pages].sort((a, b) => a.image_index - b.image_index);
    for (let i = 0; i < sorted.length; i++) {
      const files = [sorted[i]!.file];
      if (sorted[i + 1] !== undefined && sorted[i + 1]!.image_index === sorted[i]!.image_index + 1) files.push(sorted[i + 1]!.file);
      const win = lines.filter((l) => l.ed === ed && files.includes(l.file) && l.value % 2 === t % 2);
      const below = win.filter((l) => l.value < t).map((l) => l.value);
      const above = win.filter((l) => l.value > t).map((l) => l.value);
      if (below.length > 0 && above.length > 0) {
        out.push({ code: "number_gap", evidence: { a: Math.max(...below), b: Math.min(...above), ed, files } });
        i = sorted.length;
        break;
      }
    }
    if (out.length > 0) break;
  }
  if (t > max.value) out.push({ code: "above_highest_number", evidence: { n: max.value, ed: max.ed, file: max.file } });
  if (t < min.value) out.push({ code: "below_lowest_number", evidence: { n: min.value, ed: min.ed, file: min.file } });
  // blank_address_lines: a Page with an Address_Line also holds a Blank_Address_Line (empty house and street, between
  // two lines of the page that have a house number or a street).
  const pageHas = new Set(lines.map((l) => `${l.ed}|${l.file}`));
  const blanks: { ed: string; file: string; line: number }[] = [];
  for (const { ed, pages } of eds) {
    for (const p of pages) {
      if (!pageHas.has(`${ed}|${p.file}`)) continue;
      const filled = p.lines.filter((l) => l.house.trim() !== "" || l.street.trim() !== "").map((l) => l.line);
      if (filled.length === 0) continue;
      const lo = Math.min(...filled);
      const hi = Math.max(...filled);
      for (const l of p.lines) {
        if (l.line > lo && l.line < hi && l.house.trim() === "" && l.street.trim() === "") blanks.push({ ed, file: p.file, line: l.line });
      }
    }
  }
  if (blanks.length > 0) {
    out.push({
      code: "blank_address_lines",
      evidence: { pages: new Set(blanks.map((b) => `${b.ed}|${b.file}`)).size, lines: blanks.length, at: blanks },
    });
  }
  return out;
}

/** The fixed fragment of each code (Req 26.2 to 26.6). */
export function reasonFragment(r: Reason, street: string): string {
  const e = r.evidence;
  switch (r.code) {
    case "street_not_on_pages":
      return `None of these pages lists ${street}.`;
    case "number_gap":
      return `On these pages the numbers on ${street} go from ${String(e.a)} to ${String(e.b)}.`;
    case "above_highest_number":
      return `The highest number on ${street} in these pages is ${String(e.n)}.`;
    case "below_lowest_number":
      return `The lowest number on ${street} in these pages is ${String(e.n)}.`;
    case "blank_address_lines":
      return `On ${String(e.pages)} of these pages some lines have no house number or street written; the address may be on one of them.`;
  }
}
