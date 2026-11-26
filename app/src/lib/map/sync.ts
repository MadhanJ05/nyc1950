// Leader/follower camera sync of the two map instances (nyc-map Req 21.2; design section 10).
//
// The `then` map leads and owns input. On every `move` of the leader the follower (`today`) jumps to the same centre,
// zoom and padding and is redrawn synchronously (`Map#redraw()`, present in the installed maplibre-gl 6.18.0 typings),
// in the same handler, so both draw the same camera in the same animation frame. A `syncing` flag stops feedback: a
// move heard while a sync is running (for example if the follower's jump re-enters the leader) is ignored.
// One ResizeObserver on the shared parent resizes both maps in one callback: the follower first, then the leader,
// whose resize `move` then syncs the follower at the new size.
//
// No MapLibre import: the maps come in behind `SyncMap`, which `maplibregl.Map` satisfies (checked in
// tests/map/sync.test.ts), so this is unit-testable without WebGL.

type Side = "top" | "bottom" | "left" | "right";
/** The shape of maplibre-gl 6.18.0 `PaddingOptions`: at least one side set, the others optional. */
export type SyncPadding = {
  [K in Side]: Required<Pick<Record<Side, number>, K>> & Partial<Pick<Record<Side, number>, Exclude<Side, K>>>;
}[Side];

export interface SyncMap {
  on(type: "move", listener: () => void): unknown;
  off(type: "move", listener: () => void): unknown;
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getPadding(): SyncPadding;
  jumpTo(options: { center: { lng: number; lat: number }; zoom: number; padding: SyncPadding }): unknown;
  redraw(): unknown;
  resize(): unknown;
}

type ObserverCtor = new (cb: () => void) => { observe(target: Element): void; disconnect(): void };

export interface SyncOptions {
  /** The parent of both map containers; its size changes resize both maps. */
  container?: Element | null;
  /** Defaults to the global ResizeObserver; none means no resize handling. */
  ResizeObserver?: ObserverCtor;
}

export interface CameraSync {
  /** Copies the leader's camera to the follower now (also run once at start). */
  sync(): void;
  /** True only inside a sync. */
  readonly syncing: boolean;
  dispose(): void;
}

export function syncMaps(leader: SyncMap, follower: SyncMap, opts: SyncOptions = {}): CameraSync {
  let syncing = false;
  let disposed = false;

  const sync = (): void => {
    if (syncing || disposed) return;
    syncing = true;
    try {
      const c = leader.getCenter();
      const p = leader.getPadding();
      follower.jumpTo({
        center: { lng: c.lng, lat: c.lat },
        zoom: leader.getZoom(),
        padding: { ...p },
      });
      follower.redraw();
    } finally {
      syncing = false;
    }
  };

  leader.on("move", sync);

  const Ctor = opts.ResizeObserver ?? (globalThis as { ResizeObserver?: ObserverCtor }).ResizeObserver;
  const observer =
    opts.container && Ctor
      ? new Ctor(() => {
          if (disposed) return;
          follower.resize();
          leader.resize();
          sync();
        })
      : null;
  if (observer && opts.container) observer.observe(opts.container);

  sync();

  return {
    sync,
    get syncing() {
      return syncing;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      leader.off("move", sync);
      observer?.disconnect();
    },
  };
}
