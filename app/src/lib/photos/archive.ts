// The Lot_Photo's archive names and words (nyc-map Requirement 62; design "Lot_Photo"). Pure, client-safe: no fetch,
// no environment, no server code, so the card and the Photo_Route share one source for the URL and the credit.
//
// The 1940s Tax Department photographs (NYC Municipal Archives, REC 0040) were taken 1939–41 by WPA photographers for
// the city's tax department, one or more of every lot in the five boroughs, and are filed by borough, block and lot.
// The Archives' Preservica portal names each image `nynyma_rec0040_<boro>_<block, 5 digits>_<lot, 4 digits>` and
// finds it by that name; we look the photo up by today's BBL (the Lot_Index's, from PLUTO), so a lot merged or
// renumbered since 1940 has no photo under its number.
//
//   archiveFileName("1004480021")  -> "nynyma_rec0040_1_00448_0021"
//   archiveSearchUrl("1004480021") -> "https://nycrecords.access.preservica.com/?s=nynyma_rec0040_1_00448_0021"
//   photoCredit("1004480021")      -> "Block 448, Lot 21, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York"

/** The Municipal Archives' public Preservica portal (it replaced nycma.lunaimaging.com in 2024). */
export const ARCHIVE_ORIGIN = "https://nycrecords.access.preservica.com";

/** A Manhattan BBL (the Lot_Index has Manhattan only): borough 1, then 9 digits. Same rule as the Here_Route's. */
export const PHOTO_BBL_RE = /^1\d{9}$/;

/**
 * A BBL of any of the five boroughs (nyc-map task 27, 1 Dec 2026: photos citywide): 1 Manhattan, 2 Bronx, 3 Brooklyn,
 * 4 Queens, 5 Staten Island. A lot outside Manhattan comes from a tap (the Here_Route's GeoSearch lookup) and carries
 * its Photo_Token; Manhattan keeps the Lot_Index check.
 */
export const CITY_PHOTO_BBL_RE = /^[1-5]\d{9}$/;

/** The borough digit of a BBL, by the name the Here_Route gives a borough (nyc_boroughs.json). */
export const BOROUGH_CODE: Readonly<Record<string, string>> = Object.freeze({ Manhattan: "1", Bronx: "2", Brooklyn: "3", Queens: "4", "Staten Island": "5" });
const BOROUGH_OF_CODE: Readonly<Record<string, string>> = Object.freeze({ "1": "Manhattan", "2": "Bronx", "3": "Brooklyn", "4": "Queens", "5": "Staten Island" });

/** The Photo_Token of a lot outside Manhattan: 16 lowercase hex digits (lib/photos/token.ts). */
export const PHOTO_TOKEN_RE = /^[0-9a-f]{16}$/;

/** A Preservica information-object reference: `IO_` and a lowercase UUID. */
export const IO_RE = /^IO_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The words of the Lot_Photo (Req 62.3 to 62.6). "1939–41", never "1950": the photos are a decade older. */
export const PHOTO_TEXT = {
  caption: "Photographed 1939–41 · Courtesy of the Municipal Archives, City of New York",
  collection: "1940s Tax Department photographs",
  courtesy: "Courtesy of the Municipal Archives, City of New York",
  none: "No 1940 photo for this lot",
  error: "The 1940 photo couldn't load right now",
  loading: "Loading the 1940 photo",
  open: "See the full 1940 photo",
  close: "Close",
  archiveLink: "See this photo at the Municipal Archives",
  dialogLabel: "1940 photo",
} as const;

/** The words of the Block_Walk viewer (nyc-map task 30.4, Req 67.4). */
export const WALK_TEXT = {
  open: "Walk the block",
  label: "Walk the block",
  prev: "Previous building",
  next: "Next building",
  loading: "Finding every 1940 photo on this block",
  none: "No other 1940 photos on this block",
  error: "This block's photos couldn't load right now",
  thumbOnly: "Only a small copy of this photo could be shown",
} as const;

export interface BlockLot {
  boro: number;
  block: number;
  lot: number;
}

/** Borough, block and lot of a 10-digit BBL (no validation beyond the digits; callers check PHOTO_BBL_RE). */
export function blockLotOf(bbl: string): BlockLot {
  return { boro: Number(bbl.slice(0, 1)), block: Number(bbl.slice(1, 6)), lot: Number(bbl.slice(6, 10)) };
}

/** The Archives' file name of a lot's photo: `nynyma_rec0040_1_00448_0021`. */
export function archiveFileName(bbl: string): string {
  return `nynyma_rec0040_${bbl.slice(0, 1)}_${bbl.slice(1, 6)}_${bbl.slice(6, 10)}`;
}

/**
 * The portal search that finds the lot's photos by file name (also the card's link to the Archives, Req 62.5). A
 * trailing wildcard (`%2A`, 1 Dec 2026): a lot photographed more than once has only lettered files ("…_0041a",
 * "…_0041b", the Empire State Building, 618 Academy Street), and the portal's search finds none of them for the bare
 * name. The lot field is four digits wide, so the wildcard can only add a suffix, never reach another lot.
 */
export function archiveSearchUrl(bbl: string): string {
  return `${ARCHIVE_ORIGIN}/?s=${archiveFileName(bbl)}%2A`;
}

/** The full-resolution download of one record (about 3 MB, 2800 × 4200 greyscale JPEG). */
export function archiveDownloadUrl(io: string): string {
  return `${ARCHIVE_ORIGIN}/download/file/${io}`;
}

/** The Photo_Route URL of a lot (Req 62.1); a lot outside Manhattan adds its Photo_Token (`&t=`). */
export function photoPath(bbl: string, token: string | null = null): string {
  return `/api/photo?bbl=${bbl}&v=${PHOTO_URL_VERSION}${token ? `&t=${token}` : ""}`;
}

/** The Photo_Route's meta answer of a lot (`{ "title": … }`, the Archives' 1940 address; task 27). */
export function photoMetaPath(bbl: string, token: string | null = null): string {
  return `${photoPath(bbl, token)}&meta=1`;
}

/**
 * Part of every photo URL, so answers cached under an older lookup are not reused: "2" since 1 Dec 2026, when the
 * search learned lettered file names and lots like 338 Fifth Avenue stopped answering "no photo" (cached a day).
 */
export const PHOTO_URL_VERSION = "2";

/**
 * The acknowledgment the Archives require for published use ("Item Name, Collection, Courtesy of the Municipal
 * Archives, City of New York", DORIS Permission to Publish), the item named by its block and lot.
 */
export function photoCredit(bbl: string): string {
  return `${lotName(bbl)}, ${PHOTO_TEXT.collection}, ${PHOTO_TEXT.courtesy}`;
}

/** "Block 448, Lot 21" in Manhattan; "Brooklyn, Block 1202, Lot 41" elsewhere (block numbers repeat across boroughs). */
export function lotName(bbl: string): string {
  const { block, lot } = blockLotOf(bbl);
  const borough = bbl.slice(0, 1) === "1" ? null : BOROUGH_OF_CODE[bbl.slice(0, 1)];
  return `${borough ? `${borough}, ` : ""}Block ${block}, Lot ${lot}`;
}

const STREET_WORDS = /^(street|st|avenue|ave|place|pl|road|rd|drive|dr|lane|ln|terrace|ter|court|ct|boulevard|blvd|way|parkway|pkwy)$/i;
const ordinal = (n: number): string => {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

/**
 * The Archives' 1940 title of a lot as a heading (task 27): "338 5 Avenue" -> "338 5th Avenue", "30-13 31 AVENUE" ->
 * "30-13 31st Avenue", "58 BROOKLYN AVENUE" -> "58 Brooklyn Avenue". Words are set in title case and a bare street
 * number before a street word gets its ordinal (never the house number, the first word). Null for a title with no
 * letter, so the card falls back to the lot's block and lot.
 */
export function archiveTitlePhrase(title: string | null | undefined): string | null {
  const words = (title ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0 || !words.some((w) => /[a-z]/i.test(w))) return null;
  return words
    .map((w, i) => {
      if (i > 0 && /^\d+$/.test(w) && STREET_WORDS.test(words[i + 1] ?? "")) return ordinal(Number(w));
      if (/^[a-z][a-z'.]*$/i.test(w)) return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      return w;
    })
    .join(" ");
}

/** Alt text: "74 East 7th Street, photographed by the city tax department, 1939–41". */
export function photoAlt(place: string): string {
  return `${place}, photographed by the city tax department, 1939–41`;
}
