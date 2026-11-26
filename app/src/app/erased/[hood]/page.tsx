import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ExhibitionView } from "@/components/Exhibition/Exhibition";
import { Shell } from "@/components/Shell/Shell";
import { HOODS, HOOD_INFO, isHood, loadExhibition } from "@/lib/content/exhibition";
import { loadStreetIndex } from "@/lib/content/streetIndex";

// An Exhibition_Page (Req 18): /erased/west-end and /erased/san-juan-hill. Built at deploy time and rebuilt hourly, so
// pages read after the build show up in the Street_Index. It reads the cache only: no model call, no person.
export const revalidate = 3600;
export const dynamicParams = false;

type Params = Promise<{ hood: string }>;

// San Juan Hill is the Map_Exhibition in the (map) group (nyc-map task 15.1); only the Boston West End stays here.
export function generateStaticParams() {
  return HOODS.filter((hood) => hood !== "san-juan-hill").map((hood) => ({ hood }));
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { hood } = await params;
  return isHood(hood) ? { title: `${HOOD_INFO[hood].heading} in 1950` } : {};
}

export default async function ExhibitionPage({ params }: { params: Params }) {
  const { hood } = await params;
  if (!isHood(hood)) notFound();
  const [exhibition, index] = await Promise.all([loadExhibition(hood), loadStreetIndex(hood, process.env)]);
  return (
    <Shell surface="paper" current={hood} modeAt="build">
      <ExhibitionView exhibition={exhibition} index={index} />
    </Shell>
  );
}
