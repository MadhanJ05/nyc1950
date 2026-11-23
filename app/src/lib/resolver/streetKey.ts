// Street_Normalizer (TypeScript mirror of pipeline/street_key.py).
// Spec: .kiro/specs/district-resolver/design.md section 1.2.
//
// normalize("S Huntington Ave") -> { dir: "s", core: "huntington", type: "ave" }
// normalize("Huntington Ave S") -> { dir: "s", core: "huntington", type: "ave" }
// normalize("")                 -> null  (the explicit invalid result; never throws)
//
// Must agree with the Python normalizer on every entry of
// tests/fixtures/street_keys_golden.json.

export const MAX_LEN = 200;

export interface StreetKey {
  dir: string;
  core: string;
  type: string;
}

export const TYPES: Readonly<Record<string, string>> = Object.freeze({
  ave: "ave", avenue: "ave", av: "ave", st: "st", street: "st", blvd: "blvd", boulevard: "blvd",
  rd: "rd", road: "rd", pl: "pl", place: "pl", ct: "ct", court: "ct", dr: "dr", drive: "dr",
  pkwy: "pkwy", parkway: "pkwy", ter: "ter", terrace: "ter", hwy: "hwy", highway: "hwy",
  way: "way", ln: "ln", lane: "ln", cir: "cir", circle: "cir", sq: "sq", square: "sq",
});

export const DIRMAP: Readonly<Record<string, string>> = Object.freeze({
  n: "n", s: "s", e: "e", w: "w", ne: "ne", nw: "nw", se: "se", sw: "sw",
  north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw",
  southeast: "se", southwest: "sw",
});

// Own-property lookups only: a street named "constructor" must not hit Object.prototype.
const isType = (t: string): boolean => Object.hasOwn(TYPES, t);
const isDir = (t: string): boolean => Object.hasOwn(DIRMAP, t);

// Python's `\s` on str is str.isspace(): it includes U+001C-U+001F and U+0085 but not U+FEFF,
// the reverse of JavaScript's `\s`. Spell the Python set out so both sides agree.
const PY_SPACE = "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const SAINT_PREFIX = new RegExp(`^[${PY_SPACE}]*(?:saint|st\\.)[${PY_SPACE}]+`);
const PY_SPLIT = new RegExp(`[${PY_SPACE}]+`);

/** Street_Key of a street name, or null (invalid) for a non-string, empty, over-200-character
 *  (counted in code points, like Python) or letter-and-digit-free name. */
export function normalize(name: unknown): StreetKey | null {
  if (typeof name !== "string" || name === "" || [...name].length > MAX_LEN) return null;
  let s = name.toLowerCase();
  s = s.replace(SAINT_PREFIX, "st ");
  s = s.replace(/[^a-z0-9 ]/g, " ");
  let toks = s.split(PY_SPLIT).filter((t) => t !== "");
  if (toks.length === 0) return null;
  toks = toks.map((t) => (t === "mt" ? "mount" : t)); // "Mt. Morris Park W" and TIGER "Mount Morris Park W"
  const merged: string[] = []; // 'n' 'e' -> 'ne' (handles "N.E." and "N E")
  for (const t of toks) {
    const last = merged[merged.length - 1];
    if (last !== undefined && (last === "n" || last === "s") && (t === "e" || t === "w")) {
      merged[merged.length - 1] = last + t;
    } else {
      merged.push(t);
    }
  }
  toks = merged;
  let typ = "";
  let trail = "";
  let changed = true;
  while (changed && toks.length > 1) {
    changed = false;
    const last = toks[toks.length - 1];
    if (isType(last)) {
      toks.pop();
      typ = typ || TYPES[last];
      changed = true;
    } else if (isDir(last)) {
      toks.pop();
      trail = trail || last;
      changed = true;
    }
  }
  let lead = "";
  if (toks.length > 1 && isDir(toks[0])) lead = toks.shift() as string;
  const d = lead || trail;
  return { dir: d ? DIRMAP[d] : "", core: toks.join(" "), type: typ };
}

/** Join the non-empty parts of a Street_Key with single spaces: normalize(format(k)) == k. */
export function format(key: StreetKey): string {
  return [key.dir, key.core, key.type].filter((p) => p).join(" ");
}
