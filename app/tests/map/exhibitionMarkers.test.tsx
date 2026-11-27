// @vitest-environment jsdom
// The Exhibition_Markers (nyc-map task 15.2; Requirements 24.5, 24.6, 27.6, 27.8), tested on a stubbed scan set: the
// San Juan Hill pre-read is a paid run the owner has not approved, so no Page_Scan of the Showcase_EDs is cached.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExhibitionMarkers } from "@/components/map/BaseSwitch";
import { exhibitionMarkersFor, offlineCache } from "@/lib/content/exhibitionPositions";
import { buildStreetIndex, type ShowcaseEd } from "@/lib/content/streetIndex";
import { createMapController } from "@/lib/map/controller";
import { exhibitionMarkers, markerKey, markerName } from "@/lib/map/exhibitionMarkers";
import { createReaderCache } from "@/lib/reader/cache";
import { MemoryKv } from "@/lib/reader/kv/memory";
import type { PageIndex } from "@/lib/reader/pageIndex";
import type { GeographiesEntry } from "@/lib/resolver/geocodeCache";

afterEach(cleanup);

const district: ShowcaseEd = { ed: "31-345", boundary: "Bounded by W. 61st; Amsterdam Ave.", sides: ["W. 61st", "Amsterdam Ave."] };
const pageIndex: PageIndex = { has: () => true, pages: (_c, ed) => [{ ed, file: "p1.jpg", folder: "f", image_index: 1 }], page: () => undefined };
const aliases = { manhattan: [], boston: [] };

async function stubbedIndex(scanned: boolean) {
  const cache = createReaderCache(new MemoryKv());
  if (scanned) {
    await cache.putScan({ ed: "31-345", file: "p1.jpg" }, {
      v: 1,
      entries: [
        { line: 1, house_number: "114", unit: "", street: "W. 61st St", confidence: "high" },
        { line: 2, house_number: "112", unit: "", street: "W. 61st St", confidence: "high" },
        { line: 3, house_number: "60", unit: "", street: "Amsterdam Ave.", confidence: "high" },
      ],
    });
  }
  return buildStreetIndex({ city: "manhattan", districts: [district], pageIndex, cache, aliases });
}

describe("exhibitionMarkers (pure)", () => {
  it("makes one marker per house with a position, in Street_Index order, named '{house} {street}, record'", async () => {
    const index = await stubbedIndex(true);
    const positions = new Map<string, [number, number]>([
      [markerKey("112", "W. 61st"), [-73.986, 40.771]],
      [markerKey("114", "W. 61st"), [-73.9862, 40.7712]],
      // 60 Amsterdam Ave. has no position: no marker
    ]);
    const markers = exhibitionMarkers(index, positions);
    const order = index.streets.flatMap((s) => s.houses.map((h) => `${h.house} ${s.display}`)).filter((k) => !k.startsWith("60 "));
    expect(markers.map((m) => `${m.house} ${m.street}`)).toEqual(order);
    expect(markers.map(markerName)).toEqual(["112 W. 61st, record", "114 W. 61st, record"]);
    for (const m of markers) expect(m.href).toBe(index.streets.flatMap((s) => s.houses).find((h) => h.house === m.house)!.href);
  });

  it("makes none while no Page_Scan of the Showcase_EDs is cached (Req 24.6)", async () => {
    const index = await stubbedIndex(false);
    expect(index.anyCached).toBe(false);
    expect(exhibitionMarkers(index, new Map([[markerKey("112", "W. 61st"), [-73.986, 40.771]]]))).toEqual([]);
  });
});

describe("the offline positions", () => {
  const hit: GeographiesEntry = { kind: "geographies", v: 1, request: { street: "1 A St", city: "New York", state: "NY", zip: null }, matches: [] };

  it("reads a cached entry as it is, a miss as a geocoder answer with no match, and writes nothing", async () => {
    const puts: string[] = [];
    const c = offlineCache({ get: async (k) => (k === "HIT" ? hit : null), put: async (k) => void puts.push(k) });
    expect(await c.get("HIT")).toBe(hit);
    expect((await c.get("MISS"))?.matches).toEqual([]);
    await c.put("MISS", hit);
    expect(puts).toEqual([]);
    const broken = offlineCache({ get: () => Promise.reject(new Error("down")), put: async () => {} });
    expect((await broken.get("X"))?.matches).toEqual([]);
  });

  it("makes no resolver call for a Street_Index with no house", async () => {
    const fail = () => Promise.reject(new Error("must not be called"));
    const index = await stubbedIndex(false);
    expect(await exhibitionMarkersFor(index, { dataset: fail, coverage: fail, cache: { get: fail, put: fail } })).toEqual([]);
  });
});

describe("<ExhibitionMarkers>", () => {
  function fakeMap() {
    const handlers = new Set<() => void>();
    return {
      project: ([lon, lat]: [number, number]) => ({ x: (lon + 74) * 10_000, y: (40.8 - lat) * 10_000 }),
      on: (_e: string, f: () => void) => handlers.add(f),
      off: (_e: string, f: () => void) => handlers.delete(f),
      handlers,
    };
  }

  it("draws a link per marker, house number only, in order, placed over the map, and none without markers", async () => {
    const index = await stubbedIndex(true);
    const markers = exhibitionMarkers(index, new Map([
      [markerKey("112", "W. 61st"), [-73.986, 40.771]],
      [markerKey("114", "W. 61st"), [-73.9862, 40.7712]],
    ]));
    const controller = createMapController({ camera: { lon: -73.986, lat: 40.771, zoom: 16 } });
    const map = fakeMap();
    const { container } = render(<ExhibitionMarkers controller={controller} map={map as never} />);
    expect(container.querySelector("[data-exhibition-marker]")).toBeNull();
    act(() => controller.setOverlay({ districts: [], pin: null, vanished: null, markers }));
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a[data-exhibition-marker]")];
    expect(links.map((a) => a.getAttribute("aria-label"))).toEqual(["112 W. 61st, record", "114 W. 61st, record"]);
    expect(links.map((a) => a.textContent)).toEqual(["112", "114"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(markers.map((m) => m.href));
    expect(links[0].style.transform).toContain("translate3d(");
    expect(map.handlers.size).toBe(1);
    act(() => controller.setOverlay({ districts: [], pin: null, vanished: null }));
    expect(container.querySelector("[data-exhibition-marker]")).toBeNull();
    expect(map.handlers.size).toBe(0);
  });
});
