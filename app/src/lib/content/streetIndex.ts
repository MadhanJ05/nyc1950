// The Street_Index of an Exhibition_Page (requirements 18.4 to 18.8): the streets named in the Boundary_Text Sides of the
// neighborhood's Showcase_EDs and, under each, the house numbers found in cached Page_Scans, each linked to its
// Record_URL. It reads the Reader_Cache only: no model call, no person and no name. Pure given its inputs.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { bindReader, type ReaderEnv } from "@/lib/reader/bind";
import type { ReaderCache } from "@/lib/reader/cache";
import { interpretPages, streetMatch, type AliasIndex, type PageSlot } from "@/lib/reader/match";
import type { PageIndex } from "@/lib/reader/pageIndex";
import type { KnownStreetsLoader } from "@/lib/reader/streetNames";
import type { CoveredCity } from "@/lib/reader/types";
import { getDataset, streetKeyString } from "@/lib/resolver/dataset";
import { recordUrl } from "@/lib/ui/recordUrl";
import { HOOD_INFO, type Hood } from "./exhibition";

export interface ShowcaseEd {
  ed: string;
  /** The 1950 Boundary_Text as the NARA description gives it. */
  boundary: string;
  /** The Sides of the ED's Boundary_Text. */
  sides: string[];
}

export interface StreetIndex {
  city: CoveredCity;
  districts: ShowcaseEd[];
  /** Alphabetical. `houses` is empty for a street with no cached number. */
  streets: { street: string; houses: { house: string; href: string }[] }[];
  /** True when at least one Page_Scan of the neighborhood's EDs is in the cache. */
  anyCached: boolean;
}

export interface StreetIndexInput {
  city: CoveredCity;
  districts: readonly ShowcaseEd[];
  pageIndex: PageIndex | null;
  cache: Pick<ReaderCache, "getScans"> | null;
  aliases: AliasIndex;
  knownStreets?: KnownStreetsLoader;
}

/** The statement of Req 18.6, shown while no Page_Scan of the neighborhood is cached. */
export const UNREAD_STATEMENT = "The pages of these districts haven't been read yet. You can still search any address on these streets.";

const houseOrder = (a: string, b: string): number => {
  const na = parseInt(a, 10);
  const nb = parseInt(b, 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.localeCompare(b, "en", { numeric: true });
};

export async function buildStreetIndex(input: StreetIndexInput): Promise<StreetIndex> {
  const { city, districts, pageIndex, cache, aliases } = input;

  // Streets: the union of the Sides, one entry per Street_Key, in the first spelling met.
  const byKey = new Map<string, string>();
  for (const d of districts) {
    for (const side of d.sides) {
      const key = streetKeyString(side) ?? side.trim().toLowerCase();
      if (key !== "" && !byKey.has(key)) byKey.set(key, side.trim());
    }
  }
  const streets = [...byKey.values()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

  // Written houses by distinct Effective_Street text, so that each street text is matched once.
  const housesByText = new Map<string, Set<string>>();
  let anyCached = false;
  if (pageIndex !== null && cache !== null) {
    for (const d of districts) {
      const pages = pageIndex.pages(city, d.ed);
      if (pages.length === 0) continue;
      const scans = await cache.getScans(pages.map((p) => ({ ed: p.ed, file: p.file })));
      const slots: PageSlot[] = pages.map((p, i) => {
        const scan = scans[i];
        return scan ? { state: "scanned", file: p.file, image_index: p.image_index, scan } : { state: "unscanned", file: p.file, image_index: p.image_index };
      });
      if (!slots.some((s) => s.state === "scanned")) continue;
      anyCached = true;
      let known = null;
      try {
        known = input.knownStreets ? await input.knownStreets(city, d.ed) : null;
      } catch {
        known = null;
      }
      for (const page of interpretPages(slots, { city, aliases, known })) {
        for (const line of page.lines) {
          const house = line.house.trim();
          const text = line.street.trim();
          if (!line.written || house === "" || text === "") continue;
          let set = housesByText.get(text);
          if (set === undefined) housesByText.set(text, (set = new Set()));
          set.add(house);
        }
      }
    }
  }

  return {
    city,
    districts: [...districts],
    anyCached,
    streets: streets.map((street) => {
      const found = new Set<string>();
      for (const [text, houses] of housesByText) {
        if (streetMatch(text, street, city, aliases)) for (const h of houses) found.add(h);
      }
      return { street, houses: [...found].sort(houseOrder).map((house) => ({ house, href: recordUrl(city, `${house} ${street}`) })) };
    }),
  };
}

// ---------- the runtime binding (the page) ----------

interface ShowcaseFile {
  eds?: { ed?: unknown; city?: unknown; description?: unknown; showcase?: unknown }[];
}

/**
 * The Street_Index of a neighborhood from the committed data and the Reader_Cache. Any failure to reach the data or the
 * cache gives an index with no cached page, which the page words as "not read yet"; it never throws and never asks the
 * model for anything.
 */
export async function loadStreetIndex(
  hood: Hood,
  env: ReaderEnv,
  dir = path.join(process.cwd(), "data"),
): Promise<StreetIndex> {
  const info = HOOD_INFO[hood];
  let districts: ShowcaseEd[] = [];
  try {
    const file = JSON.parse(await readFile(path.join(dir, "showcases.json"), "utf8")) as ShowcaseFile;
    const eds = (file.eds ?? []).filter((e) => e.showcase === info.showcase && e.city === info.city && typeof e.ed === "string");
    const outlines = (await getDataset({ dataRoot: dir })).cities[info.city].byEd;
    districts = eds.map((e) => ({
      ed: e.ed as string,
      boundary: typeof e.description === "string" ? e.description : "",
      sides: [...(outlines.get(e.ed as string)?.sides ?? [])],
    }));
    districts.sort((a, b) => a.ed.localeCompare(b.ed, "en", { numeric: true }));
  } catch {
    /* an empty list: the page shows the fixed statement with no districts */
  }
  const bound = bindReader(env);
  if (!bound.ok) return buildStreetIndex({ city: info.city, districts, pageIndex: null, cache: null, aliases: { manhattan: [], boston: [] } });
  const { deps } = bound;
  try {
    const [pageIndex, aliases] = await Promise.all([deps.pageIndex(), deps.aliases()]);
    return await buildStreetIndex({ city: info.city, districts, pageIndex, cache: deps.cache, aliases, knownStreets: deps.knownStreets });
  } catch {
    return buildStreetIndex({ city: info.city, districts, pageIndex: null, cache: null, aliases: { manhattan: [], boston: [] } });
  }
}
