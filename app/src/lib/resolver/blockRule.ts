// Vanished-address block rule.
// Spec: .kiro/specs/district-resolver/design.md section 3.8 and "Block_Rule" data model
// (requirements 16.1 to 16.9).
//
// A Manhattan address on a numbered E/W street that the Census geocoder no longer knows (its block was
// cleared) is placed from the house number alone: the standard rule maps the number to a block between
// two avenues, and the districts on that block segment are the Candidates.
//
// Data: data/ref/manhattan_block_rule.json (copied flat into the data root at build time). The file holds
// hand-written `rules` and generated `intersections` ("<street key>|<avenue key>" -> [lat, lon]). A file
// that is missing or does not parse gives `null`, and the caller falls through (16.8).
import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import type { CityDataset, Outline } from "./dataset";
import type { Decided, Decision } from "./decide";
import { segmentToRingDistance, type LatLon } from "./geometry";
import { format, normalize, type StreetKey } from "./streetKey";

export const BLOCK_RULE_FILE = "manhattan_block_rule.json";
export const BLOCK_RULE_SCHEMA_VERSION = 1;
/** Slack in metres for "the block segment intersects the Outline": rounding of 6-dp corners (about 0.1 m). */
export const TOUCH_TOL_M = 1;
/** 16.9: how far from the block segment a geocoded point may lie and still count as inside the block. */
export const AGREEMENT_TOL_M = 60;
/** 16.6: at most this many Candidates are returned. */
export const MAX_CANDIDATES = 4;

export interface BlockRuleBlock {
  from: number;
  to: number;
  avenues: [string, string];
}

export interface BlockRuleRule {
  side: "E" | "W";
  /** Inclusive street-number range. */
  streets: [number, number];
  blocks: BlockRuleBlock[];
}

export interface BlockRule {
  rules: readonly BlockRuleRule[];
  /** "<format(street key)>|<format(avenue key)>" -> [lat, lon]. */
  intersections: ReadonlyMap<string, readonly [number, number]>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Parse the Block_Rule file text. Returns null for invalid JSON or a shape the runtime cannot use (16.8). */
export function parseBlockRule(text: string): BlockRule | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(doc) || doc.schema_version !== BLOCK_RULE_SCHEMA_VERSION || !Array.isArray(doc.rules)) return null;
  const rules: BlockRuleRule[] = [];
  for (const r of doc.rules) {
    if (!isRecord(r) || (r.side !== "E" && r.side !== "W")) return null;
    const s = r.streets;
    if (!Array.isArray(s) || s.length !== 2 || !isPosInt(s[0]) || !isPosInt(s[1])) return null;
    if (!Array.isArray(r.blocks)) return null;
    const blocks: BlockRuleBlock[] = [];
    for (const b of r.blocks) {
      if (!isRecord(b) || !isPosInt(b.from) || !isPosInt(b.to)) return null;
      const av = b.avenues;
      if (!Array.isArray(av) || av.length !== 2 || typeof av[0] !== "string" || typeof av[1] !== "string") return null;
      blocks.push({ from: b.from, to: b.to, avenues: [av[0], av[1]] });
    }
    rules.push({ side: r.side, streets: [s[0], s[1]], blocks });
  }
  const inter = new Map<string, readonly [number, number]>();
  if (doc.intersections !== undefined) {
    if (!isRecord(doc.intersections)) return null;
    for (const [k, v] of Object.entries(doc.intersections)) {
      if (!Array.isArray(v) || v.length !== 2 || !isNum(v[0]) || !isNum(v[1])) return null;
      inter.set(k, [v[0], v[1]]);
    }
  }
  return { rules, intersections: inter };
}

export interface BlockRuleLoaderOptions {
  /** Directory holding the file, flat or with a `ref/` subfolder. Default: <cwd>/data. */
  dataRoot?: string;
  /** Injectable for tests. Default: fs.readFile utf-8. */
  readText?: (filePath: string) => Promise<string>;
}

/**
 * A loader for the Block_Rule file. It never throws: a missing, unreadable or unparseable file gives `null`
 * (16.8). Only a successful load is kept, so a file that appears later is picked up on the next call.
 */
export function createBlockRuleLoader(options: BlockRuleLoaderOptions = {}): () => Promise<BlockRule | null> {
  const root = options.dataRoot ?? path.join(process.cwd(), "data");
  const readText = options.readText ?? ((p: string) => fsReadFile(p, "utf-8"));
  let loaded: BlockRule | null = null;
  return async () => {
    if (loaded !== null) return loaded;
    for (const p of [path.join(root, BLOCK_RULE_FILE), path.join(root, "ref", BLOCK_RULE_FILE)]) {
      let text: string;
      try {
        text = await readText(p);
      } catch {
        continue;
      }
      loaded = parseBlockRule(text);
      return loaded;
    }
    return null;
  };
}

// ---------------------------------------------------------------------------------------------
// Street and block lookup

export interface NumberedStreet {
  dir: "e" | "w";
  number: number;
}

/**
 * 16.1: the street is a numbered E/W street such as `W 103rd St` (type `st` or none; `W 103rd Pl` or
 * `E 5th Ave` are not). Null otherwise.
 */
export function numberedStreet(street: string): NumberedStreet | null {
  const k = normalize(street);
  if (k === null || (k.dir !== "e" && k.dir !== "w") || (k.type !== "" && k.type !== "st")) return null;
  const m = /^(\d+)(?:st|nd|rd|th)$/.exec(k.core);
  if (m === null) return null;
  const n = Number(m[1]);
  return n >= 1 ? { dir: k.dir, number: n } : null;
}

/** The numeric part of a house number as written (`118`, `118A`); null when it has none. */
export function houseNumberValue(houseNumber: string): number | null {
  const m = /^(\d+)/.exec(houseNumber);
  return m === null ? null : Number(m[1]);
}

/** Same street for a request and a 1950 side name: equal direction and core, equal type or none on one side. */
export function sameStreet(a: StreetKey, b: StreetKey): boolean {
  return a.dir === b.dir && a.core === b.core && (a.type === b.type || a.type === "" || b.type === "");
}

export interface Block {
  /** The two bounding avenues, as written in the rule. */
  avenues: readonly [string, string];
  /** End points of the street segment between them, [lat, lon]. */
  a: readonly [number, number];
  b: readonly [number, number];
}

/** 16.2: the block of a house number, or null when no rule covers it or an intersection is missing. */
export function blockFor(br: BlockRule, street: NumberedStreet, houseNumber: number): Block | null {
  for (const rule of br.rules) {
    if (rule.side.toLowerCase() !== street.dir || street.number < rule.streets[0] || street.number > rule.streets[1]) continue;
    for (const blk of rule.blocks) {
      if (houseNumber < blk.from || houseNumber > blk.to) continue;
      const ends = blk.avenues.map((av) => {
        const ak = normalize(av);
        return ak === null ? undefined : br.intersections.get(`${streetKeyOf(street)}|${format(ak)}`);
      });
      if (ends[0] === undefined || ends[1] === undefined) return null;
      return { avenues: blk.avenues, a: ends[0], b: ends[1] };
    }
  }
  return null;
}

/** `w 103rd st`: the intersection-key form of a numbered street (`pipeline/block_rule.py: street_key_for`). */
export function streetKeyOf(street: NumberedStreet): string {
  const n = street.number;
  const suffix = n % 100 >= 10 && n % 100 <= 20 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${street.dir} ${n}${suffix} st`;
}

// ---------------------------------------------------------------------------------------------
// Candidate selection

/** 16.4 ranking of one Outline: 0 range admits the number, 1 no range on the street, 2 range excludes it. */
type Rank = 0 | 1 | 2;

function rankOf(o: Outline, street: StreetKey, houseNumber: number): Rank {
  let any = false;
  for (const r of o.house_number_ranges) {
    const k = typeof r.street === "string" ? normalize(r.street) : null;
    if (k === null || !sameStreet(k, street) || !isNum(r.low) || !isNum(r.high)) continue;
    if (r.low <= houseNumber && houseNumber <= r.high) return 0;
    any = true;
  }
  return any ? 2 : 1;
}

function namesStreet(o: Outline, street: StreetKey): boolean {
  return o.sides.some((s) => {
    const k = normalize(s);
    return k !== null && sameStreet(k, street);
  });
}

export interface BlockRuleResult {
  decision: Decision;
  segment: { a: readonly [number, number]; b: readonly [number, number] };
  block: Block;
}

/**
 * Block-rule path of a Vanished_Address (design 3.8). Null means "fall through" (16.8): no file, no rule
 * for the street and number, a missing intersection, or no Candidate on the block.
 *
 * Selected, all with Basis `block_rule`:
 *  - every non-`unresolved` Outline whose boundary meets the block segment (16.3, touching counts, within
 *    `TOUCH_TOL_M`);
 *  - every `unresolved` district (no geometry, so it cannot meet the segment) that names this street among
 *    its sides and carries a House_Number_Range on it that admits the house number. Its NARA range is what
 *    places it; a range that excludes the number, or no range, never selects it.
 *
 * Order (16.4): range admits, then no range, then range excludes (note `range_conflict`, Confidence `low`);
 * ED order inside each group. `confident` only when exactly one district was selected, it is `exact`, and it
 * has no `range_conflict` (16.5): an `unresolved` range-admitting district counts as a second district.
 */
export function blockRuleResult(
  cd: CityDataset,
  br: BlockRule | null,
  streetName: string,
  houseNumber: string,
): BlockRuleResult | null {
  if (br === null) return null;
  const ns = numberedStreet(streetName);
  const hn = houseNumberValue(houseNumber);
  const key = normalize(streetName);
  if (ns === null || hn === null || key === null) return null;
  const block = blockFor(br, ns, hn);
  if (block === null) return null;

  const a: LatLon = { lat: block.a[0], lon: block.a[1] };
  const b: LatLon = { lat: block.b[0], lon: block.b[1] };
  const near = new Set<Outline>(
    cd
      .outlinesInBox(Math.min(a.lon, b.lon), Math.min(a.lat, b.lat), Math.max(a.lon, b.lon), Math.max(a.lat, b.lat))
      .filter((o) => o.geometry !== null && segmentToRingDistance(a, b, o.geometry.coordinates[0]) <= TOUCH_TOL_M),
  );

  const picked: { o: Outline; rank: Rank }[] = [];
  for (const o of cd.outlines) {
    if (o.quality !== "unresolved") {
      if (near.has(o)) picked.push({ o, rank: rankOf(o, key, hn) });
    } else if (rankOf(o, key, hn) === 0 && namesStreet(o, key)) {
      picked.push({ o, rank: 0 });
    }
  }
  if (picked.length === 0) return null;
  const ordered = picked
    .map((p, i) => ({ ...p, i }))
    .sort((x, y) => x.rank - y.rank || x.i - y.i);

  const toDecided = ({ o, rank }: { o: Outline; rank: Rank }): Decided => ({
    outline: o,
    basis: "block_rule",
    confidence: rank === 2 ? "low" : "medium",
    distance_m: o.geometry === null ? null : 0,
    notes: rank === 2 ? ["range_conflict"] : [],
  });

  const only = ordered.length === 1 ? ordered[0] : null;
  const decision: Decision =
    only !== null && only.o.quality === "exact" && only.rank !== 2
      ? { status: "confident", candidates: [{ ...toDecided(only), confidence: "high" }], candidate_total: 1, tie_break: "none" }
      : {
          status: "candidates",
          candidates: ordered.slice(0, MAX_CANDIDATES).map(toDecided),
          candidate_total: ordered.length,
          tie_break: "none",
        };
  return { decision, segment: { a: block.a, b: block.b }, block };
}

// ---------------------------------------------------------------------------------------------
// 16.9 agreement (harness)

export type BlockAgreement = "agree" | "disagree" | "excluded";

/**
 * 16.9: for an address that geocodes today on a numbered street, does the rule's block contain the
 * geocoded point? "Contains" means the point projects inside the block segment and lies within
 * `AGREEMENT_TOL_M` of it, as `tests/test_block_rule.py` checks it. `excluded` when no rule entry (or
 * intersection) covers the address; null when the street is not a numbered E/W street, so the check
 * does not apply.
 */
export function blockAgreement(
  br: BlockRule | null,
  streetName: string,
  houseNumber: string,
  point: LatLon,
): BlockAgreement | null {
  const ns = numberedStreet(streetName);
  const hn = houseNumberValue(houseNumber);
  if (ns === null || hn === null) return null;
  const block = br === null ? null : blockFor(br, ns, hn);
  if (block === null) return "excluded";
  const kx = 111_320 * Math.cos((point.lat * Math.PI) / 180);
  const ky = 110_540;
  const ax = (block.a[1] - point.lon) * kx;
  const ay = (block.a[0] - point.lat) * ky;
  const dx = (block.b[1] - point.lon) * kx - ax;
  const dy = (block.b[0] - point.lat) * ky - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return "disagree";
  const t = -(ax * dx + ay * dy) / len2;
  return t >= 0 && t <= 1 && Math.hypot(ax + t * dx, ay + t * dy) <= AGREEMENT_TOL_M ? "agree" : "disagree";
}
