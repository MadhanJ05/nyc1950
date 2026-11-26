import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MapRecord } from "@/components/map/MapRecord";
import { RecordPanel } from "@/components/map/RecordPanel";
import { SearchApp } from "@/components/SearchApp/SearchApp";
import { assetVersions } from "@/lib/content/assetVersions";
import { cachedRecord } from "@/lib/record/cachedRecord";
import { bindCachedRecordDeps } from "@/lib/record/cachedRecordDeps";
import { decodeSlug } from "@/lib/ui/recordUrl";
import { addressPhrase } from "@/lib/ui/summary";

// A Manhattan Record_URL as a Map_Record (nyc-map task 11.1; Req 23): /record/manhattan/<slug>, matched before the
// dynamic Boston `/record/[city]/[slug]` page. The (map) layout keeps the map; this page fills the Panel. When the
// caches alone can answer, the server renders the Record_Panel (no resolve, lookup, scan or read on hydrate) and the
// map opens on the record's Landing_Camera with its overlay and Pin, with no Flight; otherwise the Search runs as on
// Map_Home. The Record_URL format, metadata and Share_Card are unchanged (Req 23.4).

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const title = `Who lived at ${decodeSlug(slug)} in 1950?`;
  return {
    title,
    openGraph: { title, type: "website", siteName: "The Previous Occupants" },
    twitter: { card: "summary_large_image", title },
  };
}

export default async function MapRecordPage({ params }: { params: Params }) {
  const { slug } = await params;
  const address = decodeSlug(slug);
  if (address.trim() === "") notFound();
  const versions = await assetVersions();
  const deps = bindCachedRecordDeps(process.env);
  const cached = deps === null ? null : await cachedRecord("manhattan", address, deps);
  if (cached !== null) {
    return (
      <>
        <RecordPanel rendering="server" address={address} city="manhattan" result={cached.result} resolve={cached.resolve} notices={[]} service={null} versions={versions} />
        <MapRecord address={address} resolve={cached.resolve} outcome={cached.result.outcome} />
      </>
    );
  }
  return (
    <SearchApp mode="home" versions={versions} autoStart={{ address, city: "Manhattan" }}>
      <section aria-labelledby="record-heading" data-map-record-pending="">
        <p className="label">APRIL 1950</p>
        <h1 id="record-heading">{addressPhrase(address)}</h1>
      </section>
    </SearchApp>
  );
}
