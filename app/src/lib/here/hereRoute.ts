// Handler of the Here_Route, `GET /api/here?lat=<lat>&lon=<lon>` or `GET /api/here?bbl=<BBL>` (nyc-map Req 43.1,
// 43.3 to 43.7, 30.6, 30.9, 30.10; design section 16.3). `app/api/here/route.ts` binds it to the committed Lot_Index
// loader and the resolver dataset.
//
// - 200 the HereResponse; 404 `{"error":"not_found"}` for a BBL no Lot_Point has. Both cached a day by the browser
//   and the Vercel CDN (`s-maxage` plus `CDN-Cache-Control`).
// - 400 `{"error":"bad_request"}`, `no-store`, for any query `parseHereQuery` rejects, checked before data is loaded.
// - 503 `{"error":"unavailable"}`, `no-store`, when a data file is missing or unreadable.
//
// No network request, no model call, no environment variable. Logs one line per request through lib/here/log.ts.

import type { Dataset } from "../resolver/dataset";
import type { LotIndex } from "../lot/lotIndex";
import { answerHere, buildHereData, NO_EXTRAS, parseHereQuery, type HereData, type HereExtras } from "./here";
import { defaultHereLog, hereLogLine, type HereLogCode } from "./log";

/** Cache headers of every 200 and 404 answer (Req 43.6). */
export const HERE_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=86400, s-maxage=86400",
  "CDN-Cache-Control": "public, max-age=86400",
} as const;

const NO_STORE = { "Cache-Control": "no-store" } as const;
const NOSNIFF = { "X-Content-Type-Options": "nosniff" } as const;

export interface HereRouteDeps {
  /** The loaded Here_Route data; rejects when a data file is missing or unreadable. */
  data: () => Promise<HereData>;
  /** Log sink; receives the code and the JSON line. Defaults to defaultHereLog. */
  log?: (code: HereLogCode, line: string) => void;
  /** Clock in milliseconds; defaults to performance.now. */
  now?: () => number;
}

function json(body: object, status: number, cache: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...NOSNIFF, ...cache },
  });
}

/**
 * A loader that builds the HereData (Lot_Points, Reverse_Grid, BBL map) once per instance from the two loaders;
 * concurrent callers share one build. A failed build is forgotten, so the next request tries again.
 */
export function createHereDataLoader(
  lotIndex: () => Promise<LotIndex>,
  dataset: () => Promise<Dataset>,
  extras: () => Promise<HereExtras> = async () => NO_EXTRAS,
): () => Promise<HereData> {
  let pending: Promise<HereData> | null = null;
  return () => {
    if (pending) return pending;
    const attempt = (async () => {
      const [index, ds, ex] = await Promise.all([lotIndex(), dataset(), extras().catch(() => NO_EXTRAS)]);
      return buildHereData(index, ds.cities.manhattan, ex);
    })();
    pending = attempt;
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    return attempt;
  };
}

export async function handleHereRequest(req: Request, deps: HereRouteDeps): Promise<Response> {
  const now = deps.now ?? (() => performance.now());
  const log = deps.log ?? defaultHereLog;
  const emit = (code: HereLogCode, found?: boolean, ms?: number): void => log(code, hereLogLine(code, found, ms));
  const t0 = now();

  const q = parseHereQuery(new URL(req.url).searchParams);
  if ("error" in q) {
    emit("here_bad_request");
    return json({ error: "bad_request" }, 400, NO_STORE);
  }

  let data: HereData;
  try {
    data = await deps.data();
  } catch {
    emit("here_error");
    return json({ error: "unavailable" }, 503, NO_STORE);
  }

  const body = answerHere(data, q);
  if (body === null) {
    emit("here_not_found");
    return json({ error: "not_found" }, 404, HERE_CACHE_HEADERS);
  }
  emit("here_ok", body.lot !== null, now() - t0);
  return json(body, 200, HERE_CACHE_HEADERS);
}
