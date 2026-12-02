// GET /api/photo/thumb?io=<IO_uuid>&t=<Thumb_Token>: the Thumb_Route (nyc-map task 30.1, Req 67.3).
// Downloads and serves the portal's 150×150 thumbnail unchanged.
import { type NextRequest } from "next/server";
import { upstashCredentials } from "@/lib/resolver/cache/upstash";
import { Gate, MAX_IN_FLIGHT, MAX_WAITING } from "@/lib/photos/photoRoute";
import { MemoryPhotoStore, UpstashPhotoStore, type PhotoStore } from "@/lib/photos/store";
import { handleThumbRequest } from "@/lib/photos/thumbRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const gate = new Gate(MAX_IN_FLIGHT, MAX_WAITING);
let store: PhotoStore | null = null;

function storeFor(env: NodeJS.ProcessEnv): PhotoStore {
  if (store) return store;
  const creds = upstashCredentials(env);
  if (!creds) {
    store = new MemoryPhotoStore();
    return store;
  }
  store = new UpstashPhotoStore(creds.url, creds.token, {
    fetch: (...a) => globalThis.fetch(...a),
    fallback: new MemoryPhotoStore(),
  });
  return store;
}

export async function GET(req: NextRequest): Promise<Response> {
  return handleThumbRequest(req, {
    env: process.env,
    fetch: globalThis.fetch,
    store: storeFor(process.env),
    gate,
    clock: Date.now,
    fixtureRoot: process.cwd(),
  });
}
