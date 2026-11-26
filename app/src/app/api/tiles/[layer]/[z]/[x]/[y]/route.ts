// GET|HEAD /api/tiles/:layer/:z/:x/:y?v=<Tone_Version>: the Tile_Proxy (nyc-map Req 8 to 11; design section 2).
// The work is in lib/tiles/proxy.ts; this file binds it to `process.env` (read per request) and the global fetch.
// Only the names Next.js allows are exported. Every other method answers 405.
import { handleTileRequest, tileMethodNotAllowed, type TileRouteParams } from "../../../../../../../lib/tiles/proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

type Ctx = { params: Promise<TileRouteParams> };

async function serve(req: Request, ctx: Ctx): Promise<Response> {
  const params = await ctx.params;
  return handleTileRequest(req, params, { env: process.env, fetch: (...a) => globalThis.fetch(...a) });
}

export const GET = serve;
export const HEAD = serve;

const notAllowed = (): Response => tileMethodNotAllowed();
export const POST = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = notAllowed;
