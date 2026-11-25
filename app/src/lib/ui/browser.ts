// The browser's side of the Lookup_Orchestrator's injected effects (design section 5).
// Used only by client components; the orchestrator itself imports nothing from here.

import type { SearchDeps } from "./orchestrator";

/** `sleep` that clears its timer and settles when the signal aborts, as `SearchDeps.sleep` requires. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function browserDeps(): SearchDeps {
  return {
    fetch: (url, init) => window.fetch(url, init),
    sleep,
    now: () => Date.now(),
  };
}
