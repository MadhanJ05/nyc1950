// Place search (nyc-map Req 68): the Map_Search_Field also finds places by name, as a map app does. The names are the
// map's own Map_Data (Landmarks, Neighbourhood and borough labels, the Place_Labels) plus the Erased_Neighbourhoods
// that have their own page. Browser-safe and pure: no imports, no network (loading is lib/ui/placeLoad.ts).
//
//   queryPlaces(index, "hotel as")  -> [{ name: "Hotel Astor", kind: "landmark", landmarkId: "hotel-astor", ... }]

export type PlaceKind = "erased" | "landmark" | "neighbourhood" | "borough" | "park" | "place" | "station";

export interface PlaceHit {
  /** The 1950 name, as the map shows it. */
  name: string;
  kind: PlaceKind;
  /** The short line beside the name: "1950 landmark · Hotel", "Neighbourhood", "Station". */
  detail: string;
  /** The other name the text matched (a Neighbourhood's present-day name), shown as "today: …", or "". */
  also: string;
  lon: number;
  lat: number;
  zoom: number;
  /** A Landmark (or a Neighbourhood that is a Landmark): its Landmark_Card opens. */
  landmarkId?: string;
  /** An Erased_Neighbourhood: its page opens. */
  href?: string;
}

interface Entry {
  hit: PlaceHit;
  /** Folded names to match: the name first, then other names. */
  keys: string[];
  rank: number;
  /** A Neighbourhood's present-day name (display spelling) and its folded key, for the "today: …" line. */
  today?: { name: string; key: string };
}

export interface PlaceIndex {
  entries: Entry[];
}

export const MAX_PLACE_SUGGESTIONS = 4;
/** A house number first means an address: no places (Req 68.2). Same rule as HOUSE_RE in lib/ui/suggest.ts. */
const HOUSE_FIRST = /^\s*\d+[A-Za-z]?(?:\s*1\/2)?\s+\S/;

/** Lower case, no accents, "&" as "and", punctuation as spaces, "st"/"saint" kept apart from streets by context. */
export function foldPlace(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const KIND_RANK: Record<PlaceKind, number> = {
  erased: 0,
  landmark: 1,
  neighbourhood: 2,
  borough: 3,
  park: 4,
  place: 5,
  station: 6,
};

const LANDMARK_KIND_LABEL: Record<string, string> = {
  hotel: "Hotel",
  theatre: "Theatre",
  station: "Station",
  stadium: "Ballpark",
  arena: "Arena",
  market: "Market",
  building: "Building",
  island: "Island",
  pier: "Piers",
  housing: "Housing",
  el: "Elevated railway",
  highway: "Highway",
};

const PLACE_KIND_LABEL: Record<string, string> = {
  church: "Church",
  synagogue: "Synagogue",
  theatre: "Theatre",
  hospital: "Hospital",
  school: "School",
  museum: "Museum",
  library: "Library",
  rail: "Rail station",
  station: "Station",
};

type Feature = { geometry?: { type?: string; coordinates?: unknown } | null; properties?: Record<string, unknown> | null };
type Collection = { features?: Feature[] } | null | undefined;

function pointOf(f: Feature): [number, number] | null {
  const g = f.geometry;
  if (!g) return null;
  if (g.type === "Point") {
    const c = g.coordinates as number[];
    return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null;
  }
  // A line Landmark (the Third Avenue El): its middle vertex, as lib/map/urlSync.ts centres it.
  const lines = g.type === "LineString" ? [g.coordinates as number[][]] : g.type === "MultiLineString" ? (g.coordinates as number[][][]) : [];
  const flat = lines.flat();
  const mid = flat[Math.floor(flat.length / 2)];
  return mid && Number.isFinite(mid[0]) && Number.isFinite(mid[1]) ? [mid[0], mid[1]] : null;
}

/**
 * The other names in a name's brackets: "Hotel Statler (built as the Hotel Pennsylvania)" is found as "Hotel Statler"
 * and "Hotel Pennsylvania"; "(under construction)" is not a name.
 */
function otherNames(name: string): string[] {
  const inner = /\(([^)]+)\)/.exec(name)?.[1] ?? "";
  const bare = name.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const alt = /under construction/i.test(inner) ? "" : inner.replace(/^(built as|last remnant of)\s+(the\s+)?/i, "");
  return [bare, alt];
}

/** What New Yorkers call a Landmark (the Landmark's own name is the 1950 one). */
const SPOKEN_NAMES: Readonly<Record<string, string[]>> = {
  "Pennsylvania Station": ["Penn Station"],
  "Grand Central Terminal": ["Grand Central"],
};
/**
 * What a named area of the map labels is (`c: "p"`): parks, islands, squares, airfields, forts and ballparks share the
 * class, so the name says which. LaGuardia Field and Floyd Bennett Field are airfields, Ebbets Field a ballpark.
 */
export function areaLabel(name: string): string {
  if (/airport|laguardia field|floyd bennett field/i.test(name)) return "Airfield";
  if (/stadium|ebbets field|polo grounds/i.test(name)) return "Ballpark";
  if (/\bpark\b/i.test(name)) return "Park";
  if (/\bisland\b/i.test(name)) return "Island";
  if (/\bsquare\b|\bcircle\b/i.test(name)) return "Square";
  if (/^fort\b/i.test(name)) return "Fort";
  return "Place";
}

/**
 * How close a Landmark found by name is shown (found on the live site 3 Dec 2026: at its `min_zoom + 1`, the Hotel
 * Astor was one marker among dozens at zoom 14). A building lands at 17, the zoom a tapped lot opens at; a large site
 * at 16; an island or a line (the Third Avenue El, the West Side Highway) at 14, so the whole of it is in view.
 */
export function landmarkZoom(kind: string): number {
  if (kind === "island" || kind === "el" || kind === "highway") return 14;
  if (kind === "housing" || kind === "market" || kind === "pier" || kind === "stadium" || kind === "institution") return 16;
  return 17;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** An Erased_Neighbourhood with its own page (the Map_Exhibition). */
export interface ErasedPlace {
  name: string;
  detail: string;
  href: string;
  lon: number;
  lat: number;
  /** Other names that find it ("Lincoln Center", "Lincoln Square"). */
  aliases: string[];
}

/** San Juan Hill, the Erased_Neighbourhood of Map_Home's door (nyc-map Req 15). Its centre is the Amsterdam Houses. */
export const ERASED_PLACES: readonly ErasedPlace[] = [
  {
    name: "San Juan Hill",
    detail: "Erased for Lincoln Center",
    href: "/erased/san-juan-hill",
    lon: -73.9875,
    lat: 40.7735,
    aliases: ["Lincoln Center", "Lincoln Square"],
  },
];

/**
 * The Place_Index from the map's own Map_Data: `landmarks` (Landmarks; Neighbourhoods carry `nb`), `names` (labels:
 * `c` b borough, n neighbourhood, p park, w water), `places` (Place_Labels: `k` kind, `n` name). A name that is both a
 * Landmark and a label is listed once, as the Landmark. Water labels are left out.
 */
export function buildPlaceIndex(landmarks: Collection, names: Collection, places: Collection, erased: readonly ErasedPlace[] = ERASED_PLACES): PlaceIndex {
  const entries: Entry[] = [];
  const seen = new Set<string>();
  const add = (hit: PlaceHit, others: string[] = [], today = ""): void => {
    const key = foldPlace(hit.name);
    if (key === "") return;
    const id = `${hit.kind === "station" ? "s" : "p"}:${key}`;
    if (seen.has(id)) return;
    // A label with the name of a Landmark or Neighbourhood already listed: the first one stands.
    if (hit.kind !== "station" && seen.has(`p:${key}`)) return;
    seen.add(id);
    const t = foldPlace(today);
    const keys = [...new Set([key, ...[...others, today].map(foldPlace)])].filter((k) => k !== "");
    entries.push({ hit, keys, rank: KIND_RANK[hit.kind], ...(t && !key.includes(t) ? { today: { name: today, key: t } } : {}) });
  };

  for (const e of erased) {
    add({ name: e.name, kind: "erased", detail: e.detail, also: "", lon: e.lon, lat: e.lat, zoom: 15.5, href: e.href }, e.aliases);
  }

  for (const f of landmarks?.features ?? []) {
    const p = f.properties ?? {};
    const id = str(p.id);
    const at = pointOf(f);
    if (!id || !at) continue;
    if (p.nb === true) {
      const name = str(p.name_1950);
      if (!name) continue;
      // "Hell's Kitchen (officially Clinton)": the name before the brackets is the one people type.
      const today = str(p.name_today).replace(/\s*\([^)]*\)\s*/g, " ").trim();
      add(
        { name, kind: "neighbourhood", detail: "1950 neighbourhood", also: "", lon: at[0], lat: at[1], zoom: 15, landmarkId: id },
        otherNames(name),
        today,
      );
      continue;
    }
    const name = str(p.name);
    if (!name) continue;
    const label = LANDMARK_KIND_LABEL[str(p.kind)];
    const zoom = landmarkZoom(str(p.kind));
    add({ name, kind: "landmark", detail: label ? `1950 landmark · ${label}` : "1950 landmark", also: "", lon: at[0], lat: at[1], zoom, landmarkId: id }, [...otherNames(name), ...(SPOKEN_NAMES[name] ?? [])]);
  }

  for (const f of names?.features ?? []) {
    const p = f.properties ?? {};
    const name = str(p.n);
    const at = pointOf(f);
    if (!name || !at) continue;
    const c = str(p.c);
    if (c === "b") add({ name, kind: "borough", detail: "Borough", also: "", lon: at[0], lat: at[1], zoom: 12 });
    else if (c === "n") add({ name, kind: "neighbourhood", detail: "Neighbourhood", also: "", lon: at[0], lat: at[1], zoom: 15 });
    else if (c === "p") add({ name, kind: "park", detail: areaLabel(name), also: "", lon: at[0], lat: at[1], zoom: Math.max(14, num(p.z, 13) + 1) });
  }

  for (const f of places?.features ?? []) {
    const p = f.properties ?? {};
    const name = str(p.n);
    const at = pointOf(f);
    if (!name || !at) continue;
    const k = str(p.k);
    const label = PLACE_KIND_LABEL[k] ?? "Place";
    const station = k === "station" || k === "rail";
    add({ name, kind: station ? "station" : "place", detail: label, also: "", lon: at[0], lat: at[1], zoom: 17 });
  }

  return { entries };
}

/** 0 the whole name, 1 the name starts with the text, 2 a word of the name starts with the text, else -1. */
function scoreKey(key: string, q: string): number {
  if (key === q) return 0;
  if (key.startsWith(q)) return 1;
  if (q.length >= 3 && (` ${key}`.includes(` ${q}`))) return 2;
  return -1;
}

/**
 * Places for the text in the Map_Search_Field: nothing for an address (a house number first) or under two letters;
 * at most MAX_PLACE_SUGGESTIONS, the best match first, then Erased_Neighbourhoods, Landmarks, Neighbourhoods,
 * boroughs, parks, places and stations, then the shorter name. A match on another name (a Neighbourhood's present-day
 * name) is shown with it ("today: SoHo"); a station is suggested only for three letters or more.
 */
export function queryPlaces(index: PlaceIndex | null, text: string, max: number = MAX_PLACE_SUGGESTIONS): PlaceHit[] {
  if (!index || typeof text !== "string" || HOUSE_FIRST.test(text)) return [];
  const q = foldPlace(text);
  if (q.length < 2) return [];
  const hits: { hit: PlaceHit; score: number; rank: number }[] = [];
  for (const e of index.entries) {
    if (e.hit.kind === "station" && q.length < 3) continue;
    let best = -1;
    let via = 0;
    e.keys.forEach((k, i) => {
      const s = scoreKey(k, q);
      if (s >= 0 && (best < 0 || s < best)) {
        best = s;
        via = i;
      }
    });
    if (best < 0) continue;
    const also = e.today && e.keys[via] === e.today.key ? `today: ${e.today.name}` : "";
    hits.push({ hit: also ? { ...e.hit, also } : e.hit, score: best, rank: e.rank });
  }
  hits.sort((a, b) => a.score - b.score || a.rank - b.rank || a.hit.name.length - b.hit.name.length || (a.hit.name < b.hit.name ? -1 : a.hit.name > b.hit.name ? 1 : 0));
  // One station per name (several lines stop at "Times Square").
  const out: PlaceHit[] = [];
  const names = new Set<string>();
  for (const { hit } of hits) {
    const k = `${hit.kind === "station" ? "s" : "p"}:${hit.name}`;
    if (names.has(k)) continue;
    names.add(k);
    out.push(hit);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The place an Enter goes to when no Suggestion is chosen (Req 68.4): the first hit when the text is the whole name
 * (or another name) of an Erased_Neighbourhood, a Landmark, a Neighbourhood, a borough or a park. Never a station or a
 * place (street names like "Broadway" are stations too), and never for an address.
 */
export function placeForEnter(index: PlaceIndex | null, text: string): PlaceHit | null {
  if (!index) return null;
  const q = foldPlace(text);
  if (q.length < 2 || HOUSE_FIRST.test(text)) return null;
  for (const e of [...index.entries].sort((a, b) => a.rank - b.rank)) {
    if (e.hit.kind === "station" || e.hit.kind === "place") continue;
    if (e.keys.includes(q)) return e.hit;
  }
  return null;
}
