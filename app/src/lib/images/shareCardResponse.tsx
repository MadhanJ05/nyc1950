// Builds the Share_Card response of a Record_URL (experience design section 12). The route file is a thin wrapper.
// No model call, no Lookup, no geocoding request (Req 17.6); `Cache-Control: public, max-age=86400` (Req 17.7).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import type { ShareCrop, ShareCropDeps } from "./shareCard";
import { shareCrop } from "./shareCard";
import { CARD_SIZE, FONT_NAME, ShareCardView, cardDisplayTitle, plateCaption, type CardCrop } from "./shareCardView";
import { decodeSlug } from "../ui/recordUrl";
import type { CoveredCity } from "../reader/types";

export const SHARE_CARD_CACHE_CONTROL = "public, max-age=86400";
export const FONT_FILE = ["src", "assets", "fonts", "InstrumentSerif-Regular.ttf"] as const;

let font: Promise<Buffer> | null = null;
/** The Display_Font, read from the repository (OFL, committed beside its licence); never requested from a font service. */
function displayFont(): Promise<Buffer> {
  if (font === null) {
    const read = readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), ...FONT_FILE));
    font = read;
    read.catch(() => {
      if (font === read) font = null;
    });
  }
  return font;
}

const toCard = (c: ShareCrop): CardCrop => ({
  src: `data:image/jpeg;base64,${Buffer.from(c.jpeg).toString("base64")}`,
  width: c.width,
  height: c.height,
  caption: plateCaption(c.ed, c.firstLine, c.lastLine),
});

/** Renders the card for `city` and the slug of the address. `deps` null (no binding) gives the text-only card. */
export async function renderShareCard(city: CoveredCity, slug: string, deps: ShareCropDeps | null): Promise<Response> {
  const address = decodeSlug(slug);
  const crop = deps === null || address.trim() === "" ? null : await shareCrop(city, address, deps);
  return new ImageResponse(<ShareCardView title={cardDisplayTitle(address)} crop={crop === null ? null : toCard(crop)} />, {
    ...CARD_SIZE,
    fonts: [{ name: FONT_NAME, data: await displayFont(), style: "normal", weight: 400 }],
    headers: { "cache-control": SHARE_CARD_CACHE_CONTROL },
  });
}
