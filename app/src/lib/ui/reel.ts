// Pure helpers of the Reading_Screen (experience Req 6; design section 7). Browser-safe: no Node imports.
import type { LookupResult, PersonOut } from "../reader/types";
import { isWithheldPage, validPerson, type AssetVersions } from "./evidence";
import { PROGRESS_TEXT } from "./messages";

/** Intrinsic size of a Strip_Image (BOX_STRIP is 13% x 52% of a page: about 1 to 4.8). Fixed, so loading moves nothing. */
export const STRIP_SIZE = { width: 100, height: 480 } as const;
/** Each copy of the track holds at least this many frames, so a copy is wider than the widest stage. */
export const MIN_FRAMES = 14;
/** Req 6.6: how long the found Line_Crop stays in its lamp frame before the Record. */
export const FOUND_HOLD_MS = 900;
/** Req 6.8: at most one announcement in this interval. */
export const ANNOUNCE_INTERVAL_MS = 5000;
/** About 65 px of film per second at the desktop frame width. */
export const SECONDS_PER_FRAME = 1.25;

/**
 * The page of the Fixture_Mode fixtures, which are the only page images Fixture_Mode has. Mirrors `FIXTURE_PAGES` in
 * `lib/fixtures/fetch.ts` (a test keeps the two equal); this file stays free of Node imports.
 */
export interface StandIn {
  ed: string;
  file: string;
}
export const FIXTURE_STRIP_PAGES: readonly StandIn[] = [
  { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" },
  { ed: "15-1029", file: "43290879-Massachusetts-170358-0011.jpg" },
];

/** `/api/reader/strip/<ed>/<file>?g=..&s=..` (Req 7; design section 7). */
export function stripUrl(ed: string, file: string, versions: AssetVersions): string {
  return `/api/reader/strip/${encodeURIComponent(ed)}/${encodeURIComponent(file)}?g=${encodeURIComponent(versions.g)}&s=${encodeURIComponent(versions.s)}`;
}

export interface Frame {
  /** The page this frame stands for: the in-flight highlight is decided by it. */
  file: string;
  src: string;
  /** Fixture_Mode only: the page has no image there, so a fixture strip is drawn in its place. */
  standIn: boolean;
}

/**
 * One copy of the reel: the pages of the ED in image order. The list is repeated until it holds `MIN_FRAMES`, so a
 * short ED still fills the stage. With `standIns` (Fixture_Mode), a page that is not itself a fixture page is drawn
 * with the fixture strips in turn, and the frame says so.
 */
export function reelFrames(ed: string, pages: readonly string[], versions: AssetVersions, standIns: readonly StandIn[] | null): Frame[] {
  if (pages.length === 0) return [];
  const frames: Frame[] = [];
  const total = Math.max(pages.length, Math.ceil(MIN_FRAMES / pages.length) * pages.length);
  for (let i = 0; i < total; i++) {
    const file = pages[i % pages.length];
    const own = standIns?.some((s) => s.ed === ed && s.file === file) ?? false;
    if (standIns === null || standIns.length === 0 || own) {
      frames.push({ file, src: stripUrl(ed, file, versions), standIn: false });
    } else {
      const s = standIns[i % standIns.length];
      frames.push({ file, src: stripUrl(s.ed, s.file, versions), standIn: true });
    }
  }
  return frames;
}

/** CSS `--reel-duration` for a copy of `frames` frames. */
export const reelSeconds = (frames: number): number => Math.max(24, Math.round(frames * SECONDS_PER_FRAME));

/**
 * The first person whose Evidence is `detected` and whose Page is not withheld (Req 6.6): the one whose Line_Crop
 * the found moment shows. Null when there is none.
 */
export function firstDetectedPerson(result: LookupResult | null | undefined): PersonOut | null {
  for (const m of result?.matches ?? []) {
    for (const seg of m.segments) {
      if (isWithheldPage(seg)) continue;
      for (const p of seg.persons) {
        if (validPerson(p) && p.evidence.geometry_source === "detected") return p;
      }
    }
  }
  return null;
}

/** Req 6.5: the house number of the first match and the number of lines matched; null without a match. */
export function foundSummary(result: LookupResult | null | undefined): { house: string; lines: number } | null {
  const matches = result?.matches ?? [];
  if (matches.length === 0) return null;
  let lines = 0;
  for (const m of matches) for (const s of m.segments) lines += Math.max(1, s.last_line - s.first_line + 1);
  return { house: matches[0].house_number, lines: Math.max(1, lines) };
}

/** `Found · 74 · 2 lines`, or null. */
export function foundText(result: LookupResult | null | undefined): string | null {
  const f = foundSummary(result);
  return f === null ? null : PROGRESS_TEXT.found(f.house, f.lines);
}

/** Milliseconds to wait before an announcement may be made, given the time of the last one (Req 6.8). */
export const announceDelay = (lastAt: number | null, now: number, interval = ANNOUNCE_INTERVAL_MS): number =>
  lastAt === null ? 0 : Math.max(0, lastAt + interval - now);
