// GET /api/reader/strip/:ed/:file?g=&s=: the Strip_Image of one page for the reels (experience Req 7). No model call.
// A Withheld_Page answers 410 with no S3 request. Only the names Next.js allows are exported.
import { assetVersions } from "../../../../../../lib/content/assetVersions";
import { bindReader } from "../../../../../../lib/reader/bind";
import { handleStrip, readerUnavailableResponse } from "../../../../../../lib/reader/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request, ctx: { params: Promise<{ ed: string; file: string }> }): Promise<Response> {
  const bound = bindReader(process.env);
  if (!bound.ok) return readerUnavailableResponse();
  const { ed, file } = await ctx.params;
  const q = new URL(req.url).searchParams;
  return handleStrip(req, bound.deps, { ed, file, g: q.get("g"), s: q.get("s"), current: await assetVersions() });
}
