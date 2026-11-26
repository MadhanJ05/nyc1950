// E2E_Suite, scenarios (experience spec task 10.1; Req 25.4, 25.7, 28.4, 28.6).
//
// Every entry of e2e/screens.json (one per Fixture_Scenario, plus the other screens and states) is opened at both
// Viewports, on the server of its fixture world. Each page is saved to tests/results/tmp/ui/<screen>-<state>-<width>.png
// (the Screenshot_Set) and must have zero axe violations. Share_Card entries are PNG images: they are fetched, checked
// for size and saved, with no axe run. The global route guard of e2e/fixtures.ts fails any non-local request.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./fixtures";
import { VIEWPORTS, runActions, settle, throw_if_bad, type Entry } from "../scripts/screens";
import { columnLuma, freeRanges, maxStep, pickColumn } from "./columnLuma";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(APP_DIR, "..");
const OUT_DIR = path.join(REPO_DIR, "tests", "results", "tmp", "ui");

const entries = JSON.parse(await readFile(path.join(APP_DIR, "e2e", "screens.json"), "utf8")) as Entry[];
const scenarioIds = (
  JSON.parse(await readFile(path.join(APP_DIR, "tests", "fixtures", "ui", "scenarios.json"), "utf8")) as { scenarios: { id: string }[] }
).scenarios.map((s) => s.id);

/**
 * Screens whose full-page screenshot must show no Lamp_Vignette seam (Req 30.3). Home, its suggestions and the
 * Reading_Screen were the Reading_Room screens; they now sit in the Map_App Panel over the Hero_Image, with no
 * Lamp_Vignette (nyc-map Req 15.6, task 5.8), so no screen is checked until a Reading_Room screen is listed here again.
 */
const SEAM_CHECKED = new Set<string>([]);
/**
 * The content boxes the sampled column must avoid: the form controls, the doors, the Home_Print, the Reel and the footer as element
 * boxes, and every other piece of text (heading, lede, labels, header links) as the box of its text lines.
 */
const BOX_ELEMENTS = "input, button, select, a, img, picture, [role=listbox], [data-reel], [data-home-print]";
/** Elements whose full-width hairline (a border in `--surface-rule`) is drawn on purpose; the rows of those hairlines are not seams. */
const HAIRLINE_ELEMENTS = "footer, header, [data-fixture-badge], nav[aria-label=Explore]";

const worldOf = (e: Entry): string => e.world ?? "main";

/** Req 42.3: no Choice_Control anywhere in the search flow: no picker, no selectable outline, no select, no choose-text. */
async function assertNoChoiceControl(page: import("@playwright/test").Page): Promise<void> {
  const found = await page.evaluate(() => {
    // The address form's own Combobox (a closed listbox of suggestions) is the search input, not a choice of the search flow.
    // The Map_Controls (nyc-map Req 60.4: the Base_Switch and "Show original") change the view, not the answer.
    const hits = [...document.querySelectorAll("[data-choice], [aria-pressed], select, [role=radio], [role=listbox], [role=option]")]
      .filter((el) => el.closest("form") === null && el.closest("[data-map-control]") === null)
      .map((el) => el.tagName.toLowerCase());
    const text = document.body.innerText;
    if (/\b(pick|choose|select one)\b/i.test(text)) hits.push("text:pick/choose/select one");
    return hits;
  });
  expect(found, "a Choice_Control is rendered").toEqual([]);
}

/** The `<screen>-<state>` entry that shows a Fixture_Scenario. */
const entryNameOf = (id: string): string =>
  ["found", "suppressed", "calibrated", "withheld"].includes(id) ? `record-${id}` : `scenario-${id.replace(/_/g, "-")}`;

test("every Fixture_Scenario has a screen entry", { tag: "@world-main" }, () => {
  const names = new Set(entries.map((e) => `${e.screen}-${e.state}`));
  expect(scenarioIds.filter((id) => !names.has(entryNameOf(id)))).toEqual([]);
});

for (const e of entries.filter((x) => x.image)) {
  test(`${e.screen}-${e.state} (image)`, { tag: `@world-${worldOf(e)}` }, async ({ request }) => {
    const res = await request.get(e.path);
    throw_if_bad(res.status(), res.headers()["content-type"] ?? "");
    const body = await res.body();
    expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([1200, 630]);
    await mkdir(OUT_DIR, { recursive: true });
    await writeFile(path.join(OUT_DIR, `${e.screen}-${e.state}.png`), body);
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width} px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    for (const e of entries.filter((x) => !x.image && (x.viewports ?? VIEWPORTS.map((v) => v.width)).includes(vp.width))) {
      test(`${e.screen}-${e.state}-${vp.width}`, { tag: `@world-${worldOf(e)}` }, async ({ page }) => {
        await mkdir(OUT_DIR, { recursive: true });
        const printRequests: string[] = [];
        page.on("request", (r) => {
          if (/\/home\/print\./.test(r.url())) printRequests.push(new URL(r.url()).pathname);
        });
        await page.goto(e.path, { waitUntil: "load" });
        await runActions(page, e.actions ?? []);
        if (!e.freeze) await settle(page);
        for (const sel of e.absent ?? []) expect(await page.locator(sel).count(), `"${sel}" must match nothing`).toBe(0);

        const file = path.join(OUT_DIR, `${e.screen}-${e.state}-${vp.width}.png`);
        if (e.freeze) await page.screenshot({ path: file, caret: "hide", timeout: 15_000 });
        else if (e.target) await page.locator(e.target).first().screenshot({ path: file, animations: "disabled", caret: "hide" });
        else await page.screenshot({ path: file, fullPage: true, animations: "disabled", caret: "hide" });

        if (e.screen === "home" && e.state === "default") {
          // Map_Home shows no Home_Print at any width (nyc-map Req 15.6, task 5.8), and has no horizontal scroll.
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal scroll").toBe(true);
          expect(printRequests, "no Home_Print request on Map_Home").toEqual([]);
          expect(await page.locator("[data-home-print]").count(), "no Home_Print on Map_Home").toBe(0);
        }
        if (e.screen === "home" && e.state === "default" && vp.width === 1440) {
          // Equal Door_Cards (Req 31.3), now stacked in the 424 px Panel: the same width and left edge, one under the other.
          const rects = await page.locator('nav[aria-label="Explore"] ul a').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
          expect(rects).toHaveLength(2);
          expect(Math.abs(rects[0]!.width - rects[1]!.width), "Door_Card width difference").toBeLessThan(1);
          expect(Math.abs(rects[0]!.left - rects[1]!.left), "Door_Cards share one column").toBeLessThan(1);
          expect(rects[1]!.top, "the second Door_Card is below the first").toBeGreaterThanOrEqual(rects[0]!.bottom);
          const panel = await page.locator("[data-panel-slot]").evaluate((el) => el.getBoundingClientRect().toJSON());
          for (const r of rects) expect(r.right, "Door_Card inside the Panel").toBeLessThanOrEqual(panel.right);
        }
        if (SEAM_CHECKED.has(`${e.screen}-${e.state}`) && !e.target && !e.freeze) {
          // Lamp_Vignette seam (Req 30.3): one column that crosses no content box, sampled over the full page height.
          const { out: boxes, rules } = await page.evaluate(({ sel, hairlines }) => {
            const out: { tag: string; left: number; right: number; top: number; bottom: number }[] = [];
            const add = (tag: string, r: DOMRect) => r.width > 0 && r.height > 0 && out.push({ tag, left: r.left, right: r.right, top: r.top + scrollY, bottom: r.bottom + scrollY });
            for (const el of document.querySelectorAll(sel)) add(el.tagName, el.getBoundingClientRect());
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const parent = n.parentElement;
              if (!parent || !n.textContent?.trim() || parent.closest("[data-fixture-badge], script, style, svg[aria-hidden]")) continue;
              const range = document.createRange();
              range.selectNodeContents(n);
              for (const r of range.getClientRects()) add("#text", r);
            }
            const rules = [...document.querySelectorAll(hairlines)].flatMap((el) => {
              const r = el.getBoundingClientRect();
              return [Math.round(r.top + scrollY), Math.round(r.bottom + scrollY)];
            });
            return { out, rules };
          }, { sel: BOX_ELEMENTS, hairlines: HAIRLINE_ELEMENTS });
          const wide = boxes.filter((b) => b.left < 10 || b.right > vp.width - 12).slice(0, 6).map((b) => b.tag);
          const lampX = vp.width >= 1100 ? 0.38 : 0.5;
          const x = pickColumn(boxes, vp.width, lampX, Math.min(vp.height, 1000));
          expect(x, `a pixel column that crosses no content box; boxes near an edge: ${JSON.stringify(wide)}`).not.toBeNull();
          // The Grain texture is separate noise (4% opacity, up to 4 levels between neighbouring rows), not part of the vignette:
          // it is hidden for this one capture, so that the column shows the vignette and the ground only.
          const grainHidden = await page.evaluate(() => {
            const grain = document.getElementById("po-grain")?.closest("svg");
            if (grain) grain.style.display = "none";
            return grain != null;
          });
          expect(grainHidden, "the Grain svg is on the page").toBe(true);
          const bare = await page.screenshot({ fullPage: true, animations: "disabled", caret: "hide" });
          await page.evaluate(() => {
            const grain = document.getElementById("po-grain")?.closest("svg");
            if (grain) grain.style.display = "";
          });
          const column = await columnLuma(bare, x!);
          const { step, row } = maxStep(column, rules);
          test.info().annotations.push({ type: "seam-column", description: `x=${x} free ${freeRanges(boxes, vp.width).join(",")} luma ${Math.min(...column).toFixed(1)}..${Math.max(...column).toFixed(1)} maxStep ${step.toFixed(2)}` });
          expect(step, `Luminance_Step in column ${x} of ${e.screen}-${e.state}-${vp.width}, from row ${row} (of ${column.length})`).toBeLessThanOrEqual(3);
        }

        if (e.screen === "scenario" || (e.screen === "reading" && e.state === "multi-district")) await assertNoChoiceControl(page);
        if (e.screen === "scenario" && e.state === "multi-place-washington") {
          // Typed without picking a suggestion: one answer, with the districts of every Place read, and no way to choose.
          await expect(page.locator("[data-answer]")).toHaveCount(1);
          expect(await page.locator("[data-pages-read] li").count(), "one line per district read").toBeGreaterThanOrEqual(2);
        }

        // Axe after the screenshot, so that the page is in the end state of its animations. Every default rule runs.
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(
          violations.map((v) => ({ rule: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })),
          `axe violations on ${e.screen}-${e.state}-${vp.width}`,
        ).toEqual([]);
      });
    }
  });
}

/**
 * The Home_Print left `/` with the Reading_Room Home (nyc-map Req 15.6, task 5.8). At each width it used to be checked
 * at, Map_Home shows none, requests none of its files and has no horizontal scroll.
 */
for (const width of [1100, 1280, 1440, 1920]) {
  test(`Map_Home shows no Home_Print and no horizontal scroll at ${width} px`, { tag: "@world-main" }, async ({ page }) => {
    const printRequests: string[] = [];
    page.on("request", (r) => {
      if (/\/home\/print\./.test(r.url())) printRequests.push(new URL(r.url()).pathname);
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/", { waitUntil: "load" });
    await settle(page);
    expect(await page.locator("[data-home-print]").count(), "Home_Print elements").toBe(0);
    expect(printRequests, "Home_Print requests").toEqual([]);
    const { client, scrollWidth } = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
    expect(scrollWidth, "no horizontal scroll").toBeLessThanOrEqual(client);
    await expect(page.locator("h1")).toHaveText("Who lived here before you?");
  });
}
