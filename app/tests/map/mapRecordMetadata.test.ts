// The Map_Record keeps the Record_URL format, metadata and Share_Card of the Record_Page (nyc-map task 11.3; Req 23.4):
// the same `generateMetadata` result for a Manhattan slug, the same Share_Card exports and renderer, and the same URL.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/images/shareDeps", () => ({ bindShareDeps: () => ({ stub: true }) }));
const render = vi.fn(async (city: string, slug: string) => new Response(`${city}/${slug}`));
vi.mock("@/lib/images/shareCardResponse", () => ({ renderShareCard: (c: string, s: string) => render(c, s) }));

import * as mapRecord from "@/app/(map)/record/manhattan/[slug]/page";
import * as mapCard from "@/app/(map)/record/manhattan/[slug]/opengraph-image";
import * as recordPage from "@/app/record/[city]/[slug]/page";
import * as recordCard from "@/app/record/[city]/[slug]/opengraph-image";
import { decodeSlug, recordUrl } from "@/lib/ui/recordUrl";

const APP = join(__dirname, "..", "..");

describe("the Map_Record's Record_URL, metadata and Share_Card (Req 23.4)", () => {
  it.each(["74-E-7th-St", "331-E-6th-St", "200-W-63rd-St"])("has the Record_Page's metadata for %s", async (slug) => {
    const a = await mapRecord.generateMetadata({ params: Promise.resolve({ slug }) });
    const b = await recordPage.generateMetadata({ params: Promise.resolve({ city: "manhattan", slug }) });
    expect(a).toEqual(b);
    expect(a).toEqual({
      title: `Who lived at ${decodeSlug(slug)} in 1950?`,
      openGraph: { title: `Who lived at ${decodeSlug(slug)} in 1950?`, type: "website", siteName: "The Previous Occupants" },
      twitter: { card: "summary_large_image", title: `Who lived at ${decodeSlug(slug)} in 1950?` },
    });
  });

  it("has the same Share_Card: alt, size, type, runtime, and the same renderer for the Manhattan slug", async () => {
    for (const k of ["alt", "size", "contentType", "runtime", "dynamic", "maxDuration"] as const) expect(mapCard[k], k).toEqual(recordCard[k]);
    await mapCard.default({ params: Promise.resolve({ slug: "74-E-7th-St" }) });
    await recordCard.default({ params: Promise.resolve({ city: "manhattan", slug: "74-E-7th-St" }) });
    expect(render.mock.calls).toEqual([["manhattan", "74-E-7th-St"], ["manhattan", "74-E-7th-St"]]);
  });

  it("is served at the Record_URL /record/manhattan/<slug>, before the dynamic Boston route", () => {
    expect(recordUrl("manhattan", "74 E 7th St")).toBe("/record/manhattan/74-E-7th-St");
    expect(decodeSlug("74-E-7th-St")).toBe("74 E 7th St");
    expect(readFileSync(join(APP, "src", "app", "(map)", "record", "manhattan", "[slug]", "page.tsx"), "utf8")).toContain("export async function generateMetadata");
  });
});
