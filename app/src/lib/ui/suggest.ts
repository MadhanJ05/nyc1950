// Suggestion query over the Suggestion_Index (experience spec, design section 3).
// Browser-safe: the only import is normalize() from resolver/streetKey.ts, which has no imports.
//
//   query(index, "74 e 7")  -> [{ house: "74", street: "E 7th St", city: "manhattan", ... }]
//
// Requirements 4.2 (at most 8), 4.3 (house number verbatim), 4.4 (ordinals, types, Mt, no direction),
// 4.5 (exact key before prefix before the rest), 4.13 (the house number is the visitor's input only).

import { normalize } from "../resolver/streetKey";
import type { SuggestCity, SuggestIndex } from "./suggestIndex";

// The index format lives in ./suggestIndex (shared with the builder); re-exported for callers of query().
export type { SuggestCity, SuggestCityIndex, SuggestEntry, SuggestIndex } from "./suggestIndex";

export interface Suggestion {
  /** The house number exactly as typed, or "" when the text has none. */
  house: string;
  /** Display name of the street, e.g. "E 7th St". */
  street: string;
  /** City key in the index, e.g. "manhattan". */
  city: SuggestCity;
  cityLabel: string;
  vanished: boolean;
  /** The other name of an alias pair, or "". */
  also: string;
}

export const MAX_SUGGESTIONS = 8;
/** The city that wins ties when the caller gives no city hint. */
const DEFAULT_CITY: SuggestCity = "manhattan";

/** Leading house number and the rest of the address. Shared with the Lookup_Orchestrator (Req 5.2). */
export const HOUSE_RE = /^\s*(\d+[A-Za-z]?(?:\s*1\/2)?)\s+(.*)$/;
const ORDINAL_TOKEN = /^(\d+)(?:st|nd|rd|th)$/;
const ORDINAL_IN_TEXT = /\b(\d+)(?:st|nd|rd|th)\b/g;

interface Row {
  city: SuggestCity;
  cityLabel: string;
  display: string;
  /** Lower-cased display with ordinals stripped and spaces collapsed. */
  text: string;
  dir: string;
  core: string;
  coreTokens: string[];
  type: string;
  vanished: boolean;
  also: string;
}

/**
 * A Manhattan name that is a misread district description, not a street ("W. 137th 5th Ave. W. 136th Lenox Ave", found
 * on the live site 3 Dec 2026): Manhattan's street names never start with an abbreviated direction and a period. Boston
 * has real ones ("N. Russell"), so the rule is Manhattan's only.
 */
export const MANHATTAN_MISREAD = /^[NSEW]\.\s/;

// Keys are split and display names folded once per index object, not once per keystroke.
const prepared = new WeakMap<SuggestIndex, Row[]>();

function foldText(s: string): string {
  return s.toLowerCase().replace(ORDINAL_IN_TEXT, "$1").replace(/\s+/g, " ").trim();
}

function stripOrdinals(core: string): string {
  return core
    .split(" ")
    .map((t) => ORDINAL_TOKEN.exec(t)?.[1] ?? t)
    .join(" ");
}

function rowsOf(index: SuggestIndex): Row[] {
  let rows = prepared.get(index);
  if (rows) return rows;
  rows = [];
  for (const [city, c] of Object.entries(index.cities) as [SuggestCity, SuggestIndex["cities"][SuggestCity]][]) {
    for (const [display, key, vanished, also] of c.streets) {
      if (city === "manhattan" && MANHATTAN_MISREAD.test(display)) continue;
      const [dir = "", core = "", type = ""] = key.split("|");
      rows.push({
        city,
        cityLabel: c.label,
        display,
        text: foldText(display),
        dir,
        core,
        coreTokens: core.split(" ").filter((t) => t !== ""),
        type,
        vanished: vanished === 1,
        also,
      });
    }
  }
  prepared.set(index, rows);
  return rows;
}

/** True when the tokens of `q` are a token-prefix run inside `core` (the last token may be partial). */
function containsTokenPrefix(coreTokens: string[], q: string[]): boolean {
  for (let i = 0; i + q.length <= coreTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < q.length; j++) {
      if (!coreTokens[i + j].startsWith(q[j])) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/** 0 exact key, 1 prefix, 2 contains, or -1 for no match. */
function score(
  r: Row,
  q: { dir: string; core: string; type: string; tokens: string[]; text: string },
): number {
  const dirOk = q.dir === "" || q.dir === r.dir;
  if (dirOk && r.core === q.core && r.type === q.type) return 0;
  if (r.text.startsWith(q.text)) return 1;
  if (dirOk && r.core.startsWith(q.core) && (q.type === "" || q.type === r.type)) return 1;
  if (dirOk && containsTokenPrefix(r.coreTokens, q.tokens) && (q.type === "" || q.type === r.type)) return 2;
  return -1;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Alphabetical, with digit runs compared as numbers so "E 7th St" precedes "E 14th St" and "E 70th St". */
function natural(a: string, b: string): number {
  const ta = a.match(/\d+|\D+/g) ?? [];
  const tb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
    const x = ta[i];
    const y = tb[i];
    if (x === y) continue;
    const dx = x.charCodeAt(0) >= 48 && x.charCodeAt(0) <= 57;
    const dy = y.charCodeAt(0) >= 48 && y.charCodeAt(0) <= 57;
    if (dx && dy) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d < 0 ? -1 : 1;
    } else {
      const c = cmp(x, y);
      if (c !== 0) return c;
    }
  }
  return ta.length - tb.length;
}

/**
 * Suggestions for the text in the street-address field. `cityHint` is a city key of the index
 * (e.g. "manhattan"); entries of that city win ties, and with no hint Manhattan wins them. Returns at most 8,
 * best score first, then the hinted city, then alphabetical by display name.
 */
export function query(index: SuggestIndex, text: string, cityHint?: string): Suggestion[] {
  if (typeof text !== "string") return [];
  const m = HOUSE_RE.exec(text);
  const house = m ? m[1] : "";
  const rest = m ? m[2] : text;
  const key = normalize(rest);
  if (key === null) return [];
  const core = stripOrdinals(key.core);
  const q = {
    dir: key.dir,
    core,
    type: key.type,
    tokens: core.split(" ").filter((t) => t !== ""),
    text: foldText(rest),
  };
  // With no hint, Manhattan (the main city) wins ties.
  const hint = cityHint ? cityHint.toLowerCase() : DEFAULT_CITY;

  const best = new Map<string, { row: Row; score: number }>();
  for (const r of rowsOf(index)) {
    const s = score(r, q);
    if (s < 0) continue;
    const id = `${r.city}\u0000${r.display}`; // an alias pair has two rows for one display name
    const prev = best.get(id);
    if (prev === undefined || s < prev.score) best.set(id, { row: r, score: s });
  }

  const hits = [...best.values()];
  hits.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const ah = a.row.city === hint ? 0 : 1;
    const bh = b.row.city === hint ? 0 : 1;
    if (ah !== bh) return ah - bh;
    return (
      natural(a.row.display.toLowerCase(), b.row.display.toLowerCase()) ||
      cmp(a.row.display, b.row.display) ||
      cmp(a.row.city, b.row.city)
    );
  });

  return hits.slice(0, MAX_SUGGESTIONS).map(({ row }) => ({
    house,
    street: row.display,
    city: row.city,
    cityLabel: row.cityLabel,
    vanished: row.vanished,
    also: row.also,
  }));
}
