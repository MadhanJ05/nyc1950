// Reading the Archives' search page (nyc-map Req 62.2; design "Lot_Photo"). Pure: HTML in, a record out.
//
// A search for a file name returns one `result-item` per record, each with the record link
// (`/uncategorized/IO_<uuid>/`), the title (`<h5><a …>74 East 7 Street</a></h5>`), the description ("Block 448 Lot 21")
// and the identifier (`<div class="archive_data_content col2"><p>nynyma_rec0040_1_00448_0021</p></div>`). Only an
// item whose identifier is the file name, or the file name followed by a letter suffix (a lot's second photo, "…_0021a"),
// counts: the portal's full-text search may also return near names, and a near name is another lot.

import { IO_RE } from "./archive";

export interface ArchiveRecord {
  io: string;
  /** The Archives' title, usually the 1940 address ("74 East 7 Street"); null when the item has none. */
  title: string | null;
  identifier: string;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#039;": "'", "&#39;": "'", "&nbsp;": " " };

function decode(s: string): string {
  return s
    .replace(/&(amp|lt|gt|quot|nbsp|#0?39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

/** Every result item of a search page, in page order. */
export function parseSearchPage(html: string): ArchiveRecord[] {
  const out: ArchiveRecord[] = [];
  const parts = html.split(/class="[^"]*\bresult-item\b[^"]*"/).slice(1);
  for (const part of parts) {
    // The item ends where the next one starts (split), or at the pagination block.
    const item = part.split('<div class="pagination"')[0];
    const io = /\/uncategorized\/(IO_[0-9a-f-]{36})\//.exec(item)?.[1];
    if (!io || !IO_RE.test(io)) continue;
    const identifier = /class="archive_data_content[^"]*"[^>]*>\s*<p>([^<]*)<\/p>/.exec(item)?.[1];
    if (identifier === undefined) continue;
    const title = /<h5>\s*<a [^>]*>([^<]*)<\/a>/.exec(item)?.[1];
    out.push({ io, title: title ? decode(title) || null : null, identifier: decode(identifier) });
  }
  return out;
}

/** The record of `fileName` on a search page: the exact name first, else the first lettered suffix; else null. */
export function findRecord(html: string, fileName: string): ArchiveRecord | null {
  const records = parseSearchPage(html);
  const exact = records.find((r) => r.identifier === fileName);
  if (exact) return exact;
  return records.find((r) => r.identifier.startsWith(fileName) && /^[a-z]$/i.test(r.identifier.slice(fileName.length))) ?? null;
}
