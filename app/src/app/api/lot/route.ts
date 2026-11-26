// GET /api/lot?house=<h>&street=<s>: the Lot_Route (nyc-map Req 20.1, 30.6). The work is in lib/lot/lotRoute.ts;
// this file binds it to the committed Lot_Index (through lib/lot/loadLotIndex.ts) and the Alias_Table, both traced
// into this route by next.config.ts. Reads no environment variable, makes no network request.
// Only GET is exported, so Next.js answers 405 for other methods (and HEAD through GET).
import { loadAliases } from "../../../lib/reader/aliases";
import { loadLotIndex } from "../../../lib/lot/loadLotIndex";
import { handleLotRequest } from "../../../lib/lot/lotRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return handleLotRequest(req, { lotIndex: loadLotIndex, aliases: loadAliases });
}
