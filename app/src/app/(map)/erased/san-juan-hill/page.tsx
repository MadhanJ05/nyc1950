import type { Metadata } from "next";
import { ExhibitionView } from "@/components/Exhibition/Exhibition";
import { MapExhibition } from "@/components/map/MapExhibition";
import { HOOD_INFO, loadExhibition } from "@/lib/content/exhibition";
import { loadStreetIndex } from "@/lib/content/streetIndex";
import path from "node:path";
import { getDataset } from "@/lib/resolver/dataset";
import styles from "./page.module.css";

// San Juan Hill as the Map_Exhibition (nyc-map task 15.1; Req 24): the Exhibition_Text, footnotes, further reading and
// Street_Index in the Panel, the map framed on the 20 Showcase_EDs (31-323 to 31-345) with their overlays and the
// Divider at 50, so 1951 and today sit side by side. Built at deploy time and rebuilt hourly, as before; it reads the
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
  return (
    <div className={styles.exhibition} data-map-exhibition="">
      <ExhibitionView exhibition={exhibition} index={index} />
      <MapExhibition districts={districts} />
    </div>
  );
}
