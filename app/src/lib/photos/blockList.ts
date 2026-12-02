// The Block_Listing's pure part (nyc-map task 30.3, Req 67.1): which of a block's search results are its lots, the
// portal's search URL of a block, the stored listing's shape and how it is read back. No server code, so the Block_Route
// and the fixture recorder (scripts/record-photos.ts) share one rule.

import { ARCHIVE_ORIGIN, IO_RE } from "./archive";
import type { ArchiveRecord } from "./search";

/** Results on a full search page; a shorter page is the last. */
export const PAGE_SIZE = 24;
export const MAX_PAGES = 12;

/** A lot as the store and the fixture keep it: no token. */
export interface StoredLot {
  lot: number;
  io: string;
  title: string | null;
}

export interface StoredListing {
  boro: number;
  block: number;
  lots: StoredLot[];
}

/** A lot as the Block_Route answers it (Req 67.1). */
export interface ListedLot {
  bbl: string;
  lot: number;
  title: string | null;
  t: string;
  thumb: string;
}

export const block5 = (block: number): string => String(block).padStart(5, "0");
export const lotBbl = (boro: number, block: number, lot: number): string => `${boro}${block5(block)}${String(lot).padStart(4, "0")}`;
export const listingKey = (boro: number, block: number): string => `blk:v1:${boro}${block5(block)}`;

/** The portal's search for every record of a block, page `page` (1 is the first). */
export function blockSearchUrl(boro: number, block: number, page: number): string {
  const s = `s=nynyma_rec0040_${boro}_${block5(block)}_%2A`;
  return page <= 1 ? `${ARCHIVE_ORIGIN}/?${s}` : `${ARCHIVE_ORIGIN}/?pg=${page}&${s}`;
}

/**
 * The block's own lots from its search results: only `nynyma_rec0040_<boro>_<block5>_<lot4>[a-z]?`, one per lot (the
 * plain file, else the first lettered one in page order: the rule of `findRecord`), in lot order.
 */
export function blockLots(records: readonly ArchiveRecord[], boro: number, block: number): StoredLot[] {
  const re = new RegExp(`^nynyma_rec0040_${boro}_${block5(block)}_(\\d{4})([a-z]?)$`);
  const byLot = new Map<number, StoredLot & { plain: boolean }>();
  for (const r of records) {
    const m = re.exec(r.identifier);
    if (!m || !IO_RE.test(r.io)) continue;
    const lot = Number(m[1]);
    const plain = m[2] === "";
    const had = byLot.get(lot);
    if (!had || (plain && !had.plain)) byLot.set(lot, { lot, io: r.io, title: r.title, plain });
  }
  return [...byLot.values()].sort((a, b) => a.lot - b.lot).map(({ lot, io, title }) => ({ lot, io, title }));
}

/** A stored listing read back, or null when it isn't one (a corrupt value is a miss, not an error). */
export function readListing(text: string | null, boro: number, block: number): StoredListing | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<StoredListing>;
    if (v.boro !== boro || v.block !== block || !Array.isArray(v.lots)) return null;
    const lots = v.lots.filter(
      (l): l is StoredLot => !!l && Number.isInteger(l.lot) && typeof l.io === "string" && IO_RE.test(l.io) && (l.title === null || typeof l.title === "string"),
    );
    return { boro, block, lots };
  } catch {
    return null;
  }
}

