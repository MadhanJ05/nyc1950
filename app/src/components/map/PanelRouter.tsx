"use client";

import dynamic from "next/dynamic";
import { useSelectedLayoutSegments } from "next/navigation";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { mapWorld } from "@/lib/map/world";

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
export function PanelRouter({ children, foot = null }: { children: ReactNode; foot?: ReactNode }) {
  const segments = useSelectedLayoutSegments();
  const world = mapWorld(segments);
  const [card, setCard] = useState<{ kind: string } | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const saved = useRef<{ el: Element; top: number } | null>(null);
  useEffect(() => {
    const on = (e: Event): void => {
      const next = (e as CustomEvent<{ kind: string }>).detail ?? null;
      // Saved before the content is hidden, while its scroll position is still the visitor's.
      if (isCard(next) && !saved.current) {
        const el = scroller(content.current);
        if (el) saved.current = { el, top: el.scrollTop };
      }
      setCard(next);
    };
    window.addEventListener(CARD_EVENT, on);
    return () => window.removeEventListener(CARD_EVENT, on);
  }, []);
  const open = isCard(card);
  // The page content keeps its scroll position under a card (Req 24.9: "Back to San Juan Hill" returns to the
  // Exhibition_Text where the visitor left it): saved as the card opens, put back as it closes, with no animation. The
  // Panel column starts the card at its top; below 900 px the page scroll is the Bottom_Sheet's state, which the
  // SheetHandle sets as the card opens, so it is left alone until the card closes.
  useLayoutEffect(() => {
    if (open) {
      const s = saved.current;
      if (s && s.el !== document.scrollingElement) s.el.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    const s = saved.current;
    saved.current = null;
    if (s) s.el.scrollTo({ top: s.top, behavior: "instant" });
  }, [open]);
  return (
    <>
      {card?.kind === "place" ? <PlaceCard world={world} segments={segments} /> : null}
      {card?.kind === "landmark" ? <LandmarkCard world={world} segments={segments} /> : null}
      <div ref={content} hidden={open} style={open ? undefined : { display: "contents" }} data-panel-content="">
        {children}
      </div>
      {/* The Panel foot (the Landmarks_In_View) shows under the page content only: under a card it would slide up from
          under a long page as the card opens and down again as the card's text arrives (Req 29.12, task 17.3). It is
          remounted on close with the last list the map sent. */}
      {/* Not on Map_Home (Req 61.3, 29 Nov 2026): the compact Home_Card leaves the map in view; the landmarks are on
          the map itself. */}
      {open || world === "home" ? null : foot}
    </>
  );
}

function isCard(c: { kind: string } | null): boolean {
  return c?.kind === "place" || c?.kind === "landmark";
}

/** The nearest scrolling ancestor of the Panel content: the Panel column, the Bottom_Sheet, or the page. */
function scroller(from: Element | null): Element | null {
  for (let el = from?.parentElement ?? null; el; el = el.parentElement) {
    const o = getComputedStyle(el).overflowY;
    if ((o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight) return el;
  }
  return document.scrollingElement;
}
