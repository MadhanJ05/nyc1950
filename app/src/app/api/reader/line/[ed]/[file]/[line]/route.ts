// GET /api/reader/line/:ed/:file/:line: the handwritten Line_Crop of one line (page-reader task 9.2).
// Reads the environment (one of the five reader files that may) and hands it to `bindReader`. Makes no model call.
// No secret reaches a response body, a log line or an error message. Only the names Next.js allows are exported.
import { bindReader } from "../../../../../../../lib/reader/bind";
import { handleLineCrop, readerUnavailableResponse } from "../../../../../../../lib/reader/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request, ctx: { params: Promise<{ ed: string; file: string; line: string }> }): Promise<Response> {
  const bound = bindReader(process.env);
  if (!bound.ok) return readerUnavailableResponse();
  const { ed, file, line } = await ctx.params;
  return handleLineCrop(req, bound.deps, { ed, file, line, g: new URL(req.url).searchParams.get("g") });
}
