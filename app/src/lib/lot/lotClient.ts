// The client side of the Lot_Route (nyc-map task 12.2; Req 20.2): after a Search on the map ends, one
// `GET /api/lot?house=&street=` for a Manhattan address. Browser-safe. Any failure is no Lot_Match, so the Panel shows
// no year-built text (Req 20.5) rather than an error.

import { splitLotAddress, type LotYear } from "./postNotice";

export function lotRoutePath(address: string): string | null {
  const p = splitLotAddress(address);
  if (!p || p.house.length > 12 || p.street.length > 80) return null;
  return `/api/lot?house=${encodeURIComponent(p.house)}&street=${encodeURIComponent(p.street)}`;
}

export async function fetchLotYear(address: string, opts: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<LotYear | null> {
  const path = lotRoutePath(address);
  const f = opts.fetch ?? (typeof fetch === "function" ? fetch : null);
  if (!path || !f) return null;
  try {
    const res = await f(path, { signal: opts.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<LotYear> & { lot?: null };
    if (typeof body.year !== "number" || typeof body.approximate !== "boolean" || typeof body.conflict !== "boolean") return null;
    const year = { year: body.year, approximate: body.approximate, conflict: body.conflict };
    return typeof body.bbl === "string" && /^\d{10}$/.test(body.bbl) ? { ...year, bbl: body.bbl } : year;
  } catch {
    return null;
  }
}
