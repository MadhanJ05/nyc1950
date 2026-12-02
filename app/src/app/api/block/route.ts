// GET /api/block?bbl=<BBL>[&t=<Photo_Token>]: the Block_Route (nyc-map task 30.3, Req 67.1; design section 28).
// Lists every lot's photo on a block. The work is in lib/photos/blockRoute.ts; this file binds it to `process.env`,
// the global fetch, the committed Lot_Index and the Landmark_Set server copy (traced by next.config.ts).
// Only GET is exported, so Next.js answers 405 for other methods.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadLotIndex } from "@/lib/lot/loadLotIndex";
import { handleBlockRequest } from "@/lib/photos/blockRoute";
import { landmarkPhotoBbls } from "@/lib/photos/landmarkPhotos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

let bbls: Promise<ReadonlySet<string>> | null = null;

function landmarkLots(): Promise<ReadonlySet<string>> {
  return readFile(path.join(process.cwd(), "data", "landmarks.json"), "utf8")
    .then((t) => landmarkPhotoBbls(JSON.parse(t)))
    .catch(() => new Set<string>());
}

function lotBbls(): Promise<ReadonlySet<string>> {
  if (!bbls) {
    const p = Promise.all([loadLotIndex(), landmarkLots()]).then(
      ([index, landmarks]) =>
        new Set([...Object.values(index).map((e) => e.bbl), ...landmarks]) as ReadonlySet<string>,
    );
    bbls = p;
    p.catch(() => {
      if (bbls === p) bbls = null;
    });
  }
  return bbls;
}

export async function GET(req: Request): Promise<Response> {
  return handleBlockRequest(req, {
    env: process.env,
    fetch: (...a) => globalThis.fetch(...a),
    lotBbls,
    clock: Date.now,
  });
}
