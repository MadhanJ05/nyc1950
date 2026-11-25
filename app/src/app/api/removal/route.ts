// POST /api/removal: stores a removal or correction request (experience Req 21). Reads the environment and hands it
// to `bindRemoval`; see lib/removal/bind.ts for every combination. Only POST is exported, so other methods get 405.
import { bindRemoval } from "../../../lib/removal/bind";
import { handleRemoval } from "../../../lib/removal/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return handleRemoval(req, bindRemoval(process.env));
}
