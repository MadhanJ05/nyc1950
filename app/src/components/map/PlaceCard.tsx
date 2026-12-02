"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { splitSearchText } from "@/components/map/MapSearchField";
import { HOME_CAMERA, viewportClass } from "@/lib/map/camera";
import { getMapController, type Card, type MapController } from "@/lib/map/controller";
import { searchFromPlace } from "@/lib/map/place";
import { placeYearText } from "@/lib/lot/postNotice";
import { addressPhrase } from "@/lib/ui/summary";
import { recordUrl as recordPathOf } from "@/lib/ui/recordUrl";
import type { MapWorld } from "@/lib/map/world";
import { backLabel } from "@/lib/map/backLabel";
import type { HereResponse } from "@/lib/here/here";
import { archiveTitlePhrase, blockLotOf } from "@/lib/photos/archive";
import { LotPhoto, LotPhotoNote, LotPhotoSkeleton, useArchiveTitle } from "./LotPhoto";
import { ShareButton } from "./ShareButton";
import styles from "./PlaceCard.module.css";

type PlaceCardState = Extract<Card, { kind: "place" }>;

export const PLACE_TEXT = {
  pending: "Looking up this spot",
  noLot: "No building lot here",
  noLotBody: "No lot centre lies within 50 m of this spot.",
  outside: "Outside the 1950 districts",
  /** A spot in another borough (nyc-map task 25): the aerial is citywide, the census on the map is Manhattan's. */
  otherBoroughBody: "The 1951 aerial shows the whole city. The 1950 census on this map covers Manhattan only.",
  outsideCity: "Outside New York City",
  outsideCityBody: "The 1951 city survey stops at the city line.",
  error: "This spot couldn't be looked up right now.",
  action: "See who lived here in April 1950",
  close: "Close",
  back: "Back to San Juan Hill",
} as const;

/**
 * Where the Place_Action goes (Req 17.14): on Map_Home the typed Search runs in place (the `po:search` event); on a
 * Map_Record or the Map_Exhibition, which have no search field, it opens the Map_Record of the same address, whose
 * page starts the same Search.
 */
export function placeActionTarget(world: MapWorld, searchAddress: string): { kind: "search" } | { kind: "record"; href: string } {
  if (world === "home") return { kind: "search" };
  const { address } = splitSearchText(searchAddress);
  return { kind: "record", href: recordPathOf("manhattan", address || searchAddress) };
}

/** Req 44.1: "Neighbourhood in 1950: Lower East Side (nearest named area)". No present-day name (amended 1 Dec 2026). */
export function neighbourhoodLine(n: { name: string; name_today: string | null }): string {
  return `Neighbourhood in 1950: ${n.name} (nearest named area)`;
}

/** Req 44.1: "Nearest 1950 landmark: Roxy Theatre, 120 m". */
export const landmarkLine = (l: { name: string; distance_m: number }): string => `Nearest 1950 landmark: ${l.name}, ${l.distance_m} m`;

/** "In 1950: district 31-533" or "In 1950: districts 31-549 and 31-551" (Req 44.2): text, no control per district. */
export function districtsLine(eds: readonly string[]): string {
  if (eds.length === 0) return "";
  if (eds.length === 1) return `In 1950: district ${eds[0]}`;
  return `In 1950: districts ${eds.slice(0, -1).join(", ")} and ${eds[eds.length - 1]}`;
}

/**
 * Where an answer with no lot lies when it is not in Manhattan (nyc-map task 25): "borough" for another borough,
 * "city" for outside New York City, null for Manhattan or an answer without borough data.
 */
export function awayFromManhattan(answer: HereResponse): "borough" | "city" | null {
  if (answer.lot || answer.borough === undefined || answer.borough === "Manhattan") return null;
  return answer.borough === null ? "city" : "borough";
}

/** The heading of an answer with no lot outside the districts: its borough, "Outside New York City", or the default. */
function outsideHeading(answer: HereResponse | null): string {
  const away = answer ? awayFromManhattan(answer) : null;
  if (away === "borough") return answer!.borough as string;
  return away === "city" ? PLACE_TEXT.outsideCity : PLACE_TEXT.outside;
}

/**
 * The heading of a lot in another borough (nyc-map task 27): the Archives' 1940 title ("58 Brooklyn Avenue"), else its
 * block and lot ("Block 1202, Lot 41"); never GeoSearch's label, which can be a modern co-name.
 */
export function boroughLotTitle(bbl: string, archive: { title: string | null }): string {
  const t = archiveTitlePhrase(archive.title);
  if (t) return t;
  const { block, lot } = blockLotOf(bbl);
  return `Block ${block}, Lot ${lot}`;
}

/** The heading of a lot: the Address_Phrase of its Display_Address, a range with an en dash (Req 44.1, 44.4). */
export function lotHeading(address: string): string {
  return addressPhrase(address.replace(/^(\d+)-(\d+)\b/, "$1–$2"));
}

function useCard(controller: MapController): PlaceCardState | null {
  const [card, setCard] = useState<Card>(() => controller.getState().card);
  useEffect(() => controller.subscribeTo((s) => s.card, setCard), [controller]);
  return card.kind === "place" ? card : null;
}

/** The facts of a place; shared with the Place_Facts of a Search (Req 61.6). */
export function PlaceBody({
  answer,
  state,
  onLandmark,
  streetLabel = null,
}: {
  answer: HereResponse | null;
  state: PlaceCardState["state"];
  onLandmark?: (id: string) => void;
  /** Names the lot's street when the heading is another address (a corner lot found from a Search, Req 61.6). */
  streetLabel?: string | null;
}) {
  if (state === "pending") return null;
  if (state === "error" || !answer) return <p className={styles.text}>{PLACE_TEXT.error}</p>;
  const away = awayFromManhattan(answer);
  if (away) return <p className={styles.text}>{away === "city" ? PLACE_TEXT.outsideCityBody : PLACE_TEXT.otherBoroughBody}</p>;
  const lot = answer.lot;
  const year = lot ? placeYearText(lot) : "";
  return (
    <>
      {state === "no_lot" ? <p className={styles.text}>{PLACE_TEXT.noLotBody}</p> : null}
      {year ? <p className={styles.year}>{year}</p> : null}
      {lot?.name_1950 ? (
        <p className={styles.text}>
          {streetLabel ? `In 1950 ${streetLabel} was ${lot.name_1950}.` : `In 1950 this street was ${lot.name_1950}.`}
        </p>
      ) : null}
      {answer.vanished ? (
        <p className={styles.text}>
          <span className={styles.vanishedKey} aria-hidden="true" />
          {answer.vanished.name} between {answer.vanished.from} and {answer.vanished.to} ran here in 1950 and is no longer on
          the map.
        </p>
      ) : null}
      {answer.districts.length > 0 ? (
        <div className={styles.districts}>
          <p className={`label ${styles.districtLine}`}>{districtsLine(answer.districts.map((d) => d.ed))}</p>
          {answer.districts.map((d) => (
            <p key={d.ed} className={styles.sides}>
              {answer.districts.length > 1 ? `${d.ed}: ` : ""}
              {d.sides.join(" · ")}
            </p>
          ))}
        </div>
      ) : null}
      {answer.neighbourhood ? (
        <p className={styles.text}>
          {neighbourhoodLine(answer.neighbourhood)}
        </p>
      ) : null}
      {answer.landmark ? (
        <p className={styles.text}>
          {/* Req 44.1: it opens the Landmark_Card; a Card_Action, not a choice of answer. */}
          <button type="button" className={styles.inlineLink} onClick={() => onLandmark?.(answer.landmark!.id)} data-nearest-landmark="">
            {landmarkLine(answer.landmark)}
          </button>
        </p>
      ) : null}
    </>
  );
}

/**
 * The Place_Card (nyc-map task 9.5; Req 44): what is at a tapped spot, and the one Place_Action, "See who lived here in
 * April 1950", which runs the typed Search of the lot's Search_Address (Req 44.3, 17.14). Before that action it reads no
 * census page and starts no Lookup: its one request is the Here_Route's. Close or Escape shows the Panel content again
 * and removes the Place_Pin (Req 44.10). Focus moves to the heading; it returns to the map canvas on close.
 */
export function PlaceCard({ world = "home", segments = null }: { world?: MapWorld; segments?: readonly string[] | null }) {
  const back = backLabel(segments);
  const controller = getMapController({ camera: HOME_CAMERA[viewportClass({ width: window.innerWidth, height: window.innerHeight })] });
  const card = useCard(controller);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const close = (): void => {
    controller.closeCard();
    document.querySelector<HTMLElement>("[data-map-island] canvas")?.focus();
  };
  useEffect(() => {
    // No scroll: the Bottom_Sheet's position is the SheetHandle's (it goes to half as a card opens), not the focus's.
    headingRef.current?.focus({ preventScroll: true });
  }, [card?.at.lat, card?.at.lon]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // The open Lot_Photo dialog takes Escape for itself (Req 62.5): the card stays.
      if (e.key === "Escape" && !document.querySelector("[data-lot-photo-dialog][open]")) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // A tap in another borough on a lot GeoSearch found (nyc-map task 27): the 1940 title, then the photo.
  const boroughLot = card?.state === "outside" && card.answer && awayFromManhattan(card.answer) === "borough" ? (card.answer.photo_lot ?? null) : null;
  const archive = useArchiveTitle(boroughLot);
  if (!card) return null;
  const { state, answer } = card;
  const lot = answer?.lot ?? null;
  const boroughLotHeading = boroughLot ? boroughLotTitle(boroughLot.bbl, archive) : null;
  const heading =
    state === "pending"
      ? PLACE_TEXT.pending
      : state === "lot" && lot
        ? lotHeading(lot.address)
        : state === "no_lot"
          ? PLACE_TEXT.noLot
          : state === "outside"
            ? (boroughLotHeading ?? outsideHeading(answer))
            : PLACE_TEXT.error;
  return (
    <section className={styles.card} aria-labelledby="place-heading" data-place-card={state}>
      {back ? <BackLink label={back} onClick={close} /> : null}
      <div className={styles.top}>
        <p className={`label ${styles.eyebrow}`}>{state === "lot" ? "In 1950" : boroughLot ? (answer?.borough as string) : "This spot"}</p>
        <button type="button" className={styles.close} onClick={close} aria-label={PLACE_TEXT.close}>
          <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 14 14">
            <path d="M2 2l10 10M12 2L2 12" />
          </svg>
        </button>
      </div>
      <h2 id="place-heading" ref={headingRef} tabIndex={-1} className={styles.heading} aria-live="polite">
        {heading}
      </h2>
      {/* Req 62.3: the lot's 1939–41 photo, its frame kept while the spot is looked up. Under the heading in the
          Bottom_Sheet (the name shows at half height), above it from 900 px (`.photoSlot` order). */}
      {state === "pending" || (state === "lot" && lot) ? (
        <div className={styles.photoSlot}>{lot && state === "lot" ? <LotPhoto bbl={lot.bbl} place={lotHeading(lot.address)} /> : <LotPhotoSkeleton />}</div>
      ) : boroughLot && boroughLotHeading ? (
        <div className={styles.photoSlot}>
          {archive.state === "pending" ? (
            <LotPhotoSkeleton />
          ) : archive.state === "none" ? (
            <LotPhotoNote state="none" />
          ) : (
            <LotPhoto bbl={boroughLot.bbl} token={boroughLot.t} place={boroughLotHeading} />
          )}
        </div>
      ) : null}
      <PlaceBody answer={answer} state={state} onLandmark={(id) => controller.openCard({ kind: "landmark", id, openedBy: "nearest" })} />
      {state === "lot" && lot ? (
        <div className={styles.actions}>
          {lot.range_lowest ? <p className={styles.text}>The search reads number {lot.range_lowest}.</p> : null}
          <PlaceAction
            target={placeActionTarget(world, lot.search_address)}
            onGo={() => {
              controller.closeCard();
              searchFromPlace(lot.search_address);
            }}
            onLeave={() => controller.closeCard()}
          />
        </div>
      ) : null}
      {state !== "pending" ? <ShareButton /> : null}
    </section>
  );
}

/** The Place_Action: a button that runs the Search in place, or a link to the Map_Record (a client navigation). */
function PlaceAction({ target, onGo, onLeave }: { target: ReturnType<typeof placeActionTarget>; onGo: () => void; onLeave: () => void }) {
  const label = (
    <>
      <span>{PLACE_TEXT.action}</span>
      <span aria-hidden="true">&rarr;</span>
    </>
  );
  if (target.kind === "record") {
    return (
      <Link href={target.href} className={styles.primaryAction} onClick={onLeave}>
        {label}
      </Link>
    );
  }
  return (
    <button type="button" className={styles.primaryAction} onClick={onGo}>
      {label}
    </button>
  );
}

/**
 * The way back from a card to the page under it (Req 24.9, 18.14): "Back to San Juan Hill" on the Map_Exhibition,
 * "Back to 74 East 7th Street" on a Map_Record; the page content again, where the visitor left it.
 */
export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={styles.back} onClick={onClick} data-card-back="">
      <span aria-hidden="true">&larr;</span> {label}
    </button>
  );
}
