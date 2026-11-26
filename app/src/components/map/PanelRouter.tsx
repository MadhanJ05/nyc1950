"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, type ReactNode } from "react";

/** Same value as lib/map/place.ts CARD_EVENT; written out so this first-load file imports no map code. */
const CARD_EVENT = "po:card";

const PlaceCard = dynamic(() => import("./PlaceCard").then((m) => m.PlaceCard), { ssr: false });
const LandmarkCard = dynamic(() => import("./LandmarkCard").then((m) => m.LandmarkCard), { ssr: false });

/**
 * The Panel's router (nyc-map task 9.5; design 17): the page content (Home_Card, Search, Record_Panel), or the open
 * Place_Card in its place. The page content stays mounted, hidden, so closing the card shows it again unchanged
 * (Req 44.10). It learns of cards from the `po:card` event the live map sends, so no MapController or MapLibre code is
 * in the first-load JS; the card itself is its own chunk, loaded on the first tap.
 */
export function PanelRouter({ children }: { children: ReactNode }) {
  const [card, setCard] = useState<{ kind: string } | null>(null);
  useEffect(() => {
    const on = (e: Event): void => setCard((e as CustomEvent<{ kind: string }>).detail ?? null);
    window.addEventListener(CARD_EVENT, on);
    return () => window.removeEventListener(CARD_EVENT, on);
  }, []);
  const open = card?.kind === "place" || card?.kind === "landmark";
  return (
    <>
      {card?.kind === "place" ? <PlaceCard /> : null}
      {card?.kind === "landmark" ? <LandmarkCard /> : null}
      <div hidden={open} style={open ? undefined : { display: "contents" }} data-panel-content="">
        {children}
      </div>
    </>
  );
}
