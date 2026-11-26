// GET /api/here?lat=<lat>&lon=<lon> or ?bbl=<BBL>: the Here_Route (nyc-map Req 43, 30.6, 30.9, 30.10). The work is in
// lib/here/hereRoute.ts and lib/here/here.ts; this file binds it to the committed Lot_Index (through
// lib/lot/loadLotIndex.ts) and the resolver's outline dataset, both traced into this route by next.config.ts. The
// HereData (Lot_Points, Reverse_Grid) is built on the first request and kept in module scope for the instance.
// Reads no environment variable, makes no network request and no model call.
// Only GET is exported, so Next.js answers 405 for other methods (and HEAD through GET).
import { loadLotIndex } from "../../../lib/lot/loadLotIndex";
import { getDataset } from "../../../lib/resolver/dataset";
import { createHereDataLoader, handleHereRequest } from "../../../lib/here/hereRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const hereData = createHereDataLoader(loadLotIndex, () => getDataset());

export async function GET(req: Request): Promise<Response> {
  return handleHereRequest(req, { data: hereData });
}
