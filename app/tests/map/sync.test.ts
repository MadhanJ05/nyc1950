// Camera sync of the two map instances (nyc-map task 5.2; Req 21.2). Plain fakes: no maplibre runtime, no WebGL.
import type { Map as MaplibreMap } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { type SyncMap, type SyncPadding, syncMaps } from "../../src/lib/map/sync";

// Compile-time check (tsc): the installed maplibre-gl 6.18.0 Map satisfies SyncMap, with `redraw()` and `resize()`.
type Assert<T extends SyncMap> = T;
export type MaplibreMapIsSyncMap = Assert<MaplibreMap>;

class FakeMap implements SyncMap {
  center = { lng: -73.98, lat: 40.72 };
  zoom = 12;
  padding: SyncPadding = { top: 0, bottom: 0, left: 424, right: 0 };
  moveListeners = new Set<() => void>();
  log: string[] = [];
  onJump: (() => void) | null = null;
  constructor(readonly name: string) {}
  on(_t: "move", l: () => void) {
    this.moveListeners.add(l);
  }
  off(_t: "move", l: () => void) {
    this.moveListeners.delete(l);
  }
  getCenter() {
    return this.center;
  }
  getZoom() {
    return this.zoom;
  }
  getPadding() {
    return this.padding;
  }
  jumpTo(o: { center: { lng: number; lat: number }; zoom: number; padding: SyncPadding }) {
    this.center = { ...o.center };
    this.zoom = o.zoom;
    this.padding = { ...o.padding };
    this.log.push("jumpTo");
    this.onJump?.();
  }
  redraw() {
    this.log.push("redraw");
  }
  resize() {
    this.log.push(`resize:${this.name}`);
  }
  move(c: { lng: number; lat: number }, z: number) {
    this.center = c;
    this.zoom = z;
    for (const l of [...this.moveListeners]) l();
  }
}

class FakeObserver {
  static last: FakeObserver | null = null;
  observed: Element[] = [];
  disconnected = false;
  constructor(readonly cb: () => void) {
    FakeObserver.last = this;
  }
  observe(t: Element) {
    this.observed.push(t);
  }
  disconnect() {
    this.disconnected = true;
  }
}

describe("syncMaps", () => {
  it("copies the leader camera to the follower at start, then jumps and redraws in the same move handler", () => {
    const then = new FakeMap("then");
    const today = new FakeMap("today");
    today.zoom = 3;
    syncMaps(then, today);
    expect(today.zoom).toBe(12);
    expect(today.padding).toEqual({ top: 0, bottom: 0, left: 424, right: 0 });

    today.log = [];
    then.move({ lng: -73.99, lat: 40.73 }, 15.25);
    expect(today.center).toEqual({ lng: -73.99, lat: 40.73 });
    expect(today.zoom).toBe(15.25);
    expect(today.log).toEqual(["jumpTo", "redraw"]);
  });

  it("the syncing guard stops a feedback loop through the follower", () => {
    const then = new FakeMap("then");
    const today = new FakeMap("today");
    const s = syncMaps(then, today);
    let seenSyncing = false;
    // Simulate a follower that re-enters the leader's move during its jump.
    today.onJump = () => {
      seenSyncing ||= s.syncing;
      then.move({ ...then.center }, then.zoom);
    };
    today.log = [];
    then.move({ lng: -73.95, lat: 40.78 }, 14);
    expect(today.log.filter((e) => e === "jumpTo")).toHaveLength(1);
    expect(seenSyncing).toBe(true);
    expect(s.syncing).toBe(false);
  });

  it("one ResizeObserver resizes both maps, then resyncs; dispose stops everything", () => {
    const then = new FakeMap("then");
    const today = new FakeMap("today");
    const log: string[] = [];
    then.log = log;
    today.log = log;
    const container = {} as Element;
    const s = syncMaps(then, today, { container, ResizeObserver: FakeObserver });
    const obs = FakeObserver.last!;
    expect(obs.observed).toEqual([container]);

    log.length = 0;
    obs.cb();
    expect(log).toEqual(["resize:today", "resize:then", "jumpTo", "redraw"]);

    s.dispose();
    expect(obs.disconnected).toBe(true);
    expect(then.moveListeners.size).toBe(0);
    log.length = 0;
    then.move({ lng: -74, lat: 40.7 }, 13);
    obs.cb();
    expect(log).toEqual([]);
  });
});
