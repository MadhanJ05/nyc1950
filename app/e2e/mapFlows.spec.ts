// E2E_Suite, the explore flows of the Map_App (nyc-map tasks 7.19, 9.17, 10.4, 11.5, 13.8, 14.4, 17.3, 19.1, 19.3; Requirements 35.1,
// 35.7, 35.9 to 35.12). Fixture_Mode at both Viewports: recorded tiles, the committed Map_Data, no network. Every camera
// lies inside the Fixture_Tile_Set coverage (the East Village Demo_Area and the Landmark_Fixture's Stuyvesant Town).
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { clickMapAt, jumpAndIdle, openMapMenuFor } from "../scripts/screens";
import { archiveTitlePhrase, lotName } from "../src/lib/photos/archive";
import { FALLBACK_TILE_BASE64 } from "../src/lib/tiles/fallback";
import { test, expect } from "./fixtures";

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const LOT_74 = { lon: -73.98664, lat: 40.72728 };
const LOT_331 = { lon: -73.9869574, lat: 40.7269656 };
const STUY = { id: "stuyvesant-town", lon: -73.978, lat: 40.732 };
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The resolver and the reader's Lookup routes; the line, strip, page and header image routes only show what is read.
const READER = /^\/api\/(resolve|reader\/(lookup|scan|read))\b/;

type Maps = { then: MapHandle };
type MapHandle = {
  project(p: [number, number]): { x: number; y: number };
  getCanvas(): HTMLCanvasElement;
  getZoom(): number;
  getCenter(): { lng: number; lat: number };
  getLayoutProperty(id: string, p: string): string | undefined;
  getSource(id: string): { tiles?: string[] } | undefined;
  queryRenderedFeatures(o?: { layers: string[] }): { properties: Record<string, unknown> }[];
  getLayer(id: string): unknown;
};

async function live(page: Page, path = "/"): Promise<void> {
  await page.goto(path, { waitUntil: "load" });
  if (path === "/") {
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    await page.keyboard.press("Shift"); // the first Map_Intent
  }
  await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 30_000 });
  await page.waitForFunction(() => Boolean((window as unknown as { __poMaps?: unknown }).__poMaps));
}

/**
 * Runs `f` in the page with the Fixture_Mode map handles (`window.__poMaps`) and `arg`, as a string expression (a
 * function cannot be passed to the page as an argument). `f` must be self-contained.
 */
function onMap<A, R>(page: Page, f: (maps: Maps, arg: A) => R, arg?: A): Promise<R> {
  return page.evaluate(`(${f.toString()})(window.__poMaps, ${JSON.stringify(arg ?? null)})`) as Promise<R>;
}

/** The requests of a page that reach the resolver or the reader. */
function readerRequests(page: Page): string[] {
  const out: string[] = [];
  page.context().on("request", (r) => {
    const p = new URL(r.url()).pathname;
    if (READER.test(p)) out.push(p);
  });
  return out;
}

for (const vp of VIEWPORTS) {
  test.describe(`at ${vp.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(vp);
    });

    // 7.19: Neighbourhood_Labels at zoom 13; a Landmark_Marker of the Landmark_Fixture opens its card; each layer off and on.
    test("neighbourhood labels at zoom 13, a landmark tap, and each layer off and on with the search overlay kept", { tag: "@world-main" }, async ({ page }) => {
      test.setTimeout(120_000);
      await live(page);
      await jumpAndIdle(page, -73.985, 40.727, 13);
      const names = await onMap(page, (m) => m.then.queryRenderedFeatures({ layers: ["neighbourhoods"] }).map((f) => String(f.properties.name_1950)));
      expect(names.length, "a Neighbourhood_Label at zoom 13").toBeGreaterThan(0);

      await jumpAndIdle(page, STUY.lon, STUY.lat, 16);
      await clickMapAt(page, STUY.lon, STUY.lat);
      const card = page.locator(`[data-landmark-card="${STUY.id}"]`);
      await expect(card.getByRole("heading", { level: 2 })).toHaveText(/^Stuyvesant Town/, { timeout: 15_000 });
      await card.getByRole("button", { name: "Close" }).click();

      // The search overlay of a record, then every layer switched off and on.
      await live(page, "/record/manhattan/74-E-7th-St");
      const searchLayers = ["search-district-line", "pin"];
      const before = await onMap(page, (m, ids: string[]) => ids.map((id) => m.then.getLayoutProperty(id, "visibility") ?? "visible"), searchLayers);
      await page.getByRole("button", { name: "Layers" }).click();
      const layerOf: Record<string, string> = { "1950 districts": "districts-explore", Landmarks: "landmark-dots", "Street names": "streets", Neighbourhoods: "neighbourhoods" };
      for (const [name, id] of Object.entries(layerOf)) {
        const box = page.getByRole("checkbox", { name });
        await box.uncheck();
        await expect.poll(() => onMap(page, (m, i: string) => m.then.getLayoutProperty(i, "visibility"), id)).toBe("none");
        expect(await onMap(page, (m, ids: string[]) => ids.map((i) => m.then.getLayoutProperty(i, "visibility") ?? "visible"), searchLayers)).toEqual(before);
        await box.check();
        await expect.poll(() => onMap(page, (m, i: string) => m.then.getLayoutProperty(i, "visibility"), id)).toBe("visible");
      }
      await expect(page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." })).toBeVisible();
    });

    // 9.17: What's here and Enter on the canvas reach the tap's card; a tap with no lot; the post-1950 lot; landmark=.
    test("What's here and Enter reach the same Place_Card, the no-lot and post-1950 cards, and a landmark= link", { tag: "@world-main" }, async ({ page }) => {
      test.setTimeout(120_000);
      const reads = readerRequests(page);
      await live(page);
      await jumpAndIdle(page, LOT_74.lon, LOT_74.lat, 17);
      await page.getByRole("button", { name: "What’s here?" }).click();
      const lot = page.locator('[data-place-card="lot"]');
      await expect(lot.getByRole("heading", { level: 2 })).toHaveText("74 East 7th Street", { timeout: 15_000 });
      await lot.getByRole("button", { name: "Close" }).click();
      // On a phone the card put the sheet at half and panned the lot's pin above it: back at peek, centred on the lot.
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      await jumpAndIdle(page, LOT_74.lon, LOT_74.lat, 17);
      await page.locator("[data-map-island] canvas").first().focus();
      await page.keyboard.press("Enter");
      await expect(lot.getByRole("heading", { level: 2 })).toHaveText("74 East 7th Street", { timeout: 15_000 });
      await lot.getByRole("button", { name: "Close" }).click();

      await jumpAndIdle(page, LOT_331.lon, LOT_331.lat, 17);
      await clickMapAt(page, LOT_331.lon, LOT_331.lat);
      await expect(lot).toContainText("This building went up in 2012, after the census.", { timeout: 15_000 });
      await lot.getByRole("button", { name: "Close" }).click();

      await jumpAndIdle(page, -73.9846, 40.7728, 15);
      await clickMapAt(page, -73.9846, 40.7728);
      const noLot = page.locator('[data-place-card="no_lot"]');
      await expect(noLot).toBeVisible({ timeout: 15_000 });
      await expect(noLot.getByRole("button", { name: /See who lived here/ })).toHaveCount(0);
      expect(reads, "no resolve, lookup, scan or read before a Place_Action").toEqual([]);

      await live(page, `/?at=${STUY.lat},${STUY.lon},16z&landmark=${STUY.id}`);
      await expect(page.locator(`[data-landmark-card="${STUY.id}"]`).getByRole("heading", { level: 2 })).toHaveText(/^Stuyvesant Town/, { timeout: 15_000 });
      expect(await onMap(page, (m) => m.then.getZoom())).toBeCloseTo(16, 1);
    });

    // 10.4 and 11.5: the typed Search ends on the Record_Panel; a Direct_Load reads nothing and flies nowhere; a tap on
    // the record and Back return to it unchanged.
    test("the Search ends on the Record_Panel, and a direct load reads nothing, flies nowhere and comes back from a card", { tag: "@world-main" }, async ({ page }) => {
      test.setTimeout(120_000);
      await live(page);
      const field = page.locator('input[name="address"]');
      await field.fill("74 E 7th St, Manhattan");
      await field.press("Enter");
      const heading = page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." });
      await expect(heading).toBeVisible({ timeout: 30_000 });
      // Req 17.13: said once, politely, when the map reached the Landing_Camera.
      await expect(page.locator('[data-map-moved][aria-live="polite"]')).toHaveText("Map moved to 74 E 7th St, district 31-533");
      // 8.10: the Landing_Camera shows district 31-533's overlay and the Pin.
      // (The outline is "search-district-line" below zoom 14 and "search-district-dash" from 14; the fill under both.)
      const count = (layers: string[]) => onMap(page, (m, ids: string[]) => m.then.queryRenderedFeatures({ layers: ids.filter((i) => m.then.getLayer(i)) }).length, layers);
      await expect.poll(() => count(["search-district-fill", "search-district-line", "search-district-dash"]), { message: "the 31-533 District_Overlay is drawn" }).toBeGreaterThan(0);
      await expect.poll(() => count(["pin", "pin-halo"]), { message: "the Pin is drawn" }).toBeGreaterThan(0);

      const reads = readerRequests(page);
      await live(page, "/record/manhattan/74-E-7th-St");
      await expect(heading).toBeVisible();
      const z0 = await onMap(page, (m) => m.then.getZoom());
      await page.waitForTimeout(1200);
      expect(await onMap(page, (m) => m.then.getZoom()), "no Flight after a direct load").toBeCloseTo(z0, 3);
      expect(reads, "a direct load of a cached record sends no resolve, lookup, scan or read").toEqual([]);
      const rows = await page.locator("[data-person]").count();

      await clickMapAt(page, LOT_74.lon, LOT_74.lat);
      const card = page.locator('[data-place-card="lot"]');
      await expect(card).toBeVisible({ timeout: 15_000 });
      await card.getByRole("button", { name: "Back to 74 East 7th Street" }).click();
      await expect(heading).toBeVisible();
      expect(await page.locator("[data-person]").count()).toBe(rows);

      // 11.2 (owner decision 27 Nov): a card opened on a record is one history entry; the browser's Back closes it.
      await clickMapAt(page, LOT_74.lon, LOT_74.lat);
      await expect(card).toBeVisible({ timeout: 15_000 });
      await page.goBack();
      await expect(card).toHaveCount(0);
      await expect(heading).toBeVisible();
      expect(new URL(page.url()).pathname).toBe("/record/manhattan/74-E-7th-St");
      expect(await page.locator("[data-person]").count()).toBe(rows);

      await live(page, "/record/manhattan/74-E-7th-St?at=40.72728,-73.98664,15z");
      expect(await onMap(page, (m) => m.then.getZoom()), "the Camera_URL camera wins").toBeCloseTo(15, 1);
      expect(reads).toEqual([]);
    });

    // nyc-map task 22 (30 Nov 2026; Req 22 as amended): the Year_Switch is 1924 and 1951 on the one map. No Today view,
    // no Compare_Slider or Layer_Tags, no second map, and no "Compare with today" on a Landmark_Card.
    test("the year switch swaps the one aerial, with no Today, no slider, no second map and no Compare", { tag: "@world-main" }, async ({ page }) => {
      test.setTimeout(120_000);
      await live(page);
      await jumpAndIdle(page, LOT_74.lon, LOT_74.lat, 16);
      await expect(page.getByRole("slider")).toHaveCount(0);
      await expect(page.locator("[data-map-today], [data-compare-slider]")).toHaveCount(0);
      expect(await onMap(page, (m) => Object.keys(m).sort()), "one map handle in Fixture_Mode").toEqual(["then"]);
      const tiles = (): Promise<string> => onMap(page, (m) => String(m.then.getSource("aerial")?.tiles?.[0] ?? ""));
      expect(await tiles()).toContain("/api/tiles/1951/");

      const year = (y: string) => page.locator("[data-year-switch] label", { hasText: y });
      await openMapMenuFor(page, "[data-year-switch] label"); // below 900 px the Year_Switch is in the Layers menu
      expect((await page.locator("[data-year-switch] label").allTextContents()).map((t) => t.trim())).toEqual(["1924", "1951"]);
      await year("1924").click();
      await expect(page.locator("[data-map-shell]")).toHaveAttribute("data-year", "1924");
      await expect.poll(tiles).toContain("/api/tiles/1924/");
      await year("1951").click();
      await expect(page.locator("[data-map-shell]")).toHaveAttribute("data-year", "1951");
      await expect.poll(tiles).toContain("/api/tiles/1951/");

      await live(page, `/?at=${STUY.lat},${STUY.lon},16z&landmark=${STUY.id}`);
      const card = page.locator(`[data-landmark-card="${STUY.id}"]`);
      await expect(card.getByRole("heading", { level: 2 })).toBeVisible();
      await expect(card.getByRole("button", { name: /compare/i })).toHaveCount(0);
    });
  });
}

// 25.7 (Req 63): the whole city. Zooming out stops where the five boroughs fit; the 1951 aerial covers them all and
// the 1924 one Manhattan alone (the credits say so); a tap in Brooklyn names the borough and offers no census search.
for (const vp of VIEWPORTS) {
  test(`at ${vp.width} px the map zooms out to the whole city, 1924 stays Manhattan's, and a Brooklyn tap names Brooklyn`, { tag: "@world-main" }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    await live(page);
    // Ask for far less than the limit: the island stops at the zoom where the city fits.
    await jumpAndIdle(page, -73.979506, 40.697142, 5);
    const at = (): Promise<{ zoom: number; min: number; west: number }> =>
      onMap(page, (m) => {
        const h = m.then as unknown as { getZoom(): number; getMinZoom(): number; getSource(id: string): { bounds?: number[] } };
        return { zoom: h.getZoom(), min: h.getMinZoom(), west: h.getSource("aerial")?.bounds?.[0] ?? 0 };
      });
    const city = await at();
    expect(city.zoom).toBeCloseTo(city.min, 2);
    expect(city.min).toBeLessThan(vp.width < 900 ? 9.5 : 10.5);
    expect(city.west, "the aerial reaches Staten Island").toBeLessThan(-74.25);
    // The 1924 survey is drawn for Manhattan only, and the credits say so.
    await openMapMenuFor(page, "[data-year-switch] label");
    await page.locator("[data-year-switch] label", { hasText: "1924" }).click();
    await expect(page.locator("[data-map-shell]")).toHaveAttribute("data-year", "1924");
    await expect(page.getByText("Aerial survey 1924 (Manhattan only)")).toBeVisible();
    await expect.poll(async () => (await at()).min, { message: "1924 zooms out only to Manhattan" }).toBeGreaterThan(city.min + 0.5);
    expect(await onMap(page, (m) => JSON.stringify((m.then as unknown as { getFilter(id: string): unknown }).getFilter("coverage-outside")))).toContain("1924");
    await page.locator("[data-year-switch] label", { hasText: "1951" }).click();
    await expect(page.locator("[data-map-shell]")).toHaveAttribute("data-year", "1951");
    if (vp.width < 900) await page.keyboard.press("Escape"); // close the Layers menu before tapping the map
    // A tap in Park Slope, on the whole-city view.
    await jumpAndIdle(page, -73.979506, 40.697142, 5);
    await clickMapAt(page, -73.98, 40.672);
    const card = page.locator('[data-place-card="outside"]');
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Brooklyn", { timeout: 15_000 });
    await expect(card).toContainText("The 1950 census on this map covers Manhattan only.");
    await expect(card.getByRole("button", { name: /See who lived here/ })).toHaveCount(0);
  });
}

// 23.5 (Req 62.3 to 62.6): tap a building, see it in 1939–41; the whole photo in a dialog that Escape closes alone; a
// condominium lot (no 1940 number) says it has no photo. Fixture_Mode serves the recorded Fixture_Photo_Set.
for (const vp of VIEWPORTS) {
  test(`at ${vp.width} px a tap shows the lot's 1939–41 photo, which opens whole, and a lot with none says so`, { tag: "@world-main" }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    const photos: string[] = [];
    page.on("response", (r) => {
      const u = new URL(r.url());
      if (u.pathname === "/api/photo") photos.push(`${u.search} ${r.status()}`);
    });
    await live(page);
    await jumpAndIdle(page, LOT_74.lon, LOT_74.lat, 17);
    await clickMapAt(page, LOT_74.lon, LOT_74.lat);
    const card = page.locator('[data-place-card="lot"]');
    const heading = card.getByRole("heading", { level: 2 });
    await expect(heading).toHaveText("74 East 7th Street", { timeout: 15_000 });
    const photo = card.locator('[data-lot-photo="loaded"]');
    await expect(photo).toBeAttached({ timeout: 15_000 });
    const img = photo.locator("img");
    await expect(img).toHaveAttribute("alt", "74 East 7th Street, photographed by the city tax department, 1939–41");
    expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(900);
    await expect(photo).toContainText("Photographed 1939–41 · Courtesy of the Municipal Archives, City of New York");
    // In a 4:3 frame, above the heading from 900 px and under it in the Bottom_Sheet (the name first at half height).
    const frame = photo.locator("[data-lot-photo-open]");
    const [fb, hb] = [await frame.boundingBox(), await heading.boundingBox()];
    expect(fb && hb && (vp.width >= 900 ? fb.y + fb.height <= hb.y : hb.y + hb.height <= fb.y)).toBe(true);
    expect(fb!.width / fb!.height).toBeCloseTo(4 / 3, 1);

    await frame.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Block 448, Lot 21, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York");
    await expect(dialog.getByRole("link", { name: "See this photo at the Municipal Archives" })).toHaveAttribute("href", "https://nycrecords.access.preservica.com/?s=nynyma_rec0040_1_00448_0021%2A");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeVisible();
    await expect(frame).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    await live(page, "/?at=40.72175,-73.98802,17z&place=1004127501");
    await expect(page.locator('[data-place-card="lot"] [data-lot-photo="none"]')).toHaveText("No 1940 photo for this lot", { timeout: 15_000 });

    // 28: a Landmark's own 1939–41 photo on its Landmark_Card (the Hotel Astor's 1940 lot, which no longer exists).
    await live(page, `/?at=${STUY.lat},${STUY.lon},16z&landmark=hotel-astor`);
    const lm = page.locator('[data-landmark-card="hotel-astor"]');
    await expect(lm.getByRole("heading", { level: 2 })).toHaveText("Hotel Astor", { timeout: 15_000 });
    const lmPhoto = lm.locator('[data-lot-photo="loaded"]');
    await expect(lmPhoto).toBeAttached({ timeout: 15_000 });
    await expect(lmPhoto.locator("img")).toHaveAttribute("alt", "Hotel Astor, photographed by the city tax department, 1939–41");
    // One link per source article, though the table cites the article twice (built 1905; razed 1967).
    await expect(lm.getByRole("link", { name: "Hotel Astor — Wikipedia" })).toHaveCount(1);

    // 30 (Req 67.4): Walk the block from the Hotel Astor's photo. Next building shows the next lot of the recorded
    // listing (block 1016) by its 1940 address; Escape gives focus back to "Walk the block".
    // The listing is stored unsigned (lot, record, title); the Block_Route signs it on the way out.
    const listing = JSON.parse(readFileSync(join(APP_DIR, "tests", "fixtures", "blocks", "1-01016.json"), "utf8")) as {
      lots: { lot: number; title: string | null }[];
    };
    const at = listing.lots.findIndex((l) => l.lot === 36);
    expect(at, "the Hotel Astor's lot is in the recorded listing").toBeGreaterThanOrEqual(0);
    const after = listing.lots[(at + 1) % listing.lots.length];
    const afterBbl = `101016${String(after.lot).padStart(4, "0")}`;
    const walkOpen = lm.locator("[data-walk-open]");
    await walkOpen.click();
    const walk = page.locator('[data-block-walk="ready"]');
    await expect(walk).toBeVisible({ timeout: 15_000 });
    await expect(walk.locator("[data-walk-position]")).toHaveText(`Lot 36 · ${at + 1} of ${listing.lots.length} on block 1016`);
    await walk.getByRole("button", { name: "Next building" }).click();
    await expect(walk.locator("[data-walk-heading]")).toHaveText(archiveTitlePhrase(after.title) ?? lotName(afterBbl));
    await expect(walk.locator('[data-walk-index][aria-current="true"]')).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-block-walk]")).toHaveCount(0);
    await expect(walkOpen).toBeFocused();
    expect(photos).toContain("?bbl=1004480021&v=2 200");
    expect(photos).toContain("?bbl=1004127501&v=2 404");
    expect(photos).toContain("?bbl=1010160036&v=2 200");
  });
}

// 27 (Req 62, amended 1 Dec 2026): a tap in another borough finds its tax lot (GeoSearch, recorded in Fixture_Mode) and
// shows its 1939–41 photo under the Archives' 1940 title, with no census action; a lot with no photo says so.
for (const vp of VIEWPORTS) {
  test(`at ${vp.width} px a tap in Brooklyn shows the lot's 1940 photo under its 1940 address, and a Queens lot with none says so`, { tag: "@world-main" }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    const photos: string[] = [];
    page.on("response", (r) => {
      const u = new URL(r.url());
      if (u.pathname === "/api/photo") photos.push(`${u.searchParams.get("bbl")} ${u.searchParams.has("meta") ? "meta" : "photo"} ${r.status()}`);
    });
    await live(page);
    const BK = { lat: 40.6862, lon: -73.9442 };
    await jumpAndIdle(page, BK.lon, BK.lat, 17);
    await clickMapAt(page, BK.lon, BK.lat);
    const card = page.locator('[data-place-card="outside"]');
    const heading = card.getByRole("heading", { level: 2 });
    await expect(heading).toHaveText("343 Tompkins Avenue", { timeout: 15_000 });
    await expect(card).toContainText("Brooklyn");
    await expect(card).toContainText("The 1950 census on this map covers Manhattan only.");
    const photo = card.locator('[data-lot-photo="loaded"]');
    await expect(photo).toBeAttached({ timeout: 15_000 });
    await expect(photo.locator("img")).toHaveAttribute("alt", "343 Tompkins Avenue, photographed by the city tax department, 1939–41");
    await expect(card.getByRole("button", { name: /See who lived here/ })).toHaveCount(0);
    await photo.locator("[data-lot-photo-open]").click();
    await expect(page.getByRole("dialog")).toContainText("Brooklyn, Block 1820, Lot 9, 1940s Tax Department photographs");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    const QN = { lat: 40.7043, lon: -73.903 };
    await jumpAndIdle(page, QN.lon, QN.lat, 17);
    await clickMapAt(page, QN.lon, QN.lat);
    await expect(page.locator('[data-place-card="outside"]').getByRole("heading", { level: 2 })).toHaveText("Block 3481, Lot 53", { timeout: 15_000 });
    await expect(page.locator('[data-place-card="outside"] [data-lot-photo="none"]')).toHaveText("No 1940 photo for this lot");
    expect(photos).toEqual(expect.arrayContaining(["3018200009 meta 200", "3018200009 photo 200", "4034810053 meta 404"]));
    expect(photos.filter((p) => p.startsWith("4034810053 photo"))).toEqual([]);
  });
}

// 23.5 (Req 62.4): the server-rendered Map_Record shows the lot's photo under its heading, in the server HTML.
test("the server-rendered Map_Record shows the lot's 1939–41 photo under its heading", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(90_000);
  const html = await (await page.request.get("/record/manhattan/74-E-7th-St")).text();
  expect(html).toContain('src="/api/photo?bbl=1004480021&amp;v=2"');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/record/manhattan/74-E-7th-St", { waitUntil: "load" });
  const panel = page.locator("[data-record-panel]");
  const photo = panel.locator('[data-lot-photo="loaded"]');
  await expect(photo).toBeVisible({ timeout: 15_000 });
  const [hb, pb] = [await panel.getByRole("heading", { level: 1 }).boundingBox(), await photo.boundingBox()];
  expect(hb && pb && hb.y + hb.height <= pb.y).toBe(true);
});

// 14.4 at 390 px: the sheet by keyboard, a tap opening the Place_Card in the half sheet with the Place_Pin above it, and
// the Place_Action ending on the Record_Panel in the sheet.
test("at 390 px the Bottom_Sheet moves by keyboard and a tap goes from the Place_Card to the record in the sheet", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await live(page);
  const handle = page.getByRole("button", { name: /^Show (more|less)$/ });
  await handle.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await jumpAndIdle(page, LOT_74.lon, LOT_74.lat, 17);
  await clickMapAt(page, LOT_74.lon, LOT_74.lat);
  const card = page.locator('[data-place-card="lot"]');
  await expect(card).toBeVisible({ timeout: 15_000 });
  // The sheet goes to half (its top at the middle of the 844 px viewport) and the Place_Pin sits above its top edge.
  const sheetTopNow = () => page.locator("[data-panel-slot]").evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await expect.poll(sheetTopNow, { message: "the Bottom_Sheet at half" }).toBe(422);
  const sheetTop = await sheetTopNow();
  // The Place_Pin (drawn at the lot's centroid) is rendered whole between the search band and the sheet's top edge.
  await expect
    .poll(() => onMap(page, (m, top: number) => m.then.queryRenderedFeatures([[0, 80], [390, top - 12]] as never).filter((f) => (f as unknown as { layer: { id: string } }).layer.id === "place-pin").length, sheetTop), { message: "the Place_Pin above the sheet" })
    .toBeGreaterThan(0);
  await card.getByRole("button", { name: /See who lived here in April 1950/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." })).toBeVisible({ timeout: 30_000 });
});

// 19.1: the Tile_Proxy answering every tile with a Fallback_Tile (HTTP 200, `X-Tile-Fallback: 1`): the Map_Notice
// shows and the Record_Panel is unchanged.
test("with every tile a Fallback_Tile, a Map_Record shows the Map_Notice and its Record_Panel unchanged", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const png = Buffer.from(FALLBACK_TILE_BASE64, "base64");
  await page.route("**/api/tiles/**", (r) => r.fulfill({ status: 200, body: png, headers: { "content-type": "image/png", "x-tile-fallback": "1" } }));
  await page.goto("/record/manhattan/74-E-7th-St", { waitUntil: "load" });
  const heading = page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." });
  await expect(heading).toBeVisible();
  await expect(page.locator('[data-map-notice="shown"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-person]")).toHaveCount(10);
  await expect(heading).toBeVisible();
});

// 17.3 (Req 29.12): no layout shift while a card opens and while the Layers_Control opens and closes, on Map_Home,
// the Map_Record and the Map_Exhibition: the sum of `layout-shift` entries is exactly 0, the shifting nodes named if not.
async function watchShifts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __shifts: { value: number; nodes: string[] }[] };
    w.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node?: Element }[] }[]) {
        // As CLS counts them: a shift within 500 ms of the visitor's input is not one.
        if (!e.hadRecentInput) w.__shifts.push({ value: e.value, nodes: (e.sources ?? []).map((s) => (s.node ? `${s.node.nodeName}.${(s.node as Element).className}` : "?")) });
      }
    }).observe({ type: "layout-shift", buffered: false });
  });
}
const shifts = (page: Page) => page.evaluate(() => (window as unknown as { __shifts: { value: number; nodes: string[] }[] }).__shifts);

for (const vp of VIEWPORTS) {
  for (const path of ["/", "/record/manhattan/74-E-7th-St", "/erased/san-juan-hill"]) {
    test(`at ${vp.width} px on ${path} a card and the Layers_Control open with no layout shift`, { tag: "@world-main" }, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize(vp);
      await live(page, path);
      await page.waitForTimeout(800);
      await watchShifts(page);
      await page.getByRole("button", { name: "Layers" }).click();
      await expect(page.getByRole("group", { name: "Map layers" })).toBeVisible();
      await page.keyboard.press("Escape");
      // The lot about 100 px below the visible centre: on the Map_Exhibition the Divider starts at 50, so its handle
      // covers the centre itself.
      await jumpAndIdle(page, LOT_74.lon, LOT_74.lat + 0.0008, 17);
      await clickMapAt(page, LOT_74.lon, LOT_74.lat);
      await expect(page.locator('[data-place-card="lot"]')).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(500);
      const list = await shifts(page);
      expect(list.reduce((a, s) => a + s.value, 0), JSON.stringify(list)).toBe(0);
    });
  }
}

// 8.10 (Req 55.3): "Search again" has its own space: its box overlaps no other element of the Partial_Answer.
for (const vp of VIEWPORTS) {
  test(`at ${vp.width} px "Search again" touches no other element`, { tag: "@world-main" }, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto("/record/boston/17-Kenwood-St", { waitUntil: "load" });
    const retry = page.locator("[data-partial-retry]");
    await expect(retry).toBeVisible({ timeout: 30_000 });
    const hits = await retry.evaluate((btn) => {
      const a = btn.getBoundingClientRect();
      const out: string[] = [];
      for (const el of btn.closest("[data-answer]")!.querySelectorAll("*")) {
        if (el === btn || el.contains(btn) || btn.contains(el) || !(el as HTMLElement).checkVisibility?.()) continue;
        const b = el.getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 0 && h > 0) out.push(`${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`);
      }
      return { hits: out, w: a.width, h: a.height };
    });
    expect(hits.hits).toEqual([]);
    expect(Math.min(hits.w, hits.h)).toBeGreaterThanOrEqual(44);
  });
}
