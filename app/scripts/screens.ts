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
//   { "do": "wait",  "ms": 300 }  or  { "do": "wait", "selector": "..." }  (waits until visible)
//   { "do": "wait",  "images": true }  scrolls down the page (images are lazy), waits until every <img> has finished
//                    (a failed one is warned about, not fatal), scrolls back to the top, then waits until every CSS animation
//                    (the ink-fade "develop") has finished, so the shot shows the settled page
//
// `target` (optional) is a selector: the screenshot is of that element only, not of the full page.
// `absent` (optional) is a list of selectors that must match nothing when the shot is taken, otherwise the entry fails
// (used to show that a withheld person leaks into no element and no image URL).
//
// Every request whose host is not 127.0.0.1 or localhost is aborted and counted. Any such request fails the run.

import { mkdir } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";

type Action =
  | { do: "focus"; selector: string }
  | { do: "type"; selector: string; text: string }
  | { do: "click"; selector: string }
  | { do: "press"; key: string }
  | { do: "hold"; url: string; ms: number }
  | { do: "wait"; ms?: number; selector?: string; images?: boolean };

interface Entry {
  screen: string;
  state: string;
  path: string;
  world?: string;
  actions?: Action[];
  target?: string;
  absent?: string[];
}

const VIEWPORTS = [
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

async function runActions(page: Page, actions: Action[]): Promise<void> {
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
        await page.locator(a.selector).click({ timeout: ACTION_TIMEOUT_MS });
        break;
      case "press":
        await page.keyboard.press(a.key);
        break;
      case "hold":
        await page.route(a.url, async (route) => {
          await new Promise((r) => setTimeout(r, a.ms));
          await route.continue().catch(() => undefined);
        });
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
// every finished-able animation (the develop fade), and returns to the top for the full-page shot.
async function waitForImagesAndFades(page: Page): Promise<void> {
  // Scroll through the page in screen-sized steps so that every lazy image starts to load.
  await page.evaluate(async () => {
    const step = Math.max(200, window.innerHeight - 100);
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
  });
  // Every image has finished, loaded or not. A failed one is swapped for a text box by the app (after a HEAD check),
  // so look again once the swap has had time to happen, and report what is still broken.
  const allDone = () => Array.from(document.images).every((im) => im.complete);
  await page.waitForFunction(allDone, undefined, { timeout: ACTION_TIMEOUT_MS });
  await page.waitForTimeout(600);
  await page.waitForFunction(allDone, undefined, { timeout: ACTION_TIMEOUT_MS });
  const broken = await page.evaluate(() => Array.from(document.images).filter((im) => im.naturalWidth === 0).length);
  if (broken > 0) console.warn(`  ${broken} image(s) did not load on ${page.url()}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(
    () => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
    undefined,
    { timeout: ACTION_TIMEOUT_MS },
  );
}

// Fonts loaded, two frames painted, then a short settle. Animations are cancelled by the screenshot call itself.
async function settle(page: Page): Promise<void> {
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
  const entries = all.filter((e) => (e.world ?? "main") === world);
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
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (isLocalUrl(url)) return route.continue();
        blocked.push(url);
        return route.abort();
      });
      for (const e of entries) {
        const file = path.join(OUT_DIR, `${e.screen}-${e.state}-${vp.width}.png`);
        const page = await context.newPage();
        try {
          await page.goto(new URL(e.path, base).toString(), { waitUntil: "load" });
          await runActions(page, e.actions ?? []);
          await settle(page);
          for (const sel of e.absent ?? []) {
            const n = await page.locator(sel).count();
            if (n > 0) throw new Error(`"${sel}" matches ${n} element(s) but must match none`);
          }
          if (e.target) await page.locator(e.target).first().screenshot({ path: file, animations: "disabled", caret: "hide" });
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
