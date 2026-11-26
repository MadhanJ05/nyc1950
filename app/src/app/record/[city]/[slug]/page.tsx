import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RecordView } from "@/components/RecordView/RecordView";
import { RecordSearchApp } from "@/components/SearchApp/RecordSearchApp";
import { Shell } from "@/components/Shell/Shell";
import { assetVersions } from "@/lib/content/assetVersions";
import type { CoveredCity } from "@/lib/reader/types";
import { cachedRecord } from "@/lib/record/cachedRecord";
import { bindCachedRecordDeps } from "@/lib/record/cachedRecordDeps";
import { decodeSlug } from "@/lib/ui/recordUrl";

// A Record_URL: /record/<city>/<slug of the address as submitted> (Req 5.9, 5.10, 17.1). It holds the city and the
// address only, no Lookup_Id and no person value. The page is dynamic (Shell asks the server about Fixture_Mode).
// When the caches alone can answer (one district, every scan and reading cached, found), the server renders the final
// record (Req 33, `rendering="server"`); otherwise it renders the `h1` and the reserved household area and the client
// starts the Search, exactly as before (Req 33.6).
// Open Graph and Twitter metadata: `generateMetadata` below; the image is `opengraph-image.tsx` (task 8.1).

type Params = Promise<{ city: string; slug: string }>;

const isCity = (c: string): c is CoveredCity => c === "manhattan" || c === "boston";

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { city, slug } = await params;
  if (!isCity(city)) return {};
  // The title of Req 17.2. Next adds the og:image and twitter:image tags from `opengraph-image.tsx` (the Share_Card).
  const title = `Who lived at ${decodeSlug(slug)} in 1950?`;
  return {
    title,
    openGraph: { title, type: "website", siteName: "The Previous Occupants" },
    twitter: { card: "summary_large_image", title },
  };
}

export default async function RecordPage({ params }: { params: Params }) {
  const { city, slug } = await params;
  if (!isCity(city)) notFound();
  const address = decodeSlug(slug);
  if (address.trim() === "") notFound();
  const versions = await assetVersions();
  const deps = bindCachedRecordDeps(process.env);
  const cached = deps === null ? null : await cachedRecord(city, address, deps);
  return (
    <Shell surface="paper">
      {cached !== null ? (
        <RecordView
          rendering="server"
          address={address}
          city={city}
          result={cached.result}
          resolve={cached.resolve}
          notices={[]}
          service={null}
          versions={versions}
        />
      ) : (
        <RecordSearchApp versions={versions} initial={{ city, address }} />
      )}
    </Shell>
  );
}
