"use client";

import { useEffect, useState } from "react";
import { fetchLotYear } from "@/lib/lot/lotClient";
import type { LotYear } from "@/lib/lot/postNotice";

/**
 * The Lot_Match of a Panel screen (nyc-map task 12.2): `known` when the server already read it (a Server_Rendered_Record,
 * Req 20.9: no client request), else one Lot_Route request for a Manhattan address; null for Boston, while loading, and
 * on any failure.
 */
export function useLotYear(address: string, city: string | null | undefined, known?: LotYear | null): LotYear | null {
  const [lot, setLot] = useState<LotYear | null>(known ?? null);
  const ask = known === undefined && city === "manhattan" && address.trim() !== "";
  useEffect(() => {
    if (!ask) return;
    const ctl = new AbortController();
    void fetchLotYear(address, { signal: ctl.signal }).then((m) => {
      if (!ctl.signal.aborted) setLot(m);
    });
    return () => ctl.abort();
  }, [ask, address]);
  return known !== undefined ? known : lot;
}
