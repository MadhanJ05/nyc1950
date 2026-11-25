// Street labels of the Then_And_Now_Map (design section 10, Req 13.14): up to 10 of today's streets in view, named as
// TIGER names them, set along the street and placed greedily so that no two labels (nor a mark) overlap. The streets of
// the district's Sides come first. Pure geometry: no DOM, deterministic (the same tiles give the same labels).
import { normalize, type StreetKey } from "../resolver/streetKey";
import { decodeLine, VIEW_W, type Frame, type MapTile } from "./mapGeometry";

export const MAX_STREET_LABELS = 10;
/** The label text size on screen, in CSS pixels. */
export const LABEL_FONT_PX = 11;
/** Advance of one label character in em: IBM Plex Mono is 0.6 em wide, plus the letter-spacing, rounded up. */
const CHAR_EM = 0.72;
const LINE_EM = 1.3;
const EDGE_MARGIN = 6;
const GAP = 4;
/** How far the street may bend away from the label's straight run, in em. */
const MAX_BEND_EM = 0.6;
/** Where along the free length of a line a label is tried, in order. */
const TRIES = [0.5, 0.3, 0.7, 0.12, 0.88];

/** An axis-aligned box in viewBox units that no label may cover (an address mark, an ED label). */
export interface Obstacle {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedLabel {
  text: string;
  /** Centre of the label, in viewBox units. */
  x: number;
  y: number;
  /** Degrees, in (-90, 90]: text never reads upside down. */
  angle: number;
  /** Font size and the box of the label, in viewBox units. */
  fontSize: number;
  w: number;
  h: number;
  bounding: boolean;
}

interface Candidate {
  name: string;
  cls: number;
  lines: [number, number][][];
  length: number;
  boundingRank: number;
}

/** Whether a TIGER street name is the street of a Side written in 1950 ("E. 54th" is "E 54th St": a missing direction
 *  or street type matches any). */
export function sameStreet(a: StreetKey | null, b: StreetKey | null): boolean {
  if (a === null || b === null) return false;
  return a.core === b.core && (a.type === b.type || a.type === "" || b.type === "") && (a.dir === b.dir || a.dir === "" || b.dir === "");
}

const len = (pts: readonly [number, number][]): number =>
  pts.reduce((s, p, i) => (i === 0 ? 0 : s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1])), 0);

function candidates(tiles: readonly MapTile[], frame: Frame, sides: readonly string[]): Candidate[] {
  const sideKeys = sides.map((s) => normalize(s));
  const byName = new Map<string, Candidate>();
  for (const tile of tiles) {
    for (const s of tile.streets) {
      if (s.c > 2 || s.n === "") continue; // roads only: no rail, no water
      let c = byName.get(s.n);
      if (c === undefined) {
        const key = normalize(s.n);
        const rank = sideKeys.findIndex((k) => sameStreet(k, key));
        c = { name: s.n, cls: s.c, lines: [], length: 0, boundingRank: rank };
        byName.set(s.n, c);
      }
      c.cls = Math.min(c.cls, s.c);
      for (const line of s.l) {
        const pts = decodeLine(line, tile.bbox, tile.q).map(frame.project);
        if (pts.length < 2) continue;
        c.lines.push(pts);
        c.length += len(pts);
      }
    }
  }
  return [...byName.values()]
    .filter((c) => c.lines.length > 0)
    .sort((a, b) => {
      const ab = a.boundingRank >= 0;
      const bb = b.boundingRank >= 0;
      if (ab !== bb) return ab ? -1 : 1;
      if (ab && bb && a.boundingRank !== b.boundingRank) return a.boundingRank - b.boundingRank;
      return a.cls - b.cls || b.length - a.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });
}

/** The point at distance `at` along a polyline whose vertices are at the cumulative distances `cum`. */
function along(pts: readonly [number, number][], cum: readonly number[], at: number): [number, number] {
  let i = 1;
  while (i < pts.length - 1 && cum[i]! < at) i++;
  const span = cum[i]! - cum[i - 1]!;
  const t = span === 0 ? 0 : (at - cum[i - 1]!) / span;
  const a = pts[i - 1]!;
  const b = pts[i]!;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number; // degrees
}

function corners(b: Box): [number, number][] {
  const r = (b.angle * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sy]) => [
    b.x + (sx * b.w * c) / 2 - (sy * b.h * s) / 2,
    b.y + (sx * b.w * s) / 2 + (sy * b.h * c) / 2,
  ]);
}

/** Separating-axis test of two boxes grown by `gap`. */
export function boxesOverlap(a: Box, b: Box, gap = GAP): boolean {
  const ga = { ...a, w: a.w + gap, h: a.h + gap };
  const gb = { ...b, w: b.w + gap, h: b.h + gap };
  const ca = corners(ga);
  const cb = corners(gb);
  for (const box of [ga, gb]) {
    const r = (box.angle * Math.PI) / 180;
    for (const [ax, ay] of [[Math.cos(r), Math.sin(r)], [-Math.sin(r), Math.cos(r)]] as const) {
      const pa = ca.map(([x, y]) => x * ax + y * ay);
      const pb = cb.map(([x, y]) => x * ax + y * ay);
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
    }
  }
  return true;
}

/**
 * Up to `max` labels, placed greedily in this order: the streets of the Sides (in the order of `sides`), then the main
 * roads, then longer streets first. A street is labelled once, on its longest line that has a straight enough run as
 * long as its text, wholly inside the frame and clear of every placed label and every obstacle.
 *
 * `plateWidthPx` is the width the SVG is shown at, so that the text keeps `LABEL_FONT_PX` on screen.
 */
export function placeLabels(
  tiles: readonly MapTile[],
  frame: Frame,
  opts: { sides: readonly string[]; plateWidthPx: number; obstacles?: readonly Obstacle[]; max?: number },
): PlacedLabel[] {
  const max = Math.min(opts.max ?? MAX_STREET_LABELS, MAX_STREET_LABELS);
  const fontSize = (LABEL_FONT_PX * VIEW_W) / Math.max(opts.plateWidthPx, 1);
  const h = fontSize * LINE_EM;
  const blocked: Box[] = (opts.obstacles ?? []).map((o) => ({ x: o.x + o.w / 2, y: o.y + o.h / 2, w: o.w, h: o.h, angle: 0 }));
  const placed: PlacedLabel[] = [];
  for (const cand of candidates(tiles, frame, opts.sides)) {
    if (placed.length >= max) break;
    const w = cand.name.length * CHAR_EM * fontSize;
    const spot = findSpot(cand, w, h, fontSize, frame, [...blocked, ...placed.map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h, angle: p.angle }))]);
    if (spot === null) continue;
    placed.push({ text: cand.name, ...spot, fontSize, w, h, bounding: cand.boundingRank >= 0 });
  }
  return placed;
}

function findSpot(
  cand: Candidate,
  w: number,
  h: number,
  fontSize: number,
  frame: Frame,
  blocked: readonly Box[],
): { x: number; y: number; angle: number } | null {
  const lines = [...cand.lines].map((pts) => ({ pts, length: len(pts) })).sort((a, b) => b.length - a.length);
  for (const { pts, length } of lines) {
    if (length < w) continue;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    for (const f of TRIES) {
      const mid = w / 2 + (length - w) * f;
      const a = along(pts, cum, mid - w / 2);
      const b = along(pts, cum, mid + w / 2);
      const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (chord < w * 0.9) continue;
      // The street must stay close to the straight run the text will follow.
      let bend = 0;
      for (let i = 0; i < pts.length; i++) {
        if (cum[i]! <= mid - w / 2 || cum[i]! >= mid + w / 2) continue;
        const d = Math.abs((b[0] - a[0]) * (a[1] - pts[i]![1]) - (a[0] - pts[i]![0]) * (b[1] - a[1])) / chord;
        bend = Math.max(bend, d);
      }
      if (bend > MAX_BEND_EM * fontSize) continue;
      let angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      if (angle > 90) angle -= 180;
      else if (angle <= -90) angle += 180;
      const box: Box = { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, w, h, angle };
      if (!corners(box).every(([x, y]) => x >= EDGE_MARGIN && x <= frame.w - EDGE_MARGIN && y >= EDGE_MARGIN && y <= frame.h - EDGE_MARGIN)) continue;
      if (blocked.some((o) => boxesOverlap(box, o))) continue;
      return { x: box.x, y: box.y, angle };
    }
  }
  return null;
}
