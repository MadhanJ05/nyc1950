// Hero_Image geometry (nyc-map Req 29.1, 29.3, 29.4; design section 3 "Hero_Builder").
//
// Pure: no I/O, no DOM and no sharp, so the Hero_Builder, MapBackdrop and the alignment arithmetic share it.
//
// Each Hero_Image is the Home_Camera's first frame at its reference Viewport (390 × 844 or 1440 × 900), drawn at a
// higher pixel density: 1600 × 1000 is the 1440 × 900 frame at 10/9 px per CSS px, and 780 × 1688 is the 390 × 844
// frame at 2 px per CSS px. The Home_Camera centre therefore sits where the live map draws it, at the centre of the
// padded visible area (right of the 424 px Panel, or between the search band and the `peek` sheet), not at the image
// centre. `object-position` at `centreFraction` keeps that point under the same fraction of the viewport.

import {
  centrePx,
  fromWorld,
  HOME_CAMERA,
  homePadding,
  project,
  toWorld,
  viewportClass,
  VIEWPORTS,
  worldPx,
  type Camera,
  type Viewport,
  type ViewportClass,
} from "./camera";

export type HeroFormat = "avif" | "webp";

export interface HeroImageSpec {
  viewport: ViewportClass;
  width: number;
  height: number;
  /** Byte caps per format (Req 29.1); KB taken as 1,024 bytes. */
  maxBytes: Readonly<Record<HeroFormat, number>>;
}

export const HERO_IMAGES: Readonly<Record<ViewportClass, HeroImageSpec>> = {
  desktop: { viewport: "desktop", width: 1600, height: 1000, maxBytes: { avif: 70 * 1024, webp: 110 * 1024 } },
  mobile: { viewport: "mobile", width: 780, height: 1688, maxBytes: { avif: 45 * 1024, webp: 70 * 1024 } },
};

/** The public path of a Hero_Image file. */
export const heroFileName = (c: ViewportClass, f: HeroFormat): string => `hero-${c}.${f}`;
export const HERO_PUBLIC_DIR = "/map-hero";

/** Image px per CSS px of the reference Viewport. Throws if the image and the Viewport differ in aspect ratio. */
export function heroScale(c: ViewportClass): number {
  const spec = HERO_IMAGES[c];
  const v = VIEWPORTS[c];
  const kx = spec.width / v.width;
  const ky = spec.height / v.height;
  if (Math.abs(kx - ky) > 1e-9) throw new RangeError(`hero: ${c} image and Viewport aspect ratios differ`);
  return kx;
}

/** The camera whose first frame the Hero_Image shows. */
export const heroCamera = (c: ViewportClass): Camera => HOME_CAMERA[c];

/** The Home_Camera centre in Hero_Image px. */
export function heroCentrePx(c: ViewportClass): [number, number] {
  const v = VIEWPORTS[c];
  const cam = heroCamera(c);
  const [x, y] = project(cam, v, homePadding(v), [cam.lon, cam.lat]);
  const k = heroScale(c);
  return [x * k, y * k];
}

/** The Home_Camera centre as a fraction of the image width and height (the `object-position` of Req 29.3). */
export function heroCentreFraction(c: ViewportClass): [number, number] {
  const [x, y] = heroCentrePx(c);
  return [x / HERO_IMAGES[c].width, y / HERO_IMAGES[c].height];
}

/**
 * The live map's first camera on Map_Home at viewport `v`, placed with `homePadding(v)`, so that every ground point is
 * drawn where MapBackdrop draws it in the Hero_Image (Req 29.4, Property 17).
 *
 * MapBackdrop shows the image with `object-fit: cover` (scale `max(vw / W, vh / H)` CSS px per image px) and
 * `object-position` at the Home_Camera centre fraction, which puts that centre at the same fraction of the viewport.
 * So the zoom grows by `log2(heroScale × cover scale)` and the camera centre is shifted so the Home_Camera centre lands
 * on that point. At the two reference Viewports the result is the Home_Camera itself.
 */
export function heroAlignedCamera(v: Viewport): Camera {
  const c = viewportClass(v);
  const spec = HERO_IMAGES[c];
  const home = heroCamera(c);
  const cover = Math.max(v.width / spec.width, v.height / spec.height);
  const zoom = home.zoom + Math.log2(heroScale(c) * cover);
  const [fx, fy] = heroCentreFraction(c);
  const [qx, qy] = centrePx(v, homePadding(v));
  const [hx, hy] = toWorld([home.lon, home.lat]);
  const s = worldPx(zoom);
  const [lon, lat] = fromWorld([hx - (fx * v.width - qx) / s, hy - (fy * v.height - qy) / s]);
  return { lon, lat, zoom };
}
