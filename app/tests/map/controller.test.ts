// The MapController (nyc-map task 5.2; Req 17.12, 17.15, 37.2). Pure: no DOM, no MapLibre.
import { describe, expect, it, vi } from "vitest";
import {
  type Card,
  createMapController,
  DEFAULT_TOGGLES,
  EMPTY_OVERLAY,
  type MapState,
  type SearchOverlay,
} from "../../src/lib/map/controller";

const HOME = { lon: -73.97665, lat: 40.75422, zoom: 12.06 };
const OVERLAY: SearchOverlay = {
  districts: [{ ed: "31-1234", sides: ["E 7th St"], geometry: null }],
  pin: { lon: -73.986638, lat: 40.727296, estimated: false, tag: "74 E 7th St" },
  vanished: null,
};
const CARD: Card = { kind: "landmark", id: "cooper-union", openedBy: "tap" };

describe("MapController", () => {
  it("starts with the design defaults", () => {
    const s = createMapController({ camera: HOME }).getState();
    expect(s).toMatchObject({
      camera: HOME,
      flying: false,
      then: "1951",
      yearView: "1951",
      divider: 78,
      sheet: "peek",
      overlay: EMPTY_OVERLAY,
      notice: null,
      toggles: DEFAULT_TOGGLES,
      card: { kind: "none" },
      firstFrame: false,
    });
    expect(Object.values(s.toggles).every(Boolean)).toBe(true);
    expect(Object.values(s.health).every((h) => h === "ok")).toBe(true);
    expect(createMapController({ camera: HOME, divider: 50 }).getState().divider).toBe(50);
  });

  it("visitor camera events change only the explore state, never the search state", () => {
    const c = createMapController({ camera: HOME });
    c.setOverlay(OVERLAY);
    c.setNotice("The 1951 photograph is below");
    c.openCard(CARD);
    c.setSheet("half");
    const before = c.getState();
    const search = vi.fn();
    const unsubs = (["overlay", "notice", "card", "sheet", "toggles", "health", "then", "yearView", "divider"] as const).map(
      (k) => c.subscribeTo((s: MapState) => s[k], search),
    );
    const all = vi.fn();
    c.subscribe(all);

    for (let i = 1; i <= 20; i++) c.noteCamera({ lon: HOME.lon + i * 1e-3, lat: HOME.lat - i * 1e-3, zoom: 12 + i / 10 });

    const after = c.getState();
    expect(search).not.toHaveBeenCalled();
    expect(all).toHaveBeenCalledTimes(20);
    expect(after.camera).toEqual({ lon: HOME.lon + 0.02, lat: HOME.lat - 0.02, zoom: 14 });
    for (const k of ["overlay", "notice", "card", "sheet", "toggles", "health"] as const) expect(after[k]).toBe(before[k]);
    unsubs.forEach((u) => u());
  });

  it("flyTo sends a request to the island and the camera stop ends the Flight", () => {
    const c = createMapController({ camera: HOME });
    const req = vi.fn();
    c.onFlyRequest(req);
    const landing = { lon: -73.986638, lat: 40.727296, zoom: 17 };
    c.flyTo(landing, { reducedMotion: true });
    expect(req).toHaveBeenCalledWith({ camera: landing, options: { reducedMotion: true }, seq: 1 });
    expect(c.getState().flying).toBe(true);
    expect(c.getState().camera).toEqual(HOME);
    c.noteCamera(landing);
    expect(c.getState()).toMatchObject({ flying: false, camera: landing });
    c.flyTo({ lon: Number.NaN, lat: 0, zoom: 1 }, { reducedMotion: false });
    expect(req).toHaveBeenCalledTimes(1);
  });

  it("toggles, health, card, divider and first frame transitions", () => {
    const c = createMapController({ camera: HOME });
    const all = vi.fn();
    c.subscribe(all);
    c.setToggle("districts", false);
    c.setToggle("districts", false);
    expect(c.getState().toggles).toEqual({ ...DEFAULT_TOGGLES, districts: false });
    c.setHealth("streets", "unavailable");
    expect(c.getState().health.streets).toBe("unavailable");
    c.openCard(CARD);
    expect(c.getState().card).toBe(CARD);
    c.closeCard();
    expect(c.getState().card).toEqual({ kind: "none" });
    c.setDivider(140);
    expect(c.getState().divider).toBe(100);
    c.setDivider(-3);
    expect(c.getState().divider).toBe(0);
    c.setFirstFrame();
    c.setFirstFrame();
    expect(c.getState().firstFrame).toBe(true);
    // No-op writes notify nobody: 2 toggles→1, health, open, close, 2 dividers, first frame.
    expect(all).toHaveBeenCalledTimes(7);
  });

  it("unsubscribe stops notifications", () => {
    const c = createMapController({ camera: HOME });
    const fn = vi.fn();
    const off = c.subscribe(fn);
    off();
    c.setThen("1924");
    expect(fn).not.toHaveBeenCalled();
    expect(c.getState().then).toBe("1924");
  });
});
