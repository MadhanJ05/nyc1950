// GET /api/reader/page/:ed/:file?size=thumb|preview|full&g=&s=: the Page_Image (experience Req 12). No model call.
// A Withheld_Page answers 410 for every size with no S3 request. Only the names Next.js allows are exported.
import { assetVersions } from "../../../../../../lib/content/assetVersions";
import { bindReader } from "../../../../../../lib/reader/bind";
import { handlePageImage, readerUnavailableResponse } from "../../../../../../lib/reader/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request, ctx: { params: Promise<{ ed: string; file: string }> }): Promise<Response> {
  const bound = bindReader(process.env);
  if (!bound.ok) return readerUnavailableResponse();
  const { ed, file } = await ctx.params;
  const q = new URL(req.url).searchParams;
  return handlePageImage(req, bound.deps, { ed, file, size: q.get("size"), g: q.get("g"), s: q.get("s"), current: await assetVersions() });
}
