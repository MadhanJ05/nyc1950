// The facts list of a Record_Page (experience spec, design section 8; Requirement 8.1).
// Browser-safe, pure. Only values of the result, exactly as written: the ED, the sheet label and line range of each
// Line_Match segment, and the Header_Reading `date_started`.

import { factsYearValue, type LotYear } from "../lot/postNotice";
import type { CoveredCity, MatchOut } from "../reader/types";
import { sheetLabel } from "./evidence";
import { CITY_LABEL, FACT_LABEL } from "./messages";

export interface FactRow {
  key: string;
  label: string;
  value: string;
}

/** `first\u2013last`, or the one line when the range has one. */
const lines = (first: number, last: number): string => (first === last ? `line ${first}` : `lines ${first}\u2013${last}`);

export function factRows(city: CoveredCity, matches: readonly Pick<MatchOut, "ed" | "segments">[], lot?: LotYear | null): FactRow[] {
  const rows: FactRow[] = [{ key: "city", label: FACT_LABEL.city, value: CITY_LABEL[city] }];
  const eds = [...new Set(matches.map((m) => m.ed))];
  for (const ed of eds) rows.push({ key: `ed:${ed}`, label: FACT_LABEL.district, value: ed });
  const dates = new Set<string>();
  for (const m of matches) {
    for (const s of m.segments) {
      const sheet = sheetLabel(s.header?.sheet_number, s.image_index);
      const where = eds.length > 1 ? ` \u00b7 district ${m.ed}` : "";
      rows.push({ key: `sheet:${m.ed}/${s.file}/${s.first_line}`, label: FACT_LABEL.sheet, value: `${sheet}, ${lines(s.first_line, s.last_line)}${where}` });
      const d = s.header?.date_started;
      if (typeof d === "string" && d.trim() !== "") dates.add(d);
    }
  }
  for (const d of dates) rows.push({ key: `date:${d}`, label: FACT_LABEL.date, value: d });
  // nyc-map Req 20.6: the year the building there today was built, only for a year from 1 to 1950 without conflict.
  const built = factsYearValue(lot);
  if (built) rows.push({ key: "built", label: FACT_LABEL.built, value: built });
  return rows;
}
