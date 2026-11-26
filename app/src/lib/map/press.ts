// Press and hold (nyc-map Req 57.3): a pointer held for HOLD_MS or more peeks while held and restores on release; a
// shorter press is a click, which toggles. Keyboard Enter and Space reach the button's native click, which toggles.
// Pure apart from the timer functions it is given, so it is tested with fake timers.

export const HOLD_MS = 250;

export interface PressHandlers {
  down(): void;
  /** Returns true when the release ended a peek, so the click that follows must not toggle. */
  up(): boolean;
  cancel(): void;
}

export function pressAndHold(
  peek: (on: boolean) => void,
  timers: { set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void } = {
    set: (f, ms) => setTimeout(f, ms),
    clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  },
  holdMs = HOLD_MS,
): PressHandlers {
  let timer: unknown = null;
  let peeking = false;
  const stop = (): boolean => {
    if (timer !== null) timers.clear(timer);
    timer = null;
    const was = peeking;
    if (peeking) peek(false);
    peeking = false;
    return was;
  };
  return {
    down() {
      stop();
      timer = timers.set(() => {
        timer = null;
        peeking = true;
        peek(true);
      }, holdMs);
    },
    up: stop,
    cancel: () => void stop(),
  };
}
