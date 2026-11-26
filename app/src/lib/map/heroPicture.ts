// The Hero_Image `<picture>` description (nyc-map Req 29.3, design section 4).
//
// Pure and serialisable: MapShell (a server component) builds it once and hands it to the MapBackdrop, so the hero
// geometry in hero.ts and camera.ts never ships in client JavaScript. AVIF before WebP; desktop at 900 px and wider.

import { DESKTOP_MIN_WIDTH, type ViewportClass } from "./camera";
import { HERO_IMAGES, HERO_PUBLIC_DIR, heroCentreFraction, heroFileName, type HeroFormat } from "./hero";

/** The media condition of the desktop sources: the Panel column starts at this width (design section 4). */
export const HERO_DESKTOP_MEDIA = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;

export interface HeroSource {
  media?: string;
  type: `image/${HeroFormat}`;
  srcSet: string;
  width: number;
  height: number;
}

export interface HeroPicture {
  /** In `<picture>` order: desktop AVIF, desktop WebP, mobile AVIF. */
  sources: HeroSource[];
  /** The fallback `<img>`: the mobile WebP. */
  img: { src: string; width: number; height: number };
  /** CSS `object-position` per Viewport class: the Home_Camera centre as a fraction of the image (Req 29.3). */
  position: Readonly<Record<ViewportClass, string>>;
}

const path = (c: ViewportClass, f: HeroFormat) => `${HERO_PUBLIC_DIR}/${heroFileName(c, f)}`;
const pct = (f: number) => `${Number((f * 100).toFixed(2))}%`;

/** `object-position` that keeps the Home_Camera centre under the same fraction of the viewport as of the image. */
export function heroObjectPosition(c: ViewportClass): string {
  const [x, y] = heroCentreFraction(c);
  return `${pct(x)} ${pct(y)}`;
}

export function heroPicture(): HeroPicture {
  const d = HERO_IMAGES.desktop;
  const m = HERO_IMAGES.mobile;
  return {
    sources: [
      { media: HERO_DESKTOP_MEDIA, type: "image/avif", srcSet: path("desktop", "avif"), width: d.width, height: d.height },
      { media: HERO_DESKTOP_MEDIA, type: "image/webp", srcSet: path("desktop", "webp"), width: d.width, height: d.height },
      { type: "image/avif", srcSet: path("mobile", "avif"), width: m.width, height: m.height },
    ],
    img: { src: path("mobile", "webp"), width: m.width, height: m.height },
    position: { desktop: heroObjectPosition("desktop"), mobile: heroObjectPosition("mobile") },
  };
}
