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

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(APP_DIR, "..");
const OUT_DIR = path.join(REPO_DIR, "tests", "results", "tmp", "ui");

const entries = JSON.parse(await readFile(path.join(APP_DIR, "e2e", "screens.json"), "utf8")) as Entry[];
const scenarioIds = (
  JSON.parse(await readFile(path.join(APP_DIR, "tests", "fixtures", "ui", "scenarios.json"), "utf8")) as { scenarios: { id: string }[] }
).scenarios.map((s) => s.id);

const worldOf = (e: Entry): string => e.world ?? "main";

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
        await page.goto(e.path, { waitUntil: "load" });
        await runActions(page, e.actions ?? []);
        if (!e.freeze) await settle(page);
        for (const sel of e.absent ?? []) expect(await page.locator(sel).count(), `"${sel}" must match nothing`).toBe(0);

        const file = path.join(OUT_DIR, `${e.screen}-${e.state}-${vp.width}.png`);
        if (e.freeze) await page.screenshot({ path: file, caret: "hide", timeout: 15_000 });
        else if (e.target) await page.locator(e.target).first().screenshot({ path: file, animations: "disabled", caret: "hide" });
        else await page.screenshot({ path: file, fullPage: true, animations: "disabled", caret: "hide" });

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
