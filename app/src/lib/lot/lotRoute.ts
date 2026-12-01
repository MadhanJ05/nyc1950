// Handler of the Lot_Route, `GET /api/lot?house=<h>&street=<s>` (nyc-map Req 20.1, 30.6; design section 7
// "Year built" and the Error Handling table). `app/api/lot/route.ts` binds it to the committed Lot_Index and
// Alias_Table loaders.
//
// - 200 `{ year, approximate, conflict, bbl }` for the Lot_Match of the address, `{ "lot": null }` when there is none.
//   Both are cached a day by the browser and the Vercel CDN (`s-maxage` plus `CDN-Cache-Control`).
// - 400 `{"error":"bad_request"}`, `no-store`, for a missing (absent or blank) or overlong parameter
//   (house over 12 characters, street over 80), checked before any data is loaded.
// - 503 `{"error":"unavailable"}`, `no-store`, when the Lot_Index or the Alias_Table cannot be loaded; the log
//   line holds only the code `lot_error`, never the address.
//
// No network request, no model call, no environment variable. The body carries only the four fields above: no centroid
// and no person value (Req 30.6). The BBL (a public tax lot number, added 30 Nov 2026 for the Lot_Photo, Req 62.4) lets
// the Record_Panel of a client Search show the lot's 1939–41 photo.

import type { AliasIndex } from "../reader/match";
import { lotMatch, type LotIndex } from "./lotIndex";

export const LOT_HOUSE_MAX = 12;
export const LOT_STREET_MAX = 80;

/** Cache headers of every 200 answer (Req 20.1, coordinator answer 6). */
export const LOT_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=86400, s-maxage=86400",
  "CDN-Cache-Control": "public, max-age=86400",
} as const;

export interface LotRouteDeps {
  lotIndex: () => Promise<LotIndex>;
  aliases: () => Promise<AliasIndex>;
  /** Log sink for the one failure code; defaults to console.error. */
  log?: (line: string) => void;
}

export type LotRouteBody = { year: number; approximate: boolean; conflict: boolean; bbl: string } | { lot: null };

const NOSNIFF = { "X-Content-Type-Options": "nosniff" } as const;

function json(body: object, status: number, cache: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...NOSNIFF, ...cache },
  });
}

const NO_STORE = { "Cache-Control": "no-store" };

/** The parameter, or null when it is absent, blank or longer than `max` characters. */
function param(url: URL, name: string, max: number): string | null {
  const v = url.searchParams.get(name);
  if (v === null || v.trim() === "" || v.length > max) return null;
  return v;
}

export async function handleLotRequest(req: Request, deps: LotRouteDeps): Promise<Response> {
  const url = new URL(req.url);
  const house = param(url, "house", LOT_HOUSE_MAX);
  const street = param(url, "street", LOT_STREET_MAX);
  if (house === null || street === null) return json({ error: "bad_request" }, 400, NO_STORE);

  let index: LotIndex;
  let aliases: AliasIndex;
  try {
    [index, aliases] = await Promise.all([deps.lotIndex(), deps.aliases()]);
  } catch {
    (deps.log ?? ((l: string) => console.error(l)))(JSON.stringify({ event: "lot_error" }));
    return json({ error: "unavailable" }, 503, NO_STORE);
  }

  const m = lotMatch(index, house, street, aliases);
  const body: LotRouteBody = m === null ? { lot: null } : { year: m.year, approximate: m.approximate, conflict: m.conflict, bbl: m.bbl };
  return json(body, 200, LOT_CACHE_HEADERS);
}
