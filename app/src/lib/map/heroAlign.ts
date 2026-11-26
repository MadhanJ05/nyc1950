// The hero alignment arithmetic (nyc-map task 17.1; Req 29.4, Property 17). Pure.
//
// Where a ground point is drawn on Map_Home, in CSS px of viewport `v`:
// - `heroScreenPx`: in the Hero_Image as MapBackdrop shows it, `object-fit: cover` (scale `max(vw / W, vh / H)` CSS px
//   per image px) with `object-position` at the Home_Camera centre fraction (heroPicture.ts), so the image's point at
//   fraction f of its size sits at fraction f of the viewport;
// - `liveScreenPx`: in the live map at its first camera, `heroAlignedCamera(v)`, with `homePadding(v)`.
// The swap from the one to the other moves no ground point by more than 2 px.

import { homePadding, project, viewportClass, VIEWPORTS, type LonLat, type Viewport } from "./camera";
import { heroAlignedCamera, heroCamera, heroCentreFraction, heroScale, HERO_IMAGES } from "./hero";

export function heroScreenPx(v: Viewport, p: LonLat): [number, number] {
  const c = viewportClass(v);
  const spec = HERO_IMAGES[c];
  const ref = VIEWPORTS[c];
  const k = heroScale(c);
  const [rx, ry] = project(heroCamera(c), ref, homePadding(ref), p);
  const [ix, iy] = [rx * k, ry * k]; // image px
  const s = Math.max(v.width / spec.width, v.height / spec.height);
  const [fx, fy] = heroCentreFraction(c);
  return [(v.width - spec.width * s) * fx + ix * s, (v.height - spec.height * s) * fy + iy * s];
}

export function liveScreenPx(v: Viewport, p: LonLat): [number, number] {
  return project(heroAlignedCamera(v), v, homePadding(v), p);
}

/** The larger of the x and y distances, in CSS px, between the two drawings of `p`. */
export function heroOffsetPx(v: Viewport, p: LonLat): number {
  const [a, b] = [heroScreenPx(v, p), liveScreenPx(v, p)];
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}
