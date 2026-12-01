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
  return useLotYearState(address, city, known).lot;
}

/**
 * The same, and whether the answer is in (`settled`): false only while the Lot_Route request of a Manhattan address is
 * out, so the Record_Panel can hold the Lot_Photo's frame meanwhile (nyc-map Req 62.4) instead of pushing the record
 * down when the photo comes.
 */
export function useLotYearState(address: string, city: string | null | undefined, known?: LotYear | null): { lot: LotYear | null; settled: boolean } {
  const [state, setState] = useState<{ address: string; lot: LotYear | null } | null>(null);
  const ask = known === undefined && city === "manhattan" && address.trim() !== "";
  useEffect(() => {
    if (!ask) return;
    const ctl = new AbortController();
    void fetchLotYear(address, { signal: ctl.signal }).then((m) => {
      if (!ctl.signal.aborted) setState({ address, lot: m });
    });
    return () => ctl.abort();
  }, [ask, address]);
  if (known !== undefined) return { lot: known, settled: true };
  if (!ask) return { lot: null, settled: true };
  return state?.address === address ? { lot: state.lot, settled: true } : { lot: null, settled: false };
}
