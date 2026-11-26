// Street_Label names of the Sides of the shown districts (nyc-map Req 40.6; design section 5.1, layer `streets-sides`).
//
// Pure. A Side is written as the 1950 descriptions write it ("W. 63rd", "Amsterdam Ave.", "Central Park West"); a
// Street_Label's `n` is a TIGER Display_Name or a Name_1950 ("W 63rd St", "West End Ave"). MapLibre filters cannot
// normalise, so this lists the lower-case spellings a label of the same Street_Key can have, and the `streets-sides`
// layer keeps the labels whose `["downcase", ["get", "n"]]` is in that list (the `streets` layer drops them).

import { normalize, type StreetKey } from "../resolver/streetKey";

const DIR_WORD: Readonly<Record<string, string>> = Object.freeze({
  n: "north", s: "south", e: "east", w: "west", ne: "northeast", nw: "northwest", se: "southeast", sw: "southwest",
});
/** Types a Side without one may stand for (TIGER abbreviations). */
const TYPE_GUESSES = ["", "st", "ave", "pl", "dr", "blvd", "sq", "ter", "rd"] as const;
const EXTENDED = /\s+(?:extended|ext\.?)\s*$/i;

function spellings(k: StreetKey): string[] {
  const types = k.type ? [k.type] : TYPE_GUESSES;
  const out: string[] = [];
  for (const t of types) {
    const body = t ? `${k.core} ${t}` : k.core;
    if (!k.dir) {
      out.push(body);
      continue;
    }
    for (const d of [k.dir, DIR_WORD[k.dir] ?? k.dir]) out.push(`${d} ${body}`, `${body} ${d}`);
  }
  return out;
}

/** Sorted, de-duplicated lower-case label names for a list of Side texts. */
export function sideLabelNames(sides: readonly string[]): string[] {
  const out = new Set<string>();
  for (const side of sides) {
    const k = normalize(side.replace(EXTENDED, ""));
    if (k && k.core) for (const s of spellings(k)) out.add(s);
  }
  return [...out].sort();
}
