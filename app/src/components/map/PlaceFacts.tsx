"use client";

import { useEffect, useState } from "react";
import type { HereResponse } from "@/lib/here/here";
import { getMapController } from "@/lib/map/controller";
import { HOME_CAMERA, viewportClass } from "@/lib/map/camera";
import { pinOf } from "@/lib/map/searchOnMap";
import type { ResolveResponse } from "@/lib/resolver/types";
import { addressPhrase } from "@/lib/ui/summary";
import { LotPhoto, LotPhotoSkeleton } from "./LotPhoto";
import { lotHeading, PlaceBody } from "./PlaceCard";
import card from "./PlaceCard.module.css";
import styles from "./PlaceFacts.module.css";

/** "Park Avenue South" from "401 PARK AVENUE SOUTH": the Address_Phrase without its house number. */
function streetPhrase(lotAddress: string): string {
  const street = addressPhrase(lotAddress).replace(/^\d+[A-Za-z]?([–-]\d+[A-Za-z]?)?\s+/, "");
  // PLUTO writes Park Avenue South as "S Park Ave".
  return street === "South Park Avenue" ? "Park Avenue South" : street;
}

export const FACTS_TEXT = {
  eyebrow: "This place today · in 1950",
  census: "Who lived here in April 1950",
} as const;

/** The street of an address, for comparing a Search with its lot: no house number, case and abbreviations folded. */
export function streetKeyOf(address: string): string {
  const words = address
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/^\s*\d+[a-z]?(-\d+[a-z]?)?\s+/, "")
    .split(/\s+/)
    .filter(Boolean);
  const fold: Record<string, string> = { east: "e", west: "w", north: "n", south: "s", street: "st", avenue: "ave", av: "ave", place: "pl", road: "rd", drive: "dr" };
  return words.map((w) => fold[w] ?? w.replace(/(\d+)(st|nd|rd|th)$/, "$1")).join(" ");
}

/** The Here_Route query of a Search's position, rounded as the route expects (Req 43.6). */
export function hereQueryOf(resolve: ResolveResponse): string | null {
  const pin = pinOf(resolve);
  if (!pin) return null;
  return `lat=${pin.lat.toFixed(5)}&lon=${pin.lon.toFixed(5)}`;
}

/**
 * The Place_Facts of a Search (nyc-map Req 61.6, 29 Nov 2026): as soon as the resolver has placed the address, what is
 * there, the way a map app's place card opens on Enter: the address, the year built, the 1950 street name, the 1950
 * district, the neighbourhood and the nearest 1950 landmark, from one Here_Route request. It needs no census page, so it
 * shows while the pages are read, and stays when the reader cannot answer (its Service_State shows under it). No
 * Person_Record value (Req 30.6).
 */
export function PlaceFacts({ resolve, address }: { resolve: ResolveResponse; address: string }) {
  const query = hereQueryOf(resolve);
  const [answer, setAnswer] = useState<{ q: string; here: HereResponse | null } | null>(null);
  useEffect(() => {
    if (!query) return;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    fetch(`/api/here?${query}`, { signal: ac.signal })
      .then((r) => (r.ok ? (r.json() as Promise<HereResponse>) : null))
      .then((here) => setAnswer({ q: query, here }))
      .catch(() => setAnswer({ q: query, here: null }))
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [query]);
  if (!query) return null;
  const here = answer?.q === query ? answer.here : null;
  const openLandmark = (id: string): void => {
    const v = { width: window.innerWidth, height: window.innerHeight };
    getMapController({ camera: HOME_CAMERA[viewportClass(v)] }).openCard({ kind: "landmark", id, openedBy: "nearest" });
  };
  return (
    <section className={`${card.card} ${styles.facts}`} aria-labelledby="place-facts-heading" data-place-facts={here ? "ready" : "pending"}>
      <p className={`label ${card.eyebrow}`}>{FACTS_TEXT.eyebrow}</p>
      <h2 id="place-facts-heading" className={card.heading}>
        {addressPhrase(address)}
      </h2>
      {/* Req 62.3: the lot's 1939–41 photo, placed as on the Place_Card. */}
      {answer?.q !== query || here?.lot ? (
        <div className={card.photoSlot}>{here?.lot ? <LotPhoto bbl={here.lot.bbl} place={lotHeading(here.lot.address)} /> : <LotPhotoSkeleton />}</div>
      ) : null}
      {here ? (
        <PlaceBody
          answer={here}
          state="lot"
          onLandmark={openLandmark}
          streetLabel={here.lot && streetKeyOf(here.lot.address) !== streetKeyOf(address) ? streetPhrase(here.lot.address) : null}
        />
      ) : (
        <p className={styles.pending} aria-hidden="true" />
      )}
      <p className={`label ${styles.census}`}>{FACTS_TEXT.census}</p>
    </section>
  );
}
