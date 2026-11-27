// One history entry for a card opened on a Map_Record (nyc-map task 11.2; Req 18.14, 44.9; owner decision 27 Nov
// 2026). Opening a Place_Card or Landmark_Card from the record pushes one entry, so the browser's or the phone's Back
// closes the card and leaves the record as it was, as a place panel does on a map app; the card's own Back link, its
// close button and Escape go back through that entry too, so the history holds no stale card. A card from a shared
// link (`openedBy: "url"`) pushes nothing, and a card replacing another reuses the entry. Elsewhere this does nothing:
// on Map_Home and the Map_Exhibition the card stays in place, as before. The Camera_URL writes (urlSync.ts) keep using
// replaceState on whichever entry is current.
import type { MapController } from "./controller";

type HistoryLike = Pick<History, "pushState" | "back" | "state">;

export function attachRecordHistory(
  controller: MapController,
  w: { location: { pathname: string; search: string; hash: string }; history: HistoryLike; addEventListener: Window["addEventListener"]; removeEventListener: Window["removeEventListener"] } = window,
): () => void {
  if (!w.location.pathname.startsWith("/record/")) return () => {};
  let pushed = false;
  let popping = false;
  const off = controller.subscribeTo(
    (s) => s.card,
    (card) => {
      const open = card.kind !== "none";
      if (open && !pushed && card.openedBy !== "url") {
        const { pathname, search, hash } = w.location;
        w.history.pushState(w.history.state, "", `${pathname}${search}${hash}`);
        pushed = true;
      } else if (!open && pushed) {
        pushed = false;
        if (!popping) w.history.back();
      }
    },
  );
  const onPop = (): void => {
    if (!pushed || controller.getState().card.kind === "none") return;
    popping = true;
    try {
      controller.closeCard();
    } finally {
      popping = false;
    }
  };
  w.addEventListener("popstate", onPop);
  return () => {
    off();
    w.removeEventListener("popstate", onPop);
  };
}
