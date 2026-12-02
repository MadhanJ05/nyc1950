// E2E_Suite, explore by labels (nyc-map task 6.18; Req 35.9, 35.11, 35.12).
//   At both Viewports: Map_Home is panned and zoomed by pointer and keyboard; the Avenue_Labels are rendered at zoom 13
//   and the Street_Labels at zoom 16 in the East Village (checked with `queryRenderedFeatures` on the `then` map, which
//   Fixture_Mode builds expose as `window.__poMaps`); every /map-data/ and /map-glyphs/ request answers 200 from our own
//   origin; no request leaves the local server. Its own file because flows.spec.ts is keyboard-only.
import type { Page } from "@playwright/test";
import { clickMapAt, isLocalUrl, jumpAndIdle, openMapMenuFor } from "../scripts/screens";
import { test, expect } from "./fixtures";

type Rendered = { properties: Record<string, string> }[];

async function rendered(page: Page, layers: string[]): Promise<Rendered> {
  return page.evaluate((ids) => {
    const map = (window as unknown as { __poMaps: { then: { queryRenderedFeatures(o: object): { properties: Record<string, string> }[] } } }).__poMaps.then;
    return map.queryRenderedFeatures({ layers: ids }).map((f) => ({ properties: f.properties }));
  }, layers);
}

for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`explore by labels at ${vp.width} px: 1950 avenue names at zoom 13 and street names at zoom 16`, { tag: "@world-main" }, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    const data: { url: string; status: number }[] = [];
    const foreign: string[] = [];
    context.on("request", (r) => {
      if (!isLocalUrl(r.url())) foreign.push(r.url());
    });
    context.on("response", (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith("/map-data/") || p.startsWith("/map-glyphs/")) data.push({ url: r.url(), status: r.status() });
    });

    await page.goto("/", { waitUntil: "load" });
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    await page.keyboard.press("Shift"); // the first Map_Intent
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });

    // Pan and zoom by pointer and keyboard (the full input matrix is in mapHome.spec.ts).
    const desktop = vp.width >= 900;
    const cx = desktop ? 424 + (vp.width - 424) / 2 : vp.width / 2;
    const cy = desktop ? vp.height / 2 : 72 + (vp.height - 72 - 132) / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, -300);
    await page.mouse.down();
    await page.mouse.move(cx - 80, cy - 40, { steps: 6 });
    await page.mouse.up();
    await page.locator("[data-map-island] canvas").first().focus();
    await page.keyboard.press("Equal");
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(800);

    // Zoom 13, Midtown: Avenue_Labels only, with 1950 names.
    await jumpAndIdle(page, -73.9772, 40.754, 13);
    const avenues = await rendered(page, ["avenues"]);
    expect(avenues.length, "Avenue_Labels at zoom 13").toBeGreaterThan(5);
    const avenueNames = new Set(avenues.map((f) => f.properties.n));
    expect([...avenueNames].some((n) => /Ave|Broadway|Avenue of the Americas/.test(n)), [...avenueNames].join(", ")).toBe(true);
    expect(await rendered(page, ["streets"]), "no Street_Labels below zoom 15").toEqual([]);

    // Zoom 16, the East Village: Street_Labels.
    await jumpAndIdle(page, -73.986638, 40.727296, 16);
    const streets = await rendered(page, ["streets", "streets-sides"]);
    const names = new Set(streets.map((f) => f.properties.n));
    expect(names.size, [...names].join(", ")).toBeGreaterThan(3);
    expect([...names].some((n) => /E 7th St|E 6th St|1st Ave|2nd Ave|Avenue A|St Marks Pl/.test(n)), [...names].join(", ")).toBe(true);

    // The Label_Hierarchy (nyc-map task 26, Req 64): places of 1950 at 16, house numbers at 18, Brooklyn's 1950
    // neighbourhoods at 12 and the five boroughs (Richmond among them) at the zoom-out limit.
    expect((await rendered(page, ["place-labels"])).length, "places of 1950 at zoom 16").toBeGreaterThan(0);
    await jumpAndIdle(page, -73.98663, 40.72716, 18);
    const numbers = (await rendered(page, ["house-numbers"])).map((f) => f.properties.n);
    expect(numbers.length, "house numbers at zoom 18").toBeGreaterThan(5);
    await jumpAndIdle(page, -73.955, 40.665, 12);
    const brooklyn = new Set((await rendered(page, ["names-nb"])).map((f) => f.properties.n));
    expect([...brooklyn].some((n) => /Crown Heights|Park Slope|Flatbush|Bedford-Stuyvesant|Prospect Heights/.test(n)), [...brooklyn].join(", ")).toBe(true);
    await jumpAndIdle(page, -73.9795, 40.697, 8.5);
    const boroughs = new Set((await rendered(page, ["names-borough"])).map((f) => f.properties.n));
    expect([...boroughs].filter((n) => /^(Manhattan|Brooklyn|Queens|The Bronx|Richmond)$/.test(n)).length, [...boroughs].join(", ")).toBeGreaterThanOrEqual(4);

    expect(data.length, "Map_Data and glyph requests").toBeGreaterThan(0);
    for (const d of data) {
      expect(d.status, d.url).toBe(200);
      expect(isLocalUrl(d.url), d.url).toBe(true);
    }
    expect(foreign, "requests that left the local server").toEqual([]);
  });
}

// Property 38 (nyc-map task 6B.8): after the switch to Map no /api/tiles request is made, and the URL carries base=map.
for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`the drawn map at ${vp.width} px makes no tile request after the switch to Map`, { tag: "@world-main" }, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(vp);
    await page.goto("/", { waitUntil: "load" });
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    await page.keyboard.press("Shift");
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
    await openMapMenuFor(page, '[data-map-control="base"] button[data-base="map"]'); // below 900 px it is in the Layers menu
    await page.locator('[data-map-control="base"] button[data-base="map"]').click();
    await page.waitForTimeout(600); // the 300 ms cross-fade, then the raster layer is hidden
    const tiles: string[] = [];
    context.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/api/tiles/")) tiles.push(r.url());
    });
    await jumpAndIdle(page, -73.986638, 40.727296, 16);
    await jumpAndIdle(page, -73.9772, 40.754, 13);
    expect(tiles, "tile requests in Map").toEqual([]);
    expect(new URL(page.url()).searchParams.get("base")).toBe("map");
    const drawn = await rendered(page, ["map-water", "map-land", "map-avenue"]);
    expect(drawn.length, "Drawn_Map features rendered").toBeGreaterThan(0);
  });
}

// Tap anything (nyc-map task 9.17): a tap on the lot of 74 E 7th St opens its Place_Card (built 1897, district 31-533);
// nothing reads the census before the Place_Action; the action runs the typed Search and ends on the Record_Panel.
for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`tap a building at ${vp.width} px: Place_Card, then the household of April 1950`, { tag: "@world-main" }, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    const reads: string[] = [];
    const resolves: string[] = [];
    context.on("request", (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith("/api/reader/")) reads.push(p);
      if (p === "/api/resolve") resolves.push(r.url());
    });
    await page.goto("/", { waitUntil: "load" });
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    await page.keyboard.press("Shift");
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
    await jumpAndIdle(page, -73.986638, 40.727296, 17);
    await clickMapAt(page, -73.98664, 40.72728);
    const card = page.locator('[data-place-card="lot"]');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("74 East 7th Street");
    await expect(card).toContainText("Built 1897 (NYC PLUTO)");
    await expect(card).toContainText("In 1950: district 31-533");
    await expect(card.getByRole("button", { name: /See who lived here in April 1950/ })).toHaveCount(1);
    expect(reads, "no census read before the Place_Action").toEqual([]);
    expect(resolves, "no resolve before the Place_Action").toEqual([]);
    await card.getByRole("button", { name: /See who lived here in April 1950/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." })).toBeVisible({ timeout: 30_000 });
    expect(resolves.length, "one resolve, the typed Search's").toBe(1);
  });
}

// San Juan Hill as the Map_Exhibition (nyc-map tasks 15.1, 15.3, 15.6; Req 24.1 to 24.3, 24.9): the Exhibition_Text and
// Street_Index in the Panel, the map live beside it with the Divider at 50; a tap opens a card with "Back to San Juan
// Hill", which brings the Exhibition_Text back at the scroll position the visitor left.
for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`the Map_Exhibition at ${vp.width} px: Street_Index, a tap, then Back to San Juan Hill`, { tag: "@world-main" }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(vp);
    await page.goto("/erased/san-juan-hill", { waitUntil: "load" });
    await expect(page.locator("[data-street-index]")).toBeAttached();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("San Juan Hill");
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 30_000 });
    // No Compare_Slider since 30 Nov 2026 (nyc-map task 22): the exhibition shows 1951 alone.
    await expect(page.getByRole("slider")).toHaveCount(0);
    // The live chunk (the tap handler) is attached once it has named the region (task 16.1).
    await expect(page.getByRole("region", { name: "Aerial map of San Juan Hill, 1951" })).toBeAttached({ timeout: 15_000 });
    // Scroll the Panel content, as a reader would, then tap the map above the Panel or Bottom_Sheet.
    const before = await page.evaluate(() => {
      let el: Element | null = document.querySelector("[data-panel-content]")?.parentElement ?? null;
      for (; el; el = el.parentElement) {
        const o = getComputedStyle(el).overflowY;
        if ((o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight) break;
      }
      const s = el ?? document.scrollingElement!;
      s.scrollTo({ top: 240, behavior: "instant" });
      (window as unknown as { __scroller: Element }).__scroller = s;
      return s.scrollTop;
    });
    expect(before, "the Panel scrolled").toBeGreaterThan(0);
    await page.mouse.click(vp.width >= 900 ? 900 : vp.width / 2, Math.round(vp.height * 0.22));
    const card = page.locator('[data-place-card]:not([data-place-card="pending"]), [data-landmark-card]');
    await expect(card.first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-panel-content]")).toBeHidden();
    await page.getByRole("button", { name: "Back to San Juan Hill" }).click();
    await expect(page.locator("[data-street-index]")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __scroller: Element }).__scroller.scrollTop), { message: "the Exhibition_Text is back where it was" })
      .toBe(before);
  });
}

// Reduced motion (nyc-map tasks 16.2, 16.5; Req 28.1, 28.2, 35.4): with the map live, a Search jumps to its
// Landing_Camera (one camera move, no Flight) and the Then_Layer has no tile fade.
test("under reduced motion a Search jumps to its Landing_Camera and no tile fade runs", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "load" });
  await expect(page.locator("[data-hero-image] img")).toBeVisible();
  await page.keyboard.press("Shift");
  await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
  await page.waitForFunction(() => Boolean((window as unknown as { __poMaps?: unknown }).__poMaps));
  await page.evaluate(() => {
    const w = window as unknown as { __poMaps: { then: { on(e: string, f: () => void): void } }; __moves: number };
    w.__moves = 0;
    w.__poMaps.then.on("move", () => void (w.__moves += 1));
  });
  await page.locator('input[name="address"]').focus();
  await page.keyboard.type("74 E 7th St, Manhattan");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-person]").first()).toBeVisible({ timeout: 30_000 });
  const m = await page.evaluate(() => {
    const w = window as unknown as { __poMaps: { then: { getPaintProperty(l: string, p: string): unknown; getZoom(): number } }; __moves: number };
    return { moves: w.__moves, fade: w.__poMaps.then.getPaintProperty("aerial", "raster-fade-duration"), zoom: w.__poMaps.then.getZoom() };
  });
  expect(m.moves, "one camera move: a jump, not a Flight").toBeLessThanOrEqual(1);
  expect(m.zoom, "at the Landing_Camera").toBeGreaterThanOrEqual(16);
  expect(m.fade, "no tile fade").toBe(0);
});

// A link that carries the view (nyc-map task 9.13; Req 52.1, 52.2, 52.5): a Map_Home URL with `at` and `place` loads
// the map by itself, opens that Place_Card at that camera, and a pan rewrites the Camera_URL with no history entry.
test("a Camera_URL with place= opens the map at its camera with that Place_Card, and a pan rewrites it", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?at=40.72716,-73.98672,17z&place=1004480021&utm_source=x", { waitUntil: "load" });
  await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 30_000 });
  const card = page.locator('[data-place-card="lot"]');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.getByRole("heading", { level: 2 })).toHaveText("74 East 7th Street");
  const zoom = await page.evaluate(() => (window as unknown as { __poMaps: { then: { getZoom(): number } } }).__poMaps.then.getZoom());
  expect(zoom).toBeCloseTo(17, 1);
  const before = await page.evaluate(() => window.history.length);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = (window as unknown as { __poMaps: { then: { panBy(o: [number, number], x: object): void; once(e: string, f: () => void): void } } }).__poMaps.then;
        map.once("moveend", () => resolve());
        map.panBy([120, 0], { duration: 0 });
      }),
  );
  // The 500 ms trailing write after the pan: a new `at`, the card kept, the stray parameter dropped.
  await expect.poll(() => page.evaluate(() => window.location.search), { timeout: 5_000 }).not.toContain("40.72716,-73.98672");
  expect(await page.evaluate(() => window.location.search)).toMatch(/^\?at=40\.\d{5},-73\.\d{5},17z&place=1004480021$/);
  expect(await page.evaluate(() => window.history.length), "no history entry").toBe(before);
});

// Outages (nyc-map task 19.1; Req 14.4, 14.7, 35.3): the aerial fails and the record is unchanged; a Map_Data file
// fails and only its layer says so, the rest of the map working.
test("with every tile failing, a Map_Record shows the Map_Notice and its Record_Panel unchanged", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/tiles/**", (r) => r.fulfill({ status: 503, body: "" }));
  await page.goto("/record/manhattan/74-E-7th-St", { waitUntil: "load" });
  await expect(page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." })).toBeVisible();
  await expect(page.locator('[data-map-notice="shown"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-person]")).toHaveCount(10);
  await expect(page.getByRole("heading", { level: 1, name: "Ten people lived at 74 East 7th Street." })).toBeVisible();
});

test("a failed Map_Data file is said in the Layers_Control while the other layers draw", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(/\/map-data\/landmarks\.[0-9a-f]{8}\.json/, (r) => r.fulfill({ status: 503, body: "" }));
  await page.goto("/?at=40.72716,-73.98672,16z", { waitUntil: "load" });
  await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 30_000 });
  await page.locator('[data-map-control="layers"] button[aria-controls]').click();
  await expect(page.locator('[data-map-control="layers"] label', { hasText: "Landmarks" })).toContainText("not loading right now", { timeout: 15_000 });
  const streets = await page.evaluate(() => {
    const map = (window as unknown as { __poMaps: { then: { getLayer(id: string): unknown; queryRenderedFeatures(o: object): unknown[] } } }).__poMaps.then;
    const ids = ["streets", "street-labels"].filter((id) => Boolean(map.getLayer(id)));
    return ids.length ? map.queryRenderedFeatures({ layers: ids }).length : -1;
  });
  expect(streets, "street labels still drawn").toBeGreaterThan(0);
});
