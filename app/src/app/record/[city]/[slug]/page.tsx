import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SearchApp } from "@/components/SearchApp/SearchApp";
import { Shell } from "@/components/Shell/Shell";
import { assetVersions } from "@/lib/content/assetVersions";
import type { CoveredCity } from "@/lib/reader/types";
import { decodeSlug } from "@/lib/ui/recordUrl";

// A Record_URL: /record/<city>/<slug of the address as submitted> (Req 5.9, 5.10, 17.1). It holds the city and the
// address only, no Lookup_Id and no person value. The page is dynamic (Shell asks the server about Fixture_Mode).
// The server renders the `h1` and the reserved household area in the first HTML; the client starts the Search.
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
  return (
    <Shell surface="paper">
      <SearchApp mode="record" versions={versions} initial={{ city, address }} />
    </Shell>
  );
}
