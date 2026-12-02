// The Landmark_Photo lots (nyc-map task 28): the 1940 block and lot of each Landmark's hand-checked 1939–41 tax photo
// (data/ref/landmark_photos.json, carried as `photo` on the Landmark_Set server copy by pipeline/build_landmarks.py).
// Many are lots that no longer exist (the Capitol Theatre's, the Hotel Astor's), so they are not in the Lot_Index; the
// Photo_Route looks these up too, and nothing else that is not a lot. Pure: the parsed server copy in, BBLs out.

import { PHOTO_BBL_RE } from "./archive";

/** The `photo` BBLs of the Landmark_Set server copy (`{ landmarks: [{ photo }] }`); anything malformed is skipped. */
export function landmarkPhotoBbls(server: unknown): ReadonlySet<string> {
  const out = new Set<string>();
  const list = (server as { landmarks?: unknown } | null)?.landmarks;
  if (!Array.isArray(list)) return out;
  for (const l of list) {
    const photo = (l as { photo?: unknown } | null)?.photo;
    if (typeof photo === "string" && PHOTO_BBL_RE.test(photo)) out.add(photo);
  }
  return out;
}
