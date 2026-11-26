// The Share_Card of a Record_URL: 1200 x 630 PNG (experience Req 17.2 to 17.7, design section 12).
// The environment is read here only to pass it to the bindings; the card is built in lib/images.
import { bindShareDeps } from "@/lib/images/shareDeps";
import { renderShareCard } from "@/lib/images/shareCardResponse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const alt = "Who lived here in 1950? The Previous Occupants";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// The Share_Card of a Manhattan Map_Record (nyc-map task 11.1): the same card as the Record_Page's (Req 23.4).
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return renderShareCard("manhattan", slug, bindShareDeps(process.env));
}
