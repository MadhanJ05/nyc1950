// GET /api/photo?bbl=<BBL>: the Photo_Route (nyc-map Req 62; design "Lot_Photo"). The work is in lib/photos/photoRoute.ts;
// this file binds it to `process.env` (read per request), the global fetch, the committed Lot_Index and the Landmark_Set
// server copy (both traced into this route by next.config.ts). Only GET is exported, so Next.js answers HEAD through GET and 405 for other methods.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadLotIndex } from "../../../lib/lot/loadLotIndex";
import { landmarkPhotoBbls } from "../../../lib/photos/landmarkPhotos";
import { handlePhotoRequest } from "../../../lib/photos/photoRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The archive search (up to 8 s), the download (up to 15 s) and the resize.
export const maxDuration = 30;

let bbls: Promise<ReadonlySet<string>> | null = null;

/** The Landmark_Photo lots (task 28); an unreadable server copy only leaves them out. */
function landmarkLots(): Promise<ReadonlySet<string>> {
  return readFile(path.join(process.cwd(), "data", "landmarks.json"), "utf8")
    .then((t) => landmarkPhotoBbls(JSON.parse(t)))
    .catch(() => new Set<string>());
}

/**
 * The lots that may be looked up: the Lot_Index's BBLs and the Landmark_Photo lots, read once per instance; a failed
 * Lot_Index read is forgotten so the next request tries again.
 */
function lotBbls(): Promise<ReadonlySet<string>> {
  if (!bbls) {
    const p = Promise.all([loadLotIndex(), landmarkLots()]).then(
      ([index, landmarks]) => new Set([...Object.values(index).map((e) => e.bbl), ...landmarks]) as ReadonlySet<string>,
    );
    bbls = p;
    p.catch(() => {
      if (bbls === p) bbls = null;
    });
  }
  return bbls;
}

export async function GET(req: Request): Promise<Response> {
  return handlePhotoRequest(req, { env: process.env, fetch: (...a) => globalThis.fetch(...a), lotBbls });
}
