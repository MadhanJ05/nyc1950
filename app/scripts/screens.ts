// Light screenshot script (experience spec task 1.3, Req 28.4 and 28.6). Not part of vitest or the regression check.
//
// Usage (normally through `bash scripts/screens.sh`, which builds and starts `next start` first):
//   SCREENS_BASE_URL=http://127.0.0.1:3100 SCREENS_WORLD=main npm --prefix app run screens
//
// Reads app/e2e/screens.json, an array of
//   { screen, state, path, world?, actions?, target?, absent? }
// and writes tests/results/tmp/ui/<screen>-<state>-<width>.png at 390x844 and 1440x900.
//
// `world` (default "main") selects which fixture world the server runs in (READER_FIXTURE_WORLD). This script
// only takes the entries of the world named in SCREENS_WORLD; screens.sh starts one server per world.
// `actions` is a list run in order after the page loads, before the screenshot:
//   { "do": "focus", "selector": "..." }
//   { "do": "type",  "selector": "...", "text": "74 e 7" }   (focuses, then types key by key)
//   { "do": "click", "selector": "..." }
//   { "do": "press", "key": "Enter" }
//   { "do": "hold",  "url": "**/api/reader/scan", "ms": 15000 }  holds every matching request for `ms` before it goes on
//                    (a local page.route delay, so a screen that is mid-request can be shot; a hold cut short by the
//                    page closing is ignored). Put it before the action that makes the request.
//   { "do": "respond", "url": "**/api/resolve", "status": 429 }  answers every matching request with that status and a
//                    small JSON body, from a local page.route (the real limiter, Req 29, is a later task)
//   { "do": "camera", "lon": -73.9866, "lat": 40.7273, "zoom": 16 }  jumps the live `then` map (Fixture_Mode builds
//     expose it as `window.__poMaps`) and waits until it is idle, with every tile and label drawn
//   { "do": "clickMap", "lon": -73.9866, "lat": 40.7273 }  clicks the live map at that position (a tap)
//   { "do": "wait",  "ms": 300 }  or  { "do": "wait", "selector": "..." }  (waits until visible)
//   { "do": "wait",  "images": true }  scrolls down the page (images are lazy), waits until every <img> has finished
//                    (a failed one is warned about, not fatal), scrolls back to the top, then waits until every CSS animation
//                    (the ink-fade "develop") has finished, so the shot shows the settled page
//
//   { "do": "hover", "selector": "..." }   moves the mouse onto the element (a dwell of 150 ms starts the viewer preload)
//   { "do": "clickFreeze", "selector": "...", "atMs": 150 }  clicks, and `atMs` after the click event pauses every
//                    animation on the page (the viewer's FLIP zoom and its backdrop included), so the
//                    next screenshot shows that instant, not a moving frame. Used by the viewer-opening entries.
//
// `viewports` (optional) is a list of widths (390, 1440) to shoot; the default is both.
// `freeze` (optional, true): the shot is of the viewport only, taken as it is (no settle, animations not cancelled).
// `reelInViewport` (optional, true): after the actions, the bottom edge of `[data-reel]` must be <= the viewport
// height, otherwise the entry fails; the value is printed either way (experience Req 6.11).
//
// `image` (optional, true): `path` is an image URL (the Share_Card). It is fetched directly, not opened in a page, and the
// PNG is written as tests/results/tmp/ui/<screen>-<state>.png (one size, no width suffix). The run fails unless it is a
// 1200x630 PNG. `actions` and `viewports` are ignored.
//
// Environment: SCREENS_ONLY="reading-scanning,record-withheld" shoots only those `<screen>-<state>` entries.
//
// `target` (optional) is a selector: the screenshot is of that element only, not of the full page.
// `absent` (optional) is a list of selectors that must match nothing when the shot is taken, otherwise the entry fails
// (used to show that a withheld person leaks into no element and no image URL).
//
// Every request whose host is not 127.0.0.1 or localhost is aborted and counted. Any such request fails the run.

import { mkdir } from "node:fs/promises";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";

type Action =
  | { do: "focus"; selector: string }
  | { do: "type"; selector: string; text: string }
  | { do: "click"; selector: string }
  | { do: "hover"; selector: string }
  | { do: "clickFreeze"; selector: string; atMs: number }
  | { do: "press"; key: string }
  | { do: "hold"; url: string; ms: number }
  | { do: "respond"; url: string; status: number }
  | { do: "wait"; ms?: number; selector?: string; images?: boolean }
  | { do: "camera"; lon: number; lat: number; zoom: number }
  | { do: "clickMap"; lon: number; lat: number };

export interface Entry {
  screen: string;
  state: string;
  path: string;
  world?: string;
  actions?: Action[];
  target?: string;
  absent?: string[];
  viewports?: number[];
  freeze?: boolean;
  reelInViewport?: boolean;
  image?: boolean;
}

export const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.resolve(APP_DIR, "..", "tests", "results", "tmp", "ui");
const ACTION_TIMEOUT_MS = 10_000;

export function isLocalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function throw_if_bad(status: number, type: string): void {
  if (status !== 200 || !type.startsWith("image/png")) throw new Error(`HTTP ${status}, content-type "${type}"`);
}

/**
 * Below 900 px the Base_Switch and Year_Switch live in the Layers menu (nyc-map Req 61.10): a click on one of them
 * opens the menu first when the control is not shown.
 */
export async function openMapMenuFor(page: Page, selector: string): Promise<void> {
  if (!/data-map-control="base"|data-year-switch|data-base=|data-original/.test(selector)) return;
  if (await page.locator(selector).first().isVisible().catch(() => false)) return;
  const layers = page.locator('[data-map-control="layers"] > button[aria-controls]');
  if ((await layers.getAttribute("aria-expanded").catch(() => null)) !== "true") await layers.click({ timeout: ACTION_TIMEOUT_MS });
}

/** Jumps the live `then` map to a camera and resolves once it is idle (Fixture_Mode builds only). */
export async function jumpAndIdle(page: Page, lon: number, lat: number, zoom: number): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __poMaps?: unknown }).__poMaps), undefined, { timeout: ACTION_TIMEOUT_MS });
  await page.evaluate(
    ({ lon, lat, zoom }) =>
      new Promise<void>((resolve) => {
        const map = (window as unknown as { __poMaps: { then: { jumpTo(o: object): void; once(e: string, f: () => void): void } } }).__poMaps.then;
        map.once("idle", () => resolve());
        map.jumpTo({ center: [lon, lat], zoom });
      }),
    { lon, lat, zoom },
  );
  // A newly loaded label set fades in over 300 ms (lib/map/layers.ts LABEL_FADE_MS).
  await page.waitForTimeout(500);
}

/** Clicks the live `then` map at a position (Fixture_Mode builds only), as a tap on the map. */
export async function clickMapAt(page: Page, lon: number, lat: number): Promise<void> {
  // The tap handler comes with the lazy live chunk, after the first frame; it has arrived once it has renamed the
  // Map_View region and marked it `data-region-live` (lib/map/live.ts attachRegion, task 16.1; the mark since nyc-map
  // task 22, because the live name on Map_Home is now the server's "Aerial map of Manhattan, 1951" again).
  await page.waitForFunction(
    () => document.querySelector("[data-map-backdrop]")?.hasAttribute("data-region-live") === true,
    undefined,
    { timeout: ACTION_TIMEOUT_MS },
  );
  const pt = await page.evaluate(
    ({ lon, lat }) => {
      const map = (window as unknown as { __poMaps: { then: { project(p: [number, number]): { x: number; y: number }; getCanvas(): HTMLCanvasElement } } }).__poMaps.then;
      const p = map.project([lon, lat]);
      const r = map.getCanvas().getBoundingClientRect();
      return { x: r.left + p.x, y: r.top + p.y };
    },
    { lon, lat },
  );
  await page.mouse.click(pt.x, pt.y);
}

export async function runActions(page: Page, actions: Action[]): Promise<void> {
  for (const a of actions) {
    switch (a.do) {
      case "focus":
        await page.locator(a.selector).focus({ timeout: ACTION_TIMEOUT_MS });
        break;
      case "type": {
        const el = page.locator(a.selector);
        await el.focus({ timeout: ACTION_TIMEOUT_MS });
        await page.keyboard.type(a.text);
        break;
      }
      case "click":
        await openMapMenuFor(page, a.selector);
        await page.locator(a.selector).click({ timeout: ACTION_TIMEOUT_MS });
        break;
      case "hover":
        await page.locator(a.selector).hover({ timeout: ACTION_TIMEOUT_MS });
        break;
      case "clickFreeze": {
        const target = page.locator(a.selector);
        // Armed in the page before the click: the loop starts on the click event and pauses every animation `atMs` later.
        const frozen = target.evaluate(
          (el, atMs) =>
            new Promise<number>((resolve) => {
              el.addEventListener(
                "click",
                () => {
                  const t0 = performance.now();
                  // Timer, not requestAnimationFrame. Pauses at `atMs`, or as soon as the zoom's animations exist if it has
                  // not started by then.
                  const timer = setInterval(() => {
                    const elapsed = performance.now() - t0;
                    if (elapsed < atMs) return;
                    const running = document.getAnimations();
                    if (running.length === 0 && elapsed < 1500) return;
                    clearInterval(timer);
                    running.forEach((an) => an.pause());
                    resolve(elapsed);
                  }, 4);
                },
                { once: true, capture: true },
              );
            }),
          a.atMs,
        );
        await target.click({ timeout: ACTION_TIMEOUT_MS });
        const elapsed = await Promise.race([
          frozen,
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`no animation freeze ${a.atMs} ms after the click within 5 s`)), 5000)),
        ]);
        console.log(`  froze animations ${elapsed.toFixed(0)} ms after the click (asked for ${a.atMs})`);
        break;
      }
      case "press":
        await page.keyboard.press(a.key);
        break;
      case "hold":
        await page.route(a.url, async (route) => {
          await new Promise((r) => setTimeout(r, a.ms));
          await route.continue().catch(() => undefined);
        });
        break;
      case "respond":
        await page.route(a.url, (route) =>
          route.fulfill({ status: a.status, contentType: "application/json", body: JSON.stringify({ error: "rate_limited" }) }),
        );
        break;
      case "camera":
        await jumpAndIdle(page, a.lon, a.lat, a.zoom);
        break;
      case "clickMap":
        await clickMapAt(page, a.lon, a.lat);
        break;
      case "wait":
        if (a.images) await waitForImagesAndFades(page);
        else if (a.selector) await page.locator(a.selector).waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
        else await page.waitForTimeout(a.ms ?? 250);
        break;
      default:
        throw new Error(`unknown action: ${JSON.stringify(a)}`);
    }
  }
}

// Lazy evidence images load only near the viewport, so each one is scrolled to; then the page waits for them and for
// every finished-able animation (the develop fade), and returns to the top for the full-page shot. On a Map_App screen
// at 900 px and wider the content scrolls inside the Panel (`[data-panel-slot]`), not the window, so that is scrolled too.
async function waitForImagesAndFades(page: Page): Promise<void> {
  // Scroll through the page, and through the Panel when it scrolls, in screen-sized steps so that every lazy image starts to load.
  await page.evaluate(async () => {
    const step = Math.max(200, window.innerHeight - 100);
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    const panel = document.querySelector<HTMLElement>("[data-panel-slot]");
    if (panel && panel.scrollHeight > panel.clientHeight) {
      for (let y = 0; y < panel.scrollHeight; y += step) {
        panel.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 120));
      }
    }
  });
  // Every image has finished, loaded or not. A failed one is swapped for a text box by the app (after a HEAD check),
  // so look again once the swap has had time to happen, and report what is still broken.
  // Only rendered images count: rows behind the Person_Disclosure (nyc-map Req 18.5) are in the markup but hidden, so
  // their lazy images rightly never load.
  const allDone = () => Array.from(document.images).every((im) => im.complete || !im.checkVisibility());
  await page.waitForFunction(allDone, undefined, { timeout: ACTION_TIMEOUT_MS });
  await page.waitForTimeout(600);
  await page.waitForFunction(allDone, undefined, { timeout: ACTION_TIMEOUT_MS });
  const broken = await page.evaluate(() => Array.from(document.images).filter((im) => im.checkVisibility() && im.naturalWidth === 0).length);
  if (broken > 0) console.warn(`  ${broken} image(s) did not load on ${page.url()}`);
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelector("[data-panel-slot]")?.scrollTo(0, 0);
  });
  await page.waitForFunction(
    () => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
    undefined,
    { timeout: ACTION_TIMEOUT_MS },
  );
}

// Fonts loaded, two frames painted, then a short settle. Animations are cancelled by the screenshot call itself.
export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await page.waitForTimeout(150);
}

async function main(): Promise<number> {
  const base = process.env.SCREENS_BASE_URL ?? "http://127.0.0.1:3100";
  if (!isLocalUrl(base)) {
    console.error(`SCREENS_BASE_URL must be on 127.0.0.1 or localhost, got ${base}`);
    return 2;
  }
  const world = process.env.SCREENS_WORLD ?? "main";
  const all = JSON.parse(await readFile(path.join(APP_DIR, "e2e", "screens.json"), "utf8")) as Entry[];
  // SCREENS_ONLY="reading-scanning,record-withheld" limits the run to those `<screen>-<state>` names.
  const only = process.env.SCREENS_ONLY ? new Set(process.env.SCREENS_ONLY.split(",").map((x) => x.trim())) : null;
  const entries = all.filter((e) => (e.world ?? "main") === world && (only === null || only.has(`${e.screen}-${e.state}`)));
  if (entries.length === 0 && only !== null) {
    console.log(`world ${world}: nothing selected by SCREENS_ONLY`);
    return 0;
  }
  if (entries.length === 0) {
    console.error(`no entries for world "${world}" in e2e/screens.json`);
    return 2;
  }

  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const blocked: string[] = [];
  const failures: string[] = [];
  let written = 0;
  try {
    for (const e of entries.filter((x) => x.image)) {
      const file = path.join(OUT_DIR, `${e.screen}-${e.state}.png`);
      try {
        const ctx = await browser.newContext();
        let body: Buffer;
        try {
          const res = await ctx.request.get(new URL(e.path, base).toString());
          throw_if_bad(res.status(), res.headers()["content-type"] ?? "");
          body = await res.body();
        } finally {
          await ctx.close();
        }
        const w = body.readUInt32BE(16);
        const h = body.readUInt32BE(20);
        if (body.subarray(1, 4).toString() !== "PNG" || w !== 1200 || h !== 630) throw new Error(`not a 1200x630 PNG (${w}x${h})`);
        await writeFile(file, body);
        written += 1;
        console.log(`wrote ${path.relative(path.resolve(APP_DIR, ".."), file)} (${w}x${h}, ${body.length} bytes)`);
      } catch (err) {
        failures.push(`${e.screen}-${e.state}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const vp of VIEWPORTS) {
      const here = entries.filter((e) => !e.image && (e.viewports ?? VIEWPORTS.map((v) => v.width)).includes(vp.width));
      if (here.length === 0) continue;
      const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (isLocalUrl(url)) return route.continue();
        blocked.push(url);
        return route.abort();
      });
      for (const e of here) {
        const file = path.join(OUT_DIR, `${e.screen}-${e.state}-${vp.width}.png`);
        const page = await context.newPage();
        try {
          await page.goto(new URL(e.path, base).toString(), { waitUntil: "load" });
          await runActions(page, e.actions ?? []);
          if (!e.freeze) await settle(page);
          if (e.reelInViewport) {
            const m = await page.evaluate(() => {
              const r = document.querySelector("[data-reel]")?.getBoundingClientRect();
              const above = ["header", "form", "[data-reading] > :nth-child(2)"]
                .map((sel) => {
                  const x = document.querySelector(sel)?.getBoundingClientRect();
                  return `${sel.startsWith("[") ? "ledger" : sel} ${x ? `${Math.round(x.top)}-${Math.round(x.bottom)}` : "none"}`;
                })
                .join(", ");
              return r ? { top: r.top, bottom: r.bottom, vh: window.innerHeight, above } : null;
            });
            if (m === null) throw new Error("no [data-reel] on the page");
            console.log(`  ${e.screen}-${e.state}-${vp.width}: reel top ${m.top.toFixed(0)}, bottom ${m.bottom.toFixed(0)}, viewport height ${m.vh} (${m.above})`);
            if (m.bottom > m.vh) throw new Error(`the reel's bottom edge (${m.bottom.toFixed(0)}) is below the viewport height (${m.vh})`);
          }
          for (const sel of e.absent ?? []) {
            const n = await page.locator(sel).count();
            if (n > 0) throw new Error(`"${sel}" matches ${n} element(s) but must match none`);
          }
          if (e.freeze) await page.screenshot({ path: file, caret: "hide", timeout: 15_000 });
          else if (e.target) await page.locator(e.target).first().screenshot({ path: file, animations: "disabled", caret: "hide" });
          else await page.screenshot({ path: file, fullPage: true, animations: "disabled", caret: "hide" });
          written += 1;
          console.log(`wrote ${path.relative(path.resolve(APP_DIR, ".."), file)}`);
        } catch (err) {
          failures.push(`${e.screen}-${e.state}-${vp.width}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          await page.close();
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  for (const f of failures) console.error(`FAILED ${f}`);
  if (blocked.length > 0) {
    console.error(`aborted ${blocked.length} non-local request(s):`);
    for (const u of [...new Set(blocked)]) console.error(`  ${u}`);
  }
  console.log(`world ${world}: ${written} screenshot(s), ${failures.length} failure(s), ${blocked.length} blocked request(s)`);
  return failures.length > 0 || blocked.length > 0 ? 1 : 0;
}

// Run only when executed directly, so the helper above can be imported by tests.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
