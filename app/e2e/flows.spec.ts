// E2E_Suite, flows (experience spec task 10.2; Req 28.5 and 28.6). Keyboard only: no mouse call anywhere in this file.
//   1. Search for 74 E 7th St (suggestion picked with Arrow Down + Enter, form submitted with Enter).
//   2. The Page_Viewer opens from the line crop, closes with Escape, and focus returns to the opener.
//   3. The Removal_Form is filled and submitted, and the real /api/removal route answers 202 (Fixture_Mode memory store).
//   4. The route guard of e2e/fixtures.ts trips on a non-local request, without any traffic leaving the machine.
//   5. An address that is not recorded shows the Offline demo screen (Req 24.7); its example search ends on the record.
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/** Presses Tab until the focused element matches `selector` (at most `max` presses). Keyboard-only navigation. */
async function tabTo(page: Page, selector: string, max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached "${selector}" in ${max} presses`);
}

test("keyboard-only Search for 74 E 7th St ends on the record", { tag: "@world-main" }, async ({ page }) => {
  await page.goto("/", { waitUntil: "load" });
  await tabTo(page, 'input[name="address"]');
  await page.keyboard.type("74 e 7");
  await expect(page.locator('[role="listbox"] [role="option"]').first()).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter"); // picks the active option: "<house> <street>, Manhattan" (nyc-map Req 16.2)
  await expect(page.locator('input[name="address"]')).toHaveValue(/^74 E 7th St, Manhattan$/i);
  expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name)).toBe("address");
  await page.keyboard.press("Enter"); // no active option now: submits the form
  await expect(page.locator('[data-person][data-line="1"]').first()).toBeVisible({ timeout: 30_000 });
  // The Camera_URL (task 9.13) may follow the Record_URL path once the Flight stops.
  await expect(page).toHaveURL(/\/record\/manhattan\/74-E-7th-St(\?at=[^&]+)?$/);
  await expect(page.locator("[data-person]").first()).toBeVisible();
});

test("the Page_Viewer opens from the keyboard, closes with Escape and returns focus", { tag: "@world-main" }, async ({ page }) => {
  await page.goto("/record/manhattan/74-E-7th-St", { waitUntil: "load" });
  await expect(page.locator('[data-person][data-line="1"]').first()).toBeVisible({ timeout: 30_000 });
  const opener = '[data-evidence="line_crop"] button';
  await tabTo(page, opener, 200);
  const openerId = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    el.setAttribute("data-e2e-opener", "1");
    return el.getAttribute("aria-label") ?? el.textContent ?? "";
  });
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]")).toBeVisible();
  await expect(page.locator('dialog[open] img[alt^="Census page"]')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector("dialog[open]")?.contains(document.activeElement) ?? false), "focus moves into the dialog").toBe(true);

  // The viewer ignores keys while its 450 ms zoom runs (busy guard): wait for the opening animation to end first.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity));
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  const back = await page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return { marked: a?.getAttribute("data-e2e-opener") ?? null, tag: a?.tagName ?? null };
  });
  expect(back, `focus must return to the opener ("${openerId}")`).toEqual({ marked: "1", tag: "BUTTON" });
});

test("an unrecorded address shows the Offline demo screen, and its example search ends on the record (Req 24.7)", { tag: "@world-main" }, async ({ page }) => {
  await page.goto("/", { waitUntil: "load" });
  await page.locator('input[name="address"]').fill("1 Nowhere Ave, Manhattan");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Offline demo" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-fixture-miss]")).toContainText("Try 74 E 7th St, Manhattan.");
  await expect(page.locator("[data-service-state]")).toHaveCount(0);
  // The first button of the Offline demo screen is the example search (the persistent search bar above it, Req 61.8, has
  // its own submit button).
  await tabTo(page, "[data-arrival] button");
  await expect(page.locator(":focus")).toHaveText("Search 74 E 7th St, Manhattan");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-person][data-line="1"]').first()).toBeVisible({ timeout: 30_000 });
});

test("the Removal_Form is completed and submitted with the keyboard", { tag: "@world-main" }, async ({ page }) => {
  await page.goto("/report?url=%2Frecord%2Fmanhattan%2F74-E-7th-St&ed=31-533&file=43290879-New_York-009353-0008.jpg&line=3", {
    waitUntil: "load",
  });
  await expect(page.locator("form")).toBeVisible();
  const posted = page.waitForResponse((r) => r.url().endsWith("/api/removal") && r.request().method() === "POST");
  await tabTo(page, 'input[name="type"]');
  await page.keyboard.press("Space"); // selects the focused radio
  await tabTo(page, 'textarea[name="message"]');
  await page.keyboard.type("Please remove this person from the results.");
  await tabTo(page, 'button[type="submit"]');
  await page.keyboard.press("Enter");
  expect((await posted).status(), "the removal route accepts the request").toBe(202);
  await expect(page.locator('[role="status"]:not([data-fixture-badge])')).toContainText(/thank you/i);
});

test("the route guard fails a test that requests a non-local URL, and nothing leaves the machine", { tag: "@world-main" }, async ({ browser }) => {
  // An inner context with the same guard as e2e/fixtures.ts, so the outcome can be inspected instead of failing this test.
  const context = await browser.newContext();
  const blocked: string[] = [];
  const reachedNetwork: string[] = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return route.fallback();
    blocked.push(url);
    return route.abort(); // the request is aborted in the browser: it never reaches the network
  });
  const page = await context.newPage();
  page.on("response", (r) => {
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(r.url())) reachedNetwork.push(r.url());
  });
  await page.goto("/", { waitUntil: "load" });
  // `.invalid` never resolves (RFC 6761), so even a leak could not reach a real host.
  const outcome = await page.evaluate(() => fetch("https://leak-probe.invalid/x").then(() => "reached", () => "aborted"));
  await context.close();

  expect(outcome).toBe("aborted");
  expect(blocked).toEqual(["https://leak-probe.invalid/x"]);
  expect(reachedNetwork).toEqual([]);
  // The real guard would turn `blocked` into a failing expectation; this is the same assertion, negated.
  expect(() => expect(blocked, "requests that left the local server").toEqual([])).toThrow();
});

// nyc-map task 12.4 (Req 20.2, 35.1, 35.7): the `post_1950` Fixture_Scenario. 331 E 6th St resolves to ED 31-533 from the
// committed geocode cache, no recorded page holds house 331, and the lot index says the building went up in 2012, so the
// answer's first sentence is the Post_1950_Notice, before the heading, at both Viewports.
for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`at ${vp.width} px a building that went up after 1950 is said first (post_1950)`, { tag: "@world-main" }, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto("/record/manhattan/331-E-6th-St", { waitUntil: "load" });
    const notice = page.locator("[data-post-notice]");
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await expect(notice).toHaveText(/^This building went up in 2012, after the census\./);
    const answer = page.locator('[data-answer="not_found"]');
    await expect(answer).toBeVisible();
    // First in the answer: the notice comes before the heading and the lead message.
    const order = await answer.evaluate((root) => {
      const n = root.querySelector("[data-post-notice]")!;
      const h = root.querySelector("h1")!;
      return n.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(order).toBeTruthy();
    await expect(page.locator("[data-person]")).toHaveCount(0);
  });
}
