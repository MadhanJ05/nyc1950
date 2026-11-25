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

/** Screens whose full-page screenshot must show no vignette seam (Req 30.3). */
const SEAM_CHECKED = new Set(["home-default", "home-suggestions", "reading-scanning"]);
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
    const hits = [...document.querySelectorAll("[data-choice], [aria-pressed], select, [role=radio], [role=listbox], [role=option]")]
      .filter((el) => el.closest("form") === null)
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
          // Home_Print (Req 32.9): requested from 1100 px up only, one file, and no horizontal scroll (Req 32.6).
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal scroll").toBe(true);
          if (vp.width < 1100) expect(printRequests, "no Home_Print request below 1100 px").toEqual([]);
          else expect(printRequests, "one Home_Print file").toHaveLength(1);
        }
        if (e.screen === "home" && e.state === "default" && vp.width === 1440) {
          // Equal Door_Cards (Req 31.3): one row, heights within 1 px.
          const rects = await page.locator('nav[aria-label="Explore"] ul a').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
          expect(rects).toHaveLength(2);
          expect(Math.abs(rects[0]!.height - rects[1]!.height), "Door_Card height difference").toBeLessThan(1);
          expect(Math.abs(rects[0]!.top - rects[1]!.top), "Door_Cards share one row").toBeLessThan(1);
        }
        if (e.screen === "reading" && e.state === "scanning" && vp.width >= 1100) {
          // The Home_Print fades out with the hero collapse while a Search runs (Req 32.11).
          const opacity = await page.evaluate(() => getComputedStyle(document.querySelector("[data-home-print]")!.parentElement!).opacity);
          expect(opacity, "Home_Print opacity while a Search runs").toBe("0");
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
 * The Home_Print's boxes intersect no part of the heading, the intro paragraph, the form or the doors from 1100 to 1920 px
 * (Req 32.6). Bounding boxes of the rotated frame and of the caption are used. It starts at least 56 px right of the intro
 * paragraph, bleeds 10 to 15% of its width off the right edge, has no horizontal scroll, and its top sits level with the
 * eyebrow.
 */
for (const width of [1100, 1280, 1440, 1920]) {
  test(`the Home_Print clears the heading, the paragraph, the form and the doors at ${width} px`, { tag: "@world-main" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/", { waitUntil: "load" });
    await settle(page);
    const boxes = await page.evaluate(() => {
      const r = (el: Element | null) => (el ? el.getBoundingClientRect().toJSON() : null);
      return {
        client: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        print: r(document.querySelector("[data-home-print] picture")),
        root: r(document.querySelector("[data-home-print]")),
        caption: r(document.querySelector("[data-home-print] p")),
        eyebrow: r(document.querySelector("section p.label")),
        heading: r(document.querySelector("h1")),
        lede: r(document.querySelector("section p.lede")),
        controls: [...document.querySelectorAll("form input, form button")].map(r),
        doors: [...document.querySelectorAll('nav[aria-label="Explore"] ul a')].map(r),
      };
    });
    type Rect = { left: number; right: number; top: number; bottom: number; width: number };
    const overlap = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    expect(boxes.print, "the print is on the page").not.toBeNull();
    for (const mine of [boxes.print!, boxes.caption!] as Rect[]) {
      expect(overlap(mine, boxes.heading as Rect), "heading").toBe(false);
      expect(overlap(mine, boxes.lede as Rect), "intro paragraph").toBe(false);
      for (const c of boxes.controls as Rect[]) expect(overlap(mine, c), "form control").toBe(false);
      for (const d of boxes.doors as Rect[]) expect(overlap(mine, d), "door card").toBe(false);
    }
    const print = boxes.print as Rect;
    const root = boxes.root as Rect;
    expect(print.left - (boxes.lede as Rect).right, "gap to the intro paragraph").toBeGreaterThanOrEqual(56);
    const bleed = (root.right - boxes.client) / root.width;
    expect(bleed, "share of the print's width past the right edge").toBeGreaterThanOrEqual(0.1);
    expect(bleed, "share of the print's width past the right edge").toBeLessThanOrEqual(0.15);
    expect((boxes.caption as Rect).right, "the caption is wholly inside the viewport").toBeLessThanOrEqual(boxes.client);
    expect(boxes.scrollWidth, "no horizontal scroll").toBeLessThanOrEqual(boxes.client);
    expect(Math.abs(print.top - (boxes.eyebrow as Rect).top), "print top level with the eyebrow").toBeLessThanOrEqual(6);
    if (width === 1440) expect(root.width, "about 720 px wide at 1440").toBeGreaterThan(700);
  });
}
