// GET /api/here?lat=<lat>&lon=<lon> or ?bbl=<BBL>: the Here_Route (nyc-map Req 43, 30.6, 30.9, 30.10). The work is in
// lib/here/hereRoute.ts and lib/here/here.ts; this file binds it to the committed Lot_Index (through
// lib/lot/loadLotIndex.ts) and the resolver's outline dataset, both traced into this route by next.config.ts. The
// HereData (Lot_Points, Reverse_Grid) is built on the first request and kept in module scope for the instance.
// Reads the environment per request and asks GeoSearch for a tap in another borough (task 27); no model call.
// Only GET is exported, so Next.js answers 405 for other methods (and HEAD through GET).
import { loadLotIndex } from "../../../lib/lot/loadLotIndex";
import { getDataset } from "../../../lib/resolver/dataset";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { HereExtras } from "../../../lib/here/here";
import { createHereDataLoader, handleHereRequest } from "../../../lib/here/hereRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The Map_Data server copies (task 9.3): the Vanished_Streets and the rename stretches, copied by copy-data.mjs to
// `<cwd>/data/` and traced for this route (next.config.ts). Missing files leave those answers empty.
async function loadHereExtras(): Promise<HereExtras> {
  const [v, r, l, b] = await Promise.all([
    readFile(path.join(process.cwd(), "data", "vanished_streets.json"), "utf8").then(JSON.parse).catch(() => ({ lines: [] })),
    readFile(path.join(process.cwd(), "data", "rename_extents.json"), "utf8").then(JSON.parse).catch(() => ({ entries: [] })),
    // The Landmark_Set server copy (task 9.3): Neighbourhood_1950 and Nearest_Landmark (Req 44.1).
    readFile(path.join(process.cwd(), "data", "landmarks.json"), "utf8").then(JSON.parse).catch(() => ({ landmarks: [], neighbourhoods: [] })),
    // The five boroughs (nyc-map task 25): the borough of a tap outside Manhattan. Missing: no `borough` in answers.
    readFile(path.join(process.cwd(), "data", "nyc_boroughs.json"), "utf8").then(JSON.parse).catch(() => null),
  ]);
  return {
    vanished: v.lines ?? [],
    renames: r.entries ?? [],
    landmarks: l.landmarks ?? [],
    neighbourhoods: l.neighbourhoods ?? [],
    ...(b && Array.isArray(b.boroughs) ? { boroughs: b.boroughs } : {}),
  };
}

const hereData = createHereDataLoader(loadLotIndex, () => getDataset(), loadHereExtras);

export async function GET(req: Request): Promise<Response> {
  // The environment (Fixture_Mode, the Photo_Token key) and the fetch of a tap in another borough (nyc-map task 27).
  return handleHereRequest(req, { data: hereData, env: process.env, fetch: (...a) => globalThis.fetch(...a) });
}
