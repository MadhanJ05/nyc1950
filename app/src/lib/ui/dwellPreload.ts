/**
 * Dwell-gated preloading (Req 11.11; design section 9). A hover or focus asks for a preload; it starts only when the
 * pointer or focus has stayed for `delayMs` (a pointer passing over a list starts nothing), and at most one preload
 * runs at a time: a dwell that ends while one is in flight is dropped, and the next hover or focus asks again.
 * `request(null)` is the pointer leaving or focus moving away: it cancels a preload that has not started.
 *
 * Pure of React and the DOM: `run` does the work and settles when it is finished, `setTimer` is injectable for tests.
 */
export const PRELOAD_DWELL_MS = 150;
/** A preload that never settles must not block the next one for ever. */
export const PRELOAD_GIVE_UP_MS = 10_000;

export interface DwellPreloader<T> {
  request(item: T | null): void;
  /** True while a started preload has not settled. */
  readonly busy: boolean;
}

export function createDwellPreloader<T>(
  run: (item: T) => Promise<void> | void,
  opts: { delayMs?: number; giveUpMs?: number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout } = {},
): DwellPreloader<T> {
  const delayMs = opts.delayMs ?? PRELOAD_DWELL_MS;
  const giveUpMs = opts.giveUpMs ?? PRELOAD_GIVE_UP_MS;
  const setT = opts.setTimer ?? setTimeout;
  const clearT = opts.clearTimer ?? clearTimeout;
  let pending: ReturnType<typeof setTimeout> | null = null;
  let busy = false;

  const cancel = (): void => {
    if (pending !== null) clearT(pending);
    pending = null;
  };

  return {
    get busy() {
      return busy;
    },
    request(item) {
      cancel();
      if (item === null) return;
      pending = setT(() => {
        pending = null;
        if (busy) return;
        busy = true;
        let giveUp: ReturnType<typeof setTimeout> | null = null;
        const done = (): void => {
          if (giveUp !== null) clearT(giveUp);
          busy = false;
        };
        giveUp = setT(done, giveUpMs);
        Promise.resolve()
          .then(() => run(item))
          .then(done, done);
      }, delayMs);
    },
  };
}
