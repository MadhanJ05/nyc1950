// Map_Intent detection (nyc-map Req 29.5, 37.2; design "When the Map_Chunk and the Map_Data load").
//
// Runs in the Map_Home first-load JS, so it imports nothing (no MapLibre). An untouched Home never loads the Map_Chunk:
// `cb` runs once, on the first of
// - pointer down, pointer move, wheel or touch start over `el` (the Map_View and the Hero_Image live inside it);
// - focus or input in the Map_Search_Field (`opts.search`), or that field already having focus;
// - a submit of the field's form (`opts.form`, by default the field's own form);
// - any key press in the document.
// Every listener is removed when `cb` runs or when the returned disposer is called. Pointer, wheel and touch listeners
// are passive, so they never delay scrolling or the first pan.

export interface MapIntentOptions {
  /** The Map_Search_Field input (or a wrapper around it). */
  search?: HTMLElement | null;
  /** The Search form; defaults to `search.form` or the closest `<form>` around `search`. */
  form?: HTMLFormElement | null;
  /** Where key presses are heard; defaults to `el.ownerDocument`. */
  keys?: EventTarget | null;
}

export type MapIntentKind = "pointerdown" | "pointermove" | "wheel" | "touchstart" | "focusin" | "input" | "submit" | "keydown" | "focused";

const POINTER_EVENTS = ["pointerdown", "pointermove", "wheel", "touchstart"] as const;

function formOf(search: HTMLElement): HTMLFormElement | null {
  const f = (search as Partial<HTMLInputElement>).form;
  if (f) return f;
  return typeof search.closest === "function" ? search.closest("form") : null;
}

export function onFirstMapIntent(el: HTMLElement, cb: (kind: MapIntentKind) => void, opts: MapIntentOptions = {}): () => void {
  const added: [EventTarget, string, EventListener, AddEventListenerOptions][] = [];
  let done = false;

  const dispose = (): void => {
    done = true;
    for (const [t, type, fn, o] of added.splice(0)) t.removeEventListener(type, fn, o);
  };
  const fire = (kind: MapIntentKind): void => {
    if (done) return;
    dispose();
    cb(kind);
  };
  const listen = (t: EventTarget | null | undefined, type: MapIntentKind, o: AddEventListenerOptions): void => {
    if (!t) return;
    const fn: EventListener = () => fire(type);
    t.addEventListener(type, fn, o);
    added.push([t, type, fn, o]);
  };

  for (const type of POINTER_EVENTS) listen(el, type, { passive: true });
  const search = opts.search ?? null;
  if (search) {
    listen(search, "focusin", { passive: true });
    listen(search, "input", { passive: true });
  }
  // Submit may be cancelled by the form's own handler, so it is not passive.
  listen(opts.form ?? (search ? formOf(search) : null), "submit", {});
  listen(opts.keys ?? el.ownerDocument, "keydown", { passive: true });

  // A field focused before this ran (autofocus, or focus during hydration) is already a Map_Intent.
  if (search && search.ownerDocument?.activeElement === search) fire("focused");
  return dispose;
}
