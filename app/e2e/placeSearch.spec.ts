// E2E_Suite, place search (nyc-map task 31.5; Req 68): on Map_Home the Map_Search_Field finds a Landmark by name, and
// choosing it flies the map there and opens its Landmark_Card with no Search (no resolver or reader request); a whole
// place name sent with Enter goes to the place (San Juan Hill's page for "Lincoln Center").
import { test, expect } from "./fixtures";

const SEARCH = /^\/api\/(resolve|reader\/)/;

for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`at ${vp.width} px a place found by name opens on the map, and Enter on a whole name goes there`, { tag: "@world-main" }, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(vp);
    const searches: string[] = [];
    page.on("request", (r) => {
      const p = new URL(r.url()).pathname;
      if (SEARCH.test(p)) searches.push(p);
    });
    await page.goto("/", { waitUntil: "load" });
    const field = page.getByRole("combobox").first();
    await field.click();
    await field.fill("Hotel Ast");
    const option = page.getByRole("option", { name: "Hotel Astor, 1950 landmark · Hotel" });
    await expect(option).toBeVisible({ timeout: 15_000 });
    await option.click();
    await expect(field).toHaveValue("Hotel Astor");
    const card = page.locator('[data-landmark-card="hotel-astor"]');
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Hotel Astor", { timeout: 20_000 });
    // The map flew there: the camera in the URL is at the Hotel Astor's corner (Broadway and 44th).
    await expect.poll(() => new URL(page.url()).searchParams.get("at") ?? "", { timeout: 15_000 }).toMatch(/^40\.75\d*,-73\.98\d*,/);
    expect(searches, "choosing a place starts no Search").toEqual([]);

    // The card stands in for the Panel's content, the field with it; closing the card brings it back.
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await field.fill("Lincoln Center");
    await field.press("Enter");
    await page.waitForURL(/\/erased\/san-juan-hill/, { timeout: 20_000 });
    expect(searches, "a place name sent with Enter starts no Search").toEqual([]);
  });
}
