// Map_Intent detection (nyc-map task 5.2; Req 29.5, 37.2). Node's own EventTarget as the elements: no DOM, no MapLibre.
import { describe, expect, it, vi } from "vitest";
import { type MapIntentKind, onFirstMapIntent } from "../../src/lib/map/intent";

/** A minimal element: an EventTarget that counts its live listeners. */
class FakeEl extends EventTarget {
  live = 0;
  ownerDocument: FakeEl | { activeElement: unknown } | null = null;
  activeElement: unknown = null;
  passive: Record<string, boolean | undefined> = {};
  override addEventListener(t: string, l: EventListenerOrEventListenerObject | null, o?: AddEventListenerOptions | boolean) {
    this.live++;
    if (typeof o === "object") this.passive[t] = o.passive;
    super.addEventListener(t, l, o);
  }
  override removeEventListener(t: string, l: EventListenerOrEventListenerObject | null, o?: EventListenerOptions | boolean) {
    this.live--;
    super.removeEventListener(t, l, o);
  }
}

function setup() {
  const doc = new FakeEl();
  const view = new FakeEl();
  view.ownerDocument = doc;
  const search = new FakeEl();
  search.ownerDocument = doc;
  const form = new FakeEl();
  const cb = vi.fn<(k: MapIntentKind) => void>();
  const dispose = onFirstMapIntent(view as unknown as HTMLElement, cb, {
    search: search as unknown as HTMLElement,
    form: form as unknown as HTMLFormElement,
  });
  const live = () => doc.live + view.live + search.live + form.live;
  return { doc, view, search, form, cb, dispose, live };
}

const cases: [string, MapIntentKind, (s: ReturnType<typeof setup>) => FakeEl][] = [
  ["pointer down over the map or hero", "pointerdown", (s) => s.view],
  ["pointer move over the map or hero", "pointermove", (s) => s.view],
  ["wheel over the map or hero", "wheel", (s) => s.view],
  ["touch start over the map or hero", "touchstart", (s) => s.view],
  ["focus in the search field", "focusin", (s) => s.search],
  ["input in the search field", "input", (s) => s.search],
  ["a Search submit", "submit", (s) => s.form],
  ["any key", "keydown", (s) => s.doc],
];

describe("onFirstMapIntent", () => {
  it.each(cases)("fires once on %s and removes every listener", (_name, type, target) => {
    const s = setup();
    expect(s.live()).toBe(8);
    target(s).dispatchEvent(new Event(type));
    expect(s.cb).toHaveBeenCalledTimes(1);
    expect(s.cb).toHaveBeenCalledWith(type);
    expect(s.live()).toBe(0);
    for (const [, t, tg] of cases) tg(s).dispatchEvent(new Event(t));
    expect(s.cb).toHaveBeenCalledTimes(1);
  });

  it("uses passive pointer, wheel and touch listeners", () => {
    const s = setup();
    expect(s.view.passive).toEqual({ pointerdown: true, pointermove: true, wheel: true, touchstart: true });
    s.dispose();
  });

  it("the disposer removes every listener and nothing fires after it", () => {
    const s = setup();
    s.dispose();
    expect(s.live()).toBe(0);
    s.view.dispatchEvent(new Event("pointerdown"));
    s.doc.dispatchEvent(new Event("keydown"));
    expect(s.cb).not.toHaveBeenCalled();
    s.dispose();
    expect(s.live()).toBe(0);
  });

  it("a search field that already has focus counts as the intent", () => {
    const doc = new FakeEl();
    const view = new FakeEl();
    view.ownerDocument = doc;
    const search = new FakeEl();
    search.ownerDocument = { activeElement: search };
    const cb = vi.fn();
    onFirstMapIntent(view as unknown as HTMLElement, cb, { search: search as unknown as HTMLElement, form: null });
    expect(cb).toHaveBeenCalledWith("focused");
    expect(doc.live + view.live + search.live).toBe(0);
  });

  it("events elsewhere are not a Map_Intent", () => {
    const s = setup();
    s.search.dispatchEvent(new Event("pointerdown"));
    s.doc.dispatchEvent(new Event("pointermove"));
    expect(s.cb).not.toHaveBeenCalled();
    s.dispose();
  });
});
