"use client";

import dynamic from "next/dynamic";
import styles from "./SearchApp.module.css";

/**
 * The screens a Search can end on besides the Record (nyc-map Req 5.1): the Not_Found_Answer and the Partial_Answer
 * (AnswerFrame), the Not_Placed_Screen, the not covered screen and the Offline demo screen. Each is its own chunk,
 * fetched when its state is reached, so none of them is in the first-load JavaScript of the Record_Page. Every Search
 * warms all of them when it starts (`warmEndScreens`), so the chunk is there by the time the Search ends; until then
 * a fixed-size reserve holds the place, so the page does not move when the screen arrives.
 */
const loadAnswerFrame = () => import("@/components/answer/AnswerFrame").then((m) => m.AnswerFrame);
const loadNotPlaced = () => import("@/components/NotPlaced/NotPlaced").then((m) => m.NotPlaced);
const loadNotCovered = () => import("@/components/NotCovered/NotCovered").then((m) => m.NotCovered);
const loadFixtureMiss = () => import("@/components/FixtureMiss/FixtureMiss").then((m) => m.FixtureMiss);
const loadServiceState = () => import("@/components/ServiceState/ServiceState").then((m) => m.ServiceState);

const screenReserve = () => <div className={styles.screenReserve} aria-hidden="true" data-screen-reserve="" />;

export const AnswerFrame = dynamic(loadAnswerFrame, { loading: screenReserve });
export const NotPlaced = dynamic(loadNotPlaced, { loading: screenReserve });
export const NotCovered = dynamic(loadNotCovered, { loading: screenReserve });
export const FixtureMiss = dynamic(loadFixtureMiss, { loading: screenReserve });

/** Fetches the end-screen chunks and the Service_State chunk; a failed fetch is tried again when the screen renders. */
export function warmEndScreens(): void {
  for (const load of [loadAnswerFrame, loadNotPlaced, loadNotCovered, loadFixtureMiss, loadServiceState]) {
    void load().catch(() => undefined);
  }
}
