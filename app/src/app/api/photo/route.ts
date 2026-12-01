// GET /api/photo?bbl=<BBL>: the Photo_Route (nyc-map Req 62; design "Lot_Photo"). The work is in lib/photos/photoRoute.ts;
// this file binds it to `process.env` (read per request), the global fetch and the committed Lot_Index (traced into this
// route by next.config.ts). Only GET is exported, so Next.js answers HEAD through GET and 405 for other methods.
import { loadLotIndex } from "../../../lib/lot/loadLotIndex";
import { handlePhotoRequest } from "../../../lib/photos/photoRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The archive search (up to 8 s), the download (up to 15 s) and the resize.
export const maxDuration = 30;

let bbls: Promise<ReadonlySet<string>> | null = null;

/** The Lot_Index's BBLs, read once per instance; a failed read is forgotten so the next request tries again. */
function lotBbls(): Promise<ReadonlySet<string>> {
  if (!bbls) {
    const p = loadLotIndex().then((index) => new Set(Object.values(index).map((e) => e.bbl)) as ReadonlySet<string>);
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
