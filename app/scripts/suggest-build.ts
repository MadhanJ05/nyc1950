// Suggestion_Builder (experience requirement 3, design section 2). OFFLINE and FREE: it reads committed files only,
// makes no network request, no model call and reads no environment variable.
//
//     npm --prefix app run suggest:build
//
// Inputs (repo root = parent of app/):
//   data/ref/street_names.json     Current_Streets per city (`cities`). The `in_1950_only` list never sets a Vanished flag
//                                  (Req 3.5); its names are only removed from the Current_Streets (see BuildInputs.notCurrent)
//   data/ref/aliases.json          Alias_Table (vanished entries add no alias pair)
//   app/data/{manhattan,boston}.geojson   the 1950 district outlines: the Sides of every ED are the Street_1950_Names
//   app/public/map/manifest.json   optional: { "<ed>": "<tile file>" }, with the Map_Tiles next to it
// Outputs:
//   app/public/suggest/index.<sha8>.json   the Suggestion_Index (format: src/lib/ui/suggestIndex.ts)
//   app/public/suggest/current.json        {"file":"index.<sha8>.json"}
//   tests/results/tmp/suggest-report.json  the build report (not committed)
// Old index.*.json files are deleted. Output has sorted keys and no timestamp: the same inputs give the same bytes.
// A gzip size above 250 KB exits 1 and writes nothing at all.
//
// Classification of every Street_1950_Name (all matching is the existing code: normalize, keysMatch/aliasRelated of
// match.ts (the cores of streetMatch), similarity and SNAP_THRESHOLD_PERCENT of streets.ts, segmentToRingDistance):
//   current    Street_Match of a Current_Street of the city (Req 3.9): no entry of its own
//   typo       not current, core without a digit, similarity to a Current_Street or Alias_Table name >= 0.88: excluded
//   undecided  every Mentioning_District has no Outline or no Map_Tile: entry with vanished 0, listed in the report
//   vanished   else, when no road of the Map_Tile of any Mentioning_District with the same Street_Key lies within 150 m
//              of that district's Outline: entry with vanished 1
//   exists_today  (design gap, decided here) a same-key road lies within 150 m, yet no Current_Street matches the name:
//              entry with vanished 0, because the street is on today's map; counted in the report
// Which names become entries (after classification; the report still counts every class). A name is NOT offered when
//   (a) nonStreetReason() says it is not a street, whoever lists it: a body of water, city/borough/ward limits, a
//       greenway, or an "extended" stub (a district boundary written as a street extension); or
//   (b) it comes from the 1950 outlines (undecided / exists_today / vanished), has no street-type word, and is not a
//       known street. A street-type word is a type the Street_Normalizer knows (St, Ave, Pl, ...) or one of
//       EXTRA_TYPE_WORDS. A known street is a West End `street` of data/ref/west_end_streets.json (Boston only).
//       A 1950 name that matches a Current_Street or Alias_Table name is already class `current`, so it is known.
//   Current_Streets and alias names are TIGER-known and skip (b). Excluded names are listed in the report.
// "Same Street_Key" is read as Street_Match without the Alias_Table (equal direction and core, equal type or no type
// on either side), the rule the rest of the app uses to compare a 1950 name with a TIGER name.
//
// Map_Tile format read here (design section 10; written by pipeline/build_map_tiles.py, task 6.1):
//   { "v":1, "ed":"31-533", "bbox":[west,south,east,north], "q":4096,
//     "streets":[ { "n":"E 7th St", "c":1, "l":[[x0,y0,dx1,dy1,...]] } ] }
// Lines are delta-encoded on the q grid; x grows east from `west`, y grows north from `south` (ASSUMPTION: the design
// does not state the y direction; task 6.1 must write tiles this way or `decodeTile` must change). Only classes 0 to 2
// (roads) count as TIGER street edges.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { segmentToRingDistance, type LatLon, type Ring } from "../src/lib/resolver/geometry";
import { format, type StreetKey } from "../src/lib/resolver/streetKey";
import { buildAliasIndex, keyOf, keysMatch, type AliasIndex } from "../src/lib/reader/match";
import { SNAP_THRESHOLD_PERCENT, similarity } from "../src/lib/reader/streets";
import {
  SUGGEST_CITY_LABELS,
  SUGGEST_INDEX_VERSION,
  matchKeyOf,
  type SuggestCity,
  type SuggestEntry,
  type SuggestIndex,
  type SuggestPointer,
} from "../src/lib/ui/suggestIndex";

export const MAX_GZIP_BYTES = 250 * 1024;
export const VANISHED_RADIUS_M = 150;
export const CITIES: readonly SuggestCity[] = ["boston", "manhattan"];
/**
 * Names that are not streets, tested on every name (Current_Street, alias or 1950). The first matching rule gives the
 * reason. Written to be narrow: "E Boundary Rd" and "Charles River Ave" are streets and do not match.
 */
export const NON_STREET_RULES: readonly { reason: string; re: RegExp }[] = [
  // River, bay, channel, harbor, pond or brook as the last word, ignoring a trailing "(...)": "East River (West Channel)"
  { reason: "water", re: /\b(river|bay|channel|harbor|pond|brook)\s*(\([^)]*\)\s*)?$/i },
  { reason: "limits", re: /\b(borough|city|town|county|state)\s+(limits?|line)\b|\bward\s+line\b/i },
  { reason: "boundary", re: /\b(north|south|east|west|northern|southern|eastern|western)\s+boundary\b|\bboundary\s+(of|line)\b|\bboundary$/i },
  { reason: "greenway", re: /\bgreenway\b/i },
  { reason: "extended", re: /\b(extended|extensions?)\b/i },
  // Transcription junk in the 1950 names: a bracketed note, an illegible mark, two names joined by " . ".
  { reason: "bracket", re: /\[/ },
  { reason: "illegible", re: /illegible/i },
  { reason: "joined", re: /\s\.\s/ },
  // Highways and numbered roads, not streets a household lived on: "I- 278", "I-95", "Rd 3".
  { reason: "interstate", re: /^I-\s*\d+/i },
  { reason: "numbered_road", re: /^Rd\s+\d+$/i },
];

/** Last words that make a 1950 name a street although the Street_Normalizer has no such type (Bromley Park, Euston Path). */
export const EXTRA_TYPE_WORDS: ReadonlySet<string> = new Set(["park", "pk", "path", "footway", "row", "slip", "walk", "wharf", "mews"]);

/** Why `name` is not a street, or null. */
export function nonStreetReason(name: string): string | null {
  for (const r of NON_STREET_RULES) if (r.re.test(name)) return r.reason;
  return null;
}

/** True when a normalized 1950 name ends in a street-type word. */
function hasStreetTypeWord(k: StreetKey): boolean {
  if (k.type !== "") return true;
  const words = k.core.split(" ");
  return EXTRA_TYPE_WORDS.has(words[words.length - 1]);
}

/** Map_Tile classes that are TIGER roads (0 primary/secondary, 1 local, 2 other road). 3 is rail, 4 is water. */
const ROAD_CLASS_MAX = 2;

const APP_ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPO_ROOT = path.resolve(APP_ROOT, "..");

// ---------- inputs ----------

/** One ED of the committed outlines. `rings` is null for a null Outline. */
export interface OutlineEd {
  ed: string;
  sides: string[];
  rings: Ring[] | null;
}

/** One road of a decoded Map_Tile. */
export interface TileRoad {
  name: string;
  lines: LatLon[][];
}

export interface BuildInputs {
  /** `cities.<city>` of street_names.json. */
  currentStreets: Record<SuggestCity, string[]>;
  /**
   * Names of `currentStreets` that are not on today's map (the `in_1950_only` names of street_names.json, which that file
   * copies into `cities` as well). They are NOT Current_Streets: each is classified like any other 1950 name, by
   * geometry, so it can be flagged Vanished. The list never sets a Vanished flag itself (Req 3.5).
   */
  notCurrent?: Record<SuggestCity, string[]>;
  /** The parsed aliases.json (`{ cities: { <city>: [{ old, new?, vanished? }] } }`). */
  aliases: unknown;
  /** The EDs of each city. */
  outlines: Record<SuggestCity, OutlineEd[]>;
  /** Decoded roads per ED, only for EDs that have a tile. */
  tiles: ReadonlyMap<string, TileRoad[]>;
}

export interface TileJson {
  v: number;
  ed: string;
  bbox: [number, number, number, number];
  q: number;
  streets: { n: string; c: number; l: number[][] }[];
}

/** Decode a Map_Tile into the roads (classes 0 to 2) with absolute lat/lon polylines. */
export function decodeTile(tile: TileJson): TileRoad[] {
  const [west, south, east, north] = tile.bbox;
  const q = tile.q;
  const roads: TileRoad[] = [];
  for (const s of tile.streets) {
    if (s.c > ROAD_CLASS_MAX) continue;
    const lines: LatLon[][] = [];
    for (const l of s.l) {
      const pts: LatLon[] = [];
      let x = 0;
      let y = 0;
      for (let i = 0; i + 1 < l.length; i += 2) {
        x = i === 0 ? l[0] : x + l[i];
        y = i === 0 ? l[1] : y + l[i + 1];
        pts.push({ lon: west + (x / q) * (east - west), lat: south + (y / q) * (north - south) });
      }
      if (pts.length > 0) lines.push(pts);
    }
    roads.push({ name: s.n, lines });
  }
  return roads;
}

interface GeoFeature {
  properties?: { ed?: unknown; sides?: unknown };
  geometry: { type: string; coordinates: unknown } | null;
}

/** The EDs of a district-outline GeoJSON: ED id, Sides and the outer rings (null for a null Outline). */
export function parseOutlines(geojson: unknown): OutlineEd[] {
  const features = (geojson as { features?: GeoFeature[] }).features;
  if (!Array.isArray(features)) throw new Error("outlines: no `features`");
  const out: OutlineEd[] = [];
  for (const f of features) {
    const ed = f.properties?.ed;
    if (typeof ed !== "string") throw new Error("outlines: a feature has no `ed`");
    const sides = Array.isArray(f.properties?.sides) ? (f.properties.sides as unknown[]).filter((s): s is string => typeof s === "string") : [];
    let rings: Ring[] | null = null;
    const g = f.geometry;
    if (g !== null && g !== undefined) {
      if (g.type === "Polygon") rings = [(g.coordinates as Ring[])[0]];
      else if (g.type === "MultiPolygon") rings = (g.coordinates as Ring[][]).map((p) => p[0]);
    }
    out.push({ ed, sides, rings });
  }
  return out;
}

// ---------- classification ----------

export type StreetClass = "current" | "typo" | "undecided" | "vanished" | "exists_today";

interface Group {
  /** matchKey shared by every spelling of the group. */
  matchKey: string;
  key: StreetKey;
  /** Every distinct spelling, sorted. */
  names: string[];
  districts: Set<string>;
  cls: StreetClass;
  /** current: the Current_Street spelling it matches; typo: the similar name. */
  to: string;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface CityResult {
  currentCount: number;
  aliasPairs: number;
  entries: SuggestEntry[];
  groups: Group[];
  unnormalizable: string[];
  /** Names left out of `entries` by the non-street rules, with the reason. */
  excluded: { name: string; reason: string }[];
}

/** Metres-based test of one road polyline against the outlines of one district. */
function roadNearOutline(lines: readonly LatLon[][], rings: readonly Ring[]): boolean {
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      for (const ring of rings) {
        if (segmentToRingDistance(line[i], line[i + 1], ring) <= VANISHED_RADIUS_M) return true;
      }
    }
    // A one-point line has no segment: test the point as a zero-length segment.
    if (line.length === 1) {
      for (const ring of rings) if (segmentToRingDistance(line[0], line[0], ring) <= VANISHED_RADIUS_M) return true;
    }
  }
  return false;
}

interface RawAlias {
  old: string;
  new: string | null;
  vanished: boolean;
}

function rawAliases(raw: unknown, city: SuggestCity): RawAlias[] {
  const list = (raw as { cities?: Record<string, unknown> }).cities?.[city];
  if (!Array.isArray(list)) return [];
  return list.map((e: { old: string; new?: string; vanished?: boolean }) => ({
    old: e.old,
    new: typeof e.new === "string" ? e.new : null,
    vanished: e.vanished === true,
  }));
}

function buildCity(city: SuggestCity, inputs: BuildInputs, aliasIndex: AliasIndex, knownStreets: readonly string[]): CityResult {
  const aliasList = rawAliases(inputs.aliases, city).filter((a) => !a.vanished && a.new !== null);

  // ---- Current_Streets: the list plus the `new` names of the Alias_Table (Req 3.3)
  const current: { display: string; key: StreetKey; matchKey: string }[] = [];
  const seenKeys = new Set<string>();
  const seenDisplay = new Set<string>();
  const addCurrent = (display: string): void => {
    const mk = matchKeyOf(display);
    const key = keyOf(display);
    if (mk === null || key === null || seenDisplay.has(display)) return;
    // Alias `new` names are added only when the list has no street with the same key (the list spelling wins).
    seenDisplay.add(display);
    seenKeys.add(mk);
    current.push({ display, key, matchKey: mk });
  };
  const excluded = new Set(inputs.notCurrent?.[city] ?? []);
  for (const name of inputs.currentStreets[city]) if (!excluded.has(name)) addCurrent(name);
  for (const a of aliasList) {
    const mk = matchKeyOf(a.new as string);
    if (mk !== null && !seenKeys.has(mk)) addCurrent(a.new as string);
  }

  const bucket = new Map<string, StreetKey[]>();
  for (const c of current) {
    const b = `${c.key.dir}|${c.key.core}`;
    const list = bucket.get(b);
    if (list === undefined) bucket.set(b, [c.key]);
    else list.push(c.key);
  }
  const firstCurrentMatching = (k: StreetKey): string | null => {
    for (const c of bucket.get(`${k.dir}|${k.core}`) ?? []) {
      if (keysMatch(k, c)) return current.find((x) => x.key === c)?.display ?? "";
    }
    return null;
  };

  // Street_Match with the Alias_Table, over the whole Current_Street set (what streetMatch decides pairwise).
  const matchedCurrent = (ek: StreetKey): string | null => {
    const direct = firstCurrentMatching(ek);
    if (direct !== null) return direct;
    for (const p of aliasIndex[city]) {
      if (keysMatch(p.old, ek) && firstCurrentMatching(p.new) !== null) return firstCurrentMatching(p.new);
      if (keysMatch(p.new, ek) && firstCurrentMatching(p.old) !== null) return firstCurrentMatching(p.old);
    }
    return null;
  };

  // ---- Typo_Name candidates: Current_Street and Alias_Table names (non-vanished pairs)
  const typoTargets: { display: string; text: string; len: number }[] = [];
  const addTarget = (display: string): void => {
    const k = keyOf(display);
    if (k === null || k.core === "") return;
    const text = format(k);
    typoTargets.push({ display, text, len: Array.from(text).length });
  };
  for (const c of current) addTarget(c.display);
  for (const a of aliasList) addTarget(a.old);
  const similarTo = (ek: StreetKey): string | null => {
    if (/[0-9]/.test(ek.core)) return null;
    const text = format(ek);
    const la = Array.from(text).length;
    let best: string | null = null;
    for (const t of typoTargets) {
      // m <= min(la, lb), so a pair that fails the threshold even at m = min cannot reach it.
      if (200 * Math.min(la, t.len) < SNAP_THRESHOLD_PERCENT * (la + t.len)) continue;
      const { m, t: total } = similarity(text, t.text);
      if (200 * m >= SNAP_THRESHOLD_PERCENT * total && (best === null || t.display < best)) best = t.display;
    }
    return best;
  };

  // ---- Street_1950_Names grouped by matchKey, with their Mentioning_Districts
  const groups = new Map<string, Group>();
  const unnormalizable = new Set<string>();
  for (const ed of inputs.outlines[city]) {
    for (const raw of ed.sides) {
      const name = raw.trim();
      if (name === "") continue;
      const mk = matchKeyOf(name);
      const key = keyOf(name);
      if (mk === null || key === null) {
        unnormalizable.add(name);
        continue;
      }
      let g = groups.get(mk);
      if (g === undefined) {
        g = { matchKey: mk, key, names: [], districts: new Set(), cls: "undecided", to: "" };
        groups.set(mk, g);
      }
      if (!g.names.includes(name)) g.names.push(name);
      g.districts.add(ed.ed);
    }
  }

  const edInfo = new Map<string, OutlineEd>(inputs.outlines[city].map((e) => [e.ed, e]));
  const ordered = [...groups.values()].sort((a, b) => cmp(a.matchKey, b.matchKey));
  const tileKeys = new Map<string, { key: StreetKey; lines: LatLon[][] }[]>();
  const roadsOf = (ed: string): { key: StreetKey; lines: LatLon[][] }[] | null => {
    const cached = tileKeys.get(ed);
    if (cached !== undefined) return cached;
    const roads = inputs.tiles.get(ed);
    if (roads === undefined) return null;
    const out: { key: StreetKey; lines: LatLon[][] }[] = [];
    for (const r of roads) {
      const k = keyOf(r.name);
      if (k !== null && k.core !== "") out.push({ key: k, lines: r.lines });
    }
    tileKeys.set(ed, out);
    return out;
  };

  for (const g of ordered) {
    g.names.sort(cmp);
    const cur = matchedCurrent(g.key);
    if (cur !== null) {
      g.cls = "current";
      g.to = cur;
      continue;
    }
    const typo = similarTo(g.key);
    if (typo !== null) {
      g.cls = "typo";
      g.to = typo;
      continue;
    }
    let testable = false;
    let nearby = false;
    for (const ed of [...g.districts].sort(cmp)) {
      const info = edInfo.get(ed);
      const roads = roadsOf(ed);
      if (info === undefined || info.rings === null || roads === null) continue;
      testable = true;
      for (const r of roads) {
        if (keysMatch(g.key, r.key) && roadNearOutline(r.lines, info.rings)) {
          nearby = true;
          break;
        }
      }
      if (nearby) break;
    }
    g.cls = !testable ? "undecided" : nearby ? "exists_today" : "vanished";
  }

  // ---- entries
  const nonStreet = new Map<string, string>();
  /** True when `display` is offered; otherwise records the reason. */
  const offer = (display: string, reason: string | null): boolean => {
    const why = nonStreetReason(display) ?? reason;
    if (why !== null) nonStreet.set(display, why);
    return why === null;
  };
  const entries: SuggestEntry[] = [];
  const alsoByNew = new Map<string, string[]>();
  for (const a of aliasList) {
    const nk = matchKeyOf(a.new as string);
    if (nk === null || matchKeyOf(a.old) === null) continue;
    const list = alsoByNew.get(nk) ?? [];
    if (!list.includes(a.old)) list.push(a.old);
    alsoByNew.set(nk, list);
  }
  for (const c of current) {
    if (!offer(c.display, null)) continue;
    const olds = alsoByNew.get(c.matchKey);
    entries.push([c.display, c.matchKey, 0, olds === undefined ? "" : `also: ${olds.join(", ")}`]);
  }
  // The second row of each pair: the old name's key points at the Current_Street display.
  const aliasRows = new Set<string>();
  for (const a of aliasList) {
    const nk = matchKeyOf(a.new as string);
    const ok = matchKeyOf(a.old);
    if (nk === null || ok === null) continue;
    const display = current.find((c) => c.matchKey === nk)?.display;
    if (display === undefined || nonStreetReason(display) !== null) continue;
    const also = `also: ${(alsoByNew.get(nk) ?? [a.old]).join(", ")}`;
    const row = `${display}\u0000${ok}`;
    if (aliasRows.has(row)) continue;
    aliasRows.add(row);
    entries.push([display, ok, 0, also]);
  }
  // 1950 names: known streets are the West End streets (Boston). Everything else needs a street-type word.
  const known = knownStreets.map((n) => keyOf(n)).filter((k): k is StreetKey => k !== null);
  for (const g of ordered) {
    if (g.cls !== "vanished" && g.cls !== "undecided" && g.cls !== "exists_today") continue;
    const untyped = !hasStreetTypeWord(g.key) && !known.some((k) => keysMatch(g.key, k));
    if (!offer(g.names[0], untyped ? "no street-type word and not a known street" : null)) continue;
    entries.push([g.names[0], g.matchKey, g.cls === "vanished" ? 1 : 0, ""]);
  }
  entries.sort((x, y) => cmp(x[0], y[0]) || cmp(x[1], y[1]) || cmp(x[3], y[3]) || x[2] - y[2]);
  // exact duplicate rows add nothing
  const unique = entries.filter((e, i) => i === 0 || JSON.stringify(e) !== JSON.stringify(entries[i - 1]));

  return {
    currentCount: current.length,
    aliasPairs: aliasList.length,
    entries: unique,
    groups: ordered,
    unnormalizable: [...unnormalizable].sort(cmp),
    excluded: [...nonStreet].map(([name, reason]) => ({ name, reason })).sort((a, b) => cmp(a.name, b.name)),
  };
}

// ---------- output ----------

/** JSON with sorted object keys, no whitespace. Arrays keep their order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort(cmp).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

export interface WestEndOutcome {
  name: string;
  outcome: "current" | "typo" | "vanished" | "undecided" | "exists_today" | "not_in_outlines";
  /** The 1950 spelling(s) of the outlines it was matched to, and what it matched or resembles. */
  names: string[];
  to: string;
}

export interface CityReport {
  counts: {
    current_streets: number;
    alias_pairs: number;
    names_1950: number;
    matched_current: number;
    vanished_streets: number;
    typo_names: number;
    undecided_streets: number;
    exists_today: number;
    unnormalizable: number;
    entries: number;
  };
  vanished: string[];
  typo_names: { name: string; similar_to: string }[];
  undecided: string[];
  /** Names kept out of the index by the non-street rules, with the reason. */
  excluded_non_street: { name: string; reason: string }[];
}

export interface BuildResult {
  index: SuggestIndex;
  /** Canonical bytes of the index (what is written to `index.<sha8>.json`). */
  json: string;
  sha8: string;
  gzipBytes: number;
  report: {
    cities: Record<SuggestCity, CityReport>;
    west_end: WestEndOutcome[];
    tiles_used: number;
    index: { file: string; bytes: number; gzip_bytes: number; sha8: string };
  };
}

/** The whole build, in memory: no file is read or written. */
export function buildSuggestIndex(inputs: BuildInputs, westEndStreets: readonly string[] = []): BuildResult {
  const aliasIndex = buildAliasIndex(inputs.aliases);
  const cities = {} as Record<SuggestCity, CityReport>;
  const idx = { v: SUGGEST_INDEX_VERSION, cities: {} } as SuggestIndex;
  let boston: CityResult | null = null;
  for (const city of CITIES) {
    const r = buildCity(city, inputs, aliasIndex, city === "boston" ? westEndStreets : []);
    if (city === "boston") boston = r;
    idx.cities[city] = { label: SUGGEST_CITY_LABELS[city], streets: r.entries };
    const of = (c: StreetClass): Group[] => r.groups.filter((g) => g.cls === c);
    const vanished = of("vanished");
    const typos = of("typo");
    const undecided = of("undecided");
    cities[city] = {
      counts: {
        current_streets: r.currentCount,
        alias_pairs: r.aliasPairs,
        names_1950: r.groups.reduce((n, g) => n + g.names.length, 0),
        matched_current: of("current").length,
        vanished_streets: vanished.length,
        typo_names: typos.reduce((n, g) => n + g.names.length, 0),
        undecided_streets: undecided.length,
        exists_today: of("exists_today").length,
        unnormalizable: r.unnormalizable.length,
        entries: r.entries.length,
      },
      vanished: vanished.map((g) => g.names[0]).sort(cmp),
      typo_names: typos.flatMap((g) => g.names.map((n) => ({ name: n, similar_to: g.to }))).sort((a, b) => cmp(a.name, b.name)),
      undecided: undecided.map((g) => g.names[0]).sort(cmp),
      excluded_non_street: r.excluded,
    };
  }

  // West End: each `street` name with its outcome (Req 3.13). The names come from the outlines' Sides of Boston.
  const west_end: WestEndOutcome[] = [];
  for (const name of westEndStreets) {
    const mk = matchKeyOf(name);
    const key = keyOf(name);
    const groups = boston === null ? [] : boston.groups;
    let hits = mk === null ? [] : groups.filter((g) => g.matchKey === mk);
    if (hits.length === 0 && key !== null) hits = groups.filter((g) => keysMatch(key, g.key));
    if (hits.length === 0) {
      west_end.push({ name, outcome: "not_in_outlines", names: [], to: "" });
      continue;
    }
    // One outcome per West End name: the first class in this order that any matching group has.
    const rank: StreetClass[] = ["vanished", "undecided", "typo", "current", "exists_today"];
    hits.sort((a, b) => rank.indexOf(a.cls) - rank.indexOf(b.cls) || cmp(a.matchKey, b.matchKey));
    const top = hits[0];
    west_end.push({
      name,
      outcome: top.cls,
      names: [...new Set(hits.flatMap((g) => g.names))].sort(cmp),
      to: top.to,
    });
  }

  const json = canonicalJson(idx);
  const sha8 = createHash("sha256").update(json, "utf8").digest("hex").slice(0, 8);
  const bytes = Buffer.byteLength(json, "utf8");
  const gzipBytes = gzipSync(json, { level: 9 }).length;
  return {
    index: idx,
    json,
    sha8,
    gzipBytes,
    report: {
      cities,
      west_end,
      tiles_used: inputs.tiles.size,
      index: { file: `index.${sha8}.json`, bytes, gzip_bytes: gzipBytes, sha8 },
    },
  };
}

// ---------- files ----------

export interface Paths {
  streetNames: string;
  aliases: string;
  westEnd: string;
  outlines: Record<SuggestCity, string>;
  mapDir: string;
  suggestDir: string;
  report: string;
}

export const DEFAULT_PATHS: Paths = {
  streetNames: path.join(REPO_ROOT, "data", "ref", "street_names.json"),
  aliases: path.join(REPO_ROOT, "data", "ref", "aliases.json"),
  westEnd: path.join(REPO_ROOT, "data", "ref", "west_end_streets.json"),
  outlines: {
    manhattan: path.join(APP_ROOT, "data", "manhattan.geojson"),
    boston: path.join(APP_ROOT, "data", "boston.geojson"),
  },
  mapDir: path.join(APP_ROOT, "public", "map"),
  suggestDir: path.join(APP_ROOT, "public", "suggest"),
  report: path.join(REPO_ROOT, "tests", "results", "tmp", "suggest-report.json"),
};

const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8")) as unknown;

/** Read the committed inputs (and the Map_Tiles, when the manifest exists). */
export function loadInputs(paths: Paths = DEFAULT_PATHS): { inputs: BuildInputs; westEnd: string[] } {
  const names = readJson(paths.streetNames) as { cities: Record<string, string[]>; in_1950_only?: Record<string, string[]> };
  const currentStreets = {} as Record<SuggestCity, string[]>;
  const notCurrent = {} as Record<SuggestCity, string[]>;
  const outlines = {} as Record<SuggestCity, OutlineEd[]>;
  for (const city of CITIES) {
    const list = names.cities[city];
    if (!Array.isArray(list)) throw new Error(`street_names: no list for ${city}`);
    currentStreets[city] = list;
    notCurrent[city] = names.in_1950_only?.[city] ?? [];
    outlines[city] = parseOutlines(readJson(paths.outlines[city]));
  }
  const tiles = new Map<string, TileRoad[]>();
  const manifestPath = path.join(paths.mapDir, "manifest.json");
  if (existsSync(manifestPath)) {
    const manifest = readJson(manifestPath) as Record<string, string>;
    for (const ed of Object.keys(manifest).sort(cmp)) {
      const file = path.join(paths.mapDir, manifest[ed]);
      if (existsSync(file)) tiles.set(ed, decodeTile(readJson(file) as TileJson));
    }
  }
  const west = readJson(paths.westEnd) as { streets: { name: string; kind: string }[] };
  const westEnd = west.streets.filter((s) => s.kind === "street").map((s) => s.name);
  return { inputs: { currentStreets, notCurrent, aliases: readJson(paths.aliases), outlines, tiles }, westEnd };
}

export interface RunResult {
  ok: boolean;
  result: BuildResult;
  /** Files written, empty when the size limit was exceeded. */
  written: string[];
}

/** Build and write. Writes nothing (not even the report) when the gzip size exceeds 250 KB. */
export function run(paths: Paths = DEFAULT_PATHS): RunResult {
  const { inputs, westEnd } = loadInputs(paths);
  const result = buildSuggestIndex(inputs, westEnd);
  if (result.gzipBytes > MAX_GZIP_BYTES) return { ok: false, result, written: [] };

  mkdirSync(paths.suggestDir, { recursive: true });
  const file = result.report.index.file;
  const written: string[] = [];
  const indexPath = path.join(paths.suggestDir, file);
  writeFileSync(indexPath, result.json);
  written.push(indexPath);
  const pointer: SuggestPointer = { file };
  const currentPath = path.join(paths.suggestDir, "current.json");
  writeFileSync(currentPath, canonicalJson(pointer));
  written.push(currentPath);
  for (const f of readdirSync(paths.suggestDir)) {
    if (/^index\..+\.json$/.test(f) && f !== file) unlinkSync(path.join(paths.suggestDir, f));
  }
  mkdirSync(path.dirname(paths.report), { recursive: true });
  writeFileSync(paths.report, `${JSON.stringify(result.report, null, 2)}\n`);
  written.push(paths.report);
  return { ok: true, result, written };
}

export function main(): number {
  const { ok, result, written } = run();
  const { index } = result.report;
  if (!ok) {
    console.error(`suggest-build: index is ${index.gzip_bytes} bytes gzip, over the ${MAX_GZIP_BYTES} byte limit. Nothing written.`);
    return 1;
  }
  console.log(`suggest-build: ${index.file} ${index.bytes} bytes raw, ${index.gzip_bytes} bytes gzip, ${result.report.tiles_used} tiles`);
  for (const city of CITIES) {
    const c = result.report.cities[city].counts;
    console.log(
      `  ${city}: ${c.current_streets} current, ${c.alias_pairs} alias pairs, ${c.vanished_streets} vanished, ` +
        `${c.typo_names} typo, ${c.undecided_streets} undecided, ${c.entries} entries`,
    );
  }
  for (const w of written) console.log(`wrote ${w}`);
  return 0;
}

// Runs only when this file is the entry point (`tsx scripts/suggest-build.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
