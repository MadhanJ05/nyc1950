// The Share_Card of a Record_URL: 1200 x 630 PNG (experience Req 17.2 to 17.7, design section 12).
// The environment is read here only to pass it to the bindings; the card is built in lib/images.
import { bindShareDeps } from "@/lib/images/shareDeps";
import { renderShareCard } from "@/lib/images/shareCardResponse";
import type { CoveredCity } from "@/lib/reader/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const alt = "Who lived here in 1950? The Previous Occupants";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const isCity = (c: string): c is CoveredCity => c === "manhattan" || c === "boston";

export default async function Image({ params }: { params: Promise<{ city: string; slug: string }> }) {
  const { city, slug } = await params;
  if (!isCity(city)) return new Response(null, { status: 404 });
  return renderShareCard(city, slug, bindShareDeps(process.env));
}
