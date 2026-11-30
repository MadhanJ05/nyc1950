import type { Metadata } from "next";
import { ExhibitionView } from "@/components/Exhibition/Exhibition";
import { MapExhibition } from "@/components/map/MapExhibition";
import { HOOD_INFO, loadExhibition } from "@/lib/content/exhibition";
import { exhibitionMarkersFor } from "@/lib/content/exhibitionPositions";
import { loadStreetIndex } from "@/lib/content/streetIndex";
import { fixtureGeocodeCache } from "@/lib/fixtures/resolve";
import { createBlockRuleLoader } from "@/lib/resolver/blockRule";
import { loadCoverageTable } from "@/lib/resolver/coverage";
import path from "node:path";
import { getDataset } from "@/lib/resolver/dataset";
import styles from "./page.module.css";

// San Juan Hill as the Map_Exhibition (nyc-map task 15.1; Req 24): the Exhibition_Text, footnotes, further reading and
// Street_Index in the Panel, the map framed on the 20 Showcase_EDs (31-323 to 31-345) with their overlays, over the
// 1951 aerial (no Compare_Slider since 30 Nov 2026, nyc-map task 22). Built at deploy time and rebuilt hourly, as before; it reads the
// cache only: no model call, no person on the map or in the Panel. The Boston West End keeps its own page.
export const revalidate = 3600;

export const metadata: Metadata = { title: `${HOOD_INFO["san-juan-hill"].heading} in 1950` };

export default async function SanJuanHillMap() {
  const [exhibition, index, dataset] = await Promise.all([
    loadExhibition("san-juan-hill"),
    loadStreetIndex("san-juan-hill", process.env),
    getDataset({ dataRoot: path.join(process.cwd(), "data") }),
  ]);
  // The Showcase_EDs of the Street_Index (data/showcases.json), drawn from the same outlines.
  const districts = index.districts.flatMap(({ ed }) => {
    const o = dataset.cities.manhattan.byEd.get(ed);
    return o ? [{ ed, sides: [...o.sides], geometry: o.geometry }] : [];
  });
  // Req 24.5, 24.6 (task 15.2): a marker for each Street_Index house with a position from the committed Geocode_Cache
  // or the offline Position_Estimate. With no cached Page_Scan there is no house, so no marker and no resolver call.
  const dataRoot = path.join(process.cwd(), "data");
  const markers = await exhibitionMarkersFor(index, {
    dataset: () => Promise.resolve(dataset),
    coverage: () => loadCoverageTable(),
    blockRule: createBlockRuleLoader({ dataRoot }),
    cache: fixtureGeocodeCache(),
  });
  return (
    <div className={styles.exhibition} data-map-exhibition="">
      <ExhibitionView exhibition={exhibition} index={index} />
      <MapExhibition districts={districts} markers={markers} />
    </div>
  );
}
