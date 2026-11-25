// POST /api/reader/lookup: starts or continues a page-reader lookup (page-reader task 9.2).
// Reads the environment (this is one of the five reader files that may) and hands it to `bindReader`, which binds
// the store, the model client, the cost guard and the S3 fetcher. See lib/reader/bind.ts for every env combination.
// No secret reaches a response body, a log line or an error message. Only the names Next.js allows are exported.
import { fixtureMode } from "../../../../lib/fixtures/mode";
import { scriptedReaderResponse } from "../../../../lib/fixtures/script";
import { bindReader } from "../../../../lib/reader/bind";
import { handleLookup, readerUnavailableResponse } from "../../../../lib/reader/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // a scan or read request keeps itself under 50 s (design section 1)

export async function POST(req: Request): Promise<Response> {
  // Fixture_Mode only: a scenario with a `script` answers with its fixed steps (experience Req 24.6).
  if (fixtureMode(process.env) === "on") {
    const scripted = await scriptedReaderResponse("lookup", req);
    if (scripted !== null) return scripted;
  }
  const bound = bindReader(process.env);
  return bound.ok ? handleLookup(req, bound.deps) : readerUnavailableResponse();
}
