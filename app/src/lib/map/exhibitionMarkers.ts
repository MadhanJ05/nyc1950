/**
 * The Exhibition_Markers of the Map_Exhibition (nyc-map task 15.2; Req 24.5, 24.6, 27.8). Pure: a Street_Index and the
 * positions found for its entries in, the markers out, in Street_Index order (streets as listed, houses as listed), so
 * the keyboard order on the map is the Panel's. An entry with no position has no marker; a Street_Index with no house
 * (no cached Page_Scan for the Showcase_EDs) has none at all.
 */
export interface ExhibitionMarker {
  house: string;
  /** The street as the Street_Index shows it. */
  street: string;
  /** The entry's Record_URL. */
  href: string;
  lon: number;
  lat: number;
}

export interface MarkerIndex {
  streets: { street: string; display: string; houses: { house: string; href: string }[] }[];
}

/** The key a position is stored under: "<house> <street>" with the Street_Index's own street text. */
export const markerKey = (house: string, street: string): string => `${house} ${street}`;

/** The accessible name of a marker link (Req 27.8). */
export const markerName = (m: Pick<ExhibitionMarker, "house" | "street">): string => `${m.house} ${m.street}, record`;

export function exhibitionMarkers(index: MarkerIndex, positions: ReadonlyMap<string, readonly [number, number]>): ExhibitionMarker[] {
  const out: ExhibitionMarker[] = [];
  for (const s of index.streets) {
    for (const h of s.houses) {
      const p = positions.get(markerKey(h.house, s.street));
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      out.push({ house: h.house, street: s.display, href: h.href, lon: p[0], lat: p[1] });
    }
  }
  return out;
}
