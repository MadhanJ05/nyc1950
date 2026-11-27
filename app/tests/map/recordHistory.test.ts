// One history entry for a card opened on a Map_Record (nyc-map task 11.2; Req 18.14, 44.9): Back closes the card;
// closing the card goes back through the entry; a shared-link card and Map_Home push nothing.
import { describe, expect, it } from "vitest";
import { createMapController } from "@/lib/map/controller";
import { attachRecordHistory } from "@/lib/map/recordHistory";

function fakeWindow(pathname: string) {
  const stack = [{ state: { tree: 1 }, url: pathname }];
  let i = 0;
  const pops: (() => void)[] = [];
  const w = {
    location: { pathname, search: "", hash: "" },
    history: {
      get state() {
        return stack[i].state;
      },
      pushState: (state: unknown, _t: string, url: string) => {
        stack.splice(i + 1);
        stack.push({ state: state as { tree: number }, url });
        i++;
      },
      back: () => {
        if (i > 0) i--;
        pops.forEach((f) => f());
      },
    },
    addEventListener: (_t: string, f: () => void) => void pops.push(f),
    removeEventListener: (_t: string, f: () => void) => void pops.splice(pops.indexOf(f), 1),
  };
  return { w, length: () => stack.length, index: () => i, browserBack: () => w.history.back() };
}
const place = { kind: "place" as const, state: "pending" as const, at: { lat: 40.727, lon: -73.986 }, answer: null };

describe("attachRecordHistory", () => {
  it("pushes one entry when a card opens on a record, keeping the router's state; Back closes the card", () => {
    const f = fakeWindow("/record/manhattan/74-E-7th-St");
    const c = createMapController({ camera: { lon: -73.98, lat: 40.73, zoom: 16 } });
    const off = attachRecordHistory(c, f.w as never);
    c.openCard({ ...place, openedBy: "tap" });
    expect([f.length(), f.index()]).toEqual([2, 1]);
    expect(f.w.history.state).toEqual({ tree: 1 });
    c.openCard({ kind: "landmark", id: "stuyvesant-town", openedBy: "nearest" }); // a card replacing a card
    expect(f.length()).toBe(2);
    f.browserBack();
    expect(c.getState().card.kind).toBe("none");
    expect(f.index()).toBe(0);
    off();
  });

  it("goes back through the entry when the card is closed by its own button, Back link or Escape", () => {
    const f = fakeWindow("/record/manhattan/74-E-7th-St");
    const c = createMapController({ camera: { lon: -73.98, lat: 40.73, zoom: 16 } });
    attachRecordHistory(c, f.w as never);
    c.openCard({ ...place, openedBy: "whats_here" });
    c.closeCard();
    expect(f.index()).toBe(0);
    expect(c.getState().card.kind).toBe("none");
  });

  it("pushes nothing for a card from a shared link, or on Map_Home", () => {
    const f = fakeWindow("/record/manhattan/74-E-7th-St");
    const c = createMapController({ camera: { lon: -73.98, lat: 40.73, zoom: 16 } });
    attachRecordHistory(c, f.w as never);
    c.openCard({ ...place, openedBy: "url" });
    expect(f.length()).toBe(1);
    const h = fakeWindow("/");
    const c2 = createMapController({ camera: { lon: -73.98, lat: 40.73, zoom: 16 } });
    attachRecordHistory(c2, h.w as never);
    c2.openCard({ ...place, openedBy: "tap" });
    expect(h.length()).toBe(1);
  });
});
