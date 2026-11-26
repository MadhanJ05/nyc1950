// E2E_Suite, measurements (experience spec task 10.2; Req 4.12, 23.4, 27.5).
//   - Suggestion latency: p95 under 50 ms at 4x CPU throttling, over e2e/data/suggest-queries.json (every keystroke of every query).
//   - Layout shift: under 0.01 from the arrival of the `found` result until the last name has developed.
//   - Name_Side_Limit: Strip_Image and Name_Side_Thumbnail width-to-page ratio, Share_Card crop within the Share_Crop_Limit.
// The figures are written to tests/results/tmp/e2e/measurements.json and printed. Thresholds are never loosened here.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// The Name_Side_Limit of Req 23.1 (x <= 52.5% of the page width), restated here so that no app module is loaded.
const NAME_SIDE_LIMIT = 0.525;
type Box = { left: number; top: number; right: number; bottom: number };

/** Runs e2e/probe.ts under tsx (Playwright's loader cannot import the app's JSON data modules). Local only, no network. */
async function probe(...args: string[]): Promise<unknown> {
  const tsx = path.join(APP_DIR, "node_modules", ".bin", "tsx");
  const { stdout } = await promisify(execFile)(tsx, [path.join(APP_DIR, "e2e", "probe.ts"), ...args], { cwd: APP_DIR });
  return JSON.parse(stdout.trim().split("\n").pop()!);
}

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(APP_DIR, "..");
const OUT_DIR = path.join(REPO_DIR, "tests", "results", "tmp", "e2e");
const PAGES_DIR = path.join(APP_DIR, "tests", "fixtures", "ui", "pages");
const SHARE_CROP_LIMIT = 0.36;

async function record(key: string, value: unknown): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, "measurements.json");
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    /* first write */
  }
  all[key] = value;
  await writeFile(file, JSON.stringify(all, null, 2));
  console.log(`[measure] ${key}: ${JSON.stringify(value)}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Suggestion latency (Req 4.12)
// ---------------------------------------------------------------------------------------------------------------------

/** Nearest-rank percentile. */
const percentile = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)];
};

test("suggestion latency p95 is under 50 ms at 4x CPU throttling", { tag: "@world-main" }, async ({ page, context }) => {
  test.setTimeout(300_000);
  const queries = JSON.parse(await readFile(path.join(APP_DIR, "e2e", "data", "suggest-queries.json"), "utf8")) as string[];
  expect(queries.length).toBeGreaterThanOrEqual(50);

  await page.goto("/", { waitUntil: "load" });
  const input = page.locator('input[name="address"]');
  await input.focus(); // first focus loads the Suggestion_Index
  await input.fill("7");
  await expect(page.locator('[role="listbox"] [role="option"]').first()).toBeVisible();
  await input.fill("");

  // Per keystroke: from the `keydown` to the first paint after the `input` event, the way a visitor sees it (rAF, then a
  // message task that runs after that frame was produced).
  await page.evaluate(() => {
    const w = window as unknown as { __lat: number[]; __t0: number };
    w.__lat = [];
    const el = document.querySelector('input[name="address"]') as HTMLInputElement;
    el.addEventListener("keydown", () => (w.__t0 = performance.now()), true);
    el.addEventListener(
      "input",
      () => {
        const t0 = w.__t0;
        requestAnimationFrame(() => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => w.__lat.push(performance.now() - t0);
          ch.port2.postMessage(0);
        });
      },
      true,
    );
  });

  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  try {
    for (const q of queries) {
      await input.focus();
      for (const ch of q) {
        await page.keyboard.press(ch === " " ? "Space" : ch);
        await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));
      }
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));
    }
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
  const lat = (await page.evaluate(() => (window as unknown as { __lat: number[] }).__lat)).filter((x) => Number.isFinite(x));
  const typed = queries.reduce((n, q) => n + q.length, 0);
  expect(lat.length, "one sample per typed character (plus the clearing Backspaces)").toBeGreaterThanOrEqual(typed);
  const p95 = percentile(lat, 95);
  await record("suggestion_latency", {
    queries: queries.length,
    samples: lat.length,
    cpu_throttling: 4,
    p50_ms: +percentile(lat, 50).toFixed(1),
    p95_ms: +p95.toFixed(1),
    max_ms: +Math.max(...lat).toFixed(1),
  });
  expect(p95, `p95 over ${lat.length} keystrokes`).toBeLessThan(50);
});

// ---------------------------------------------------------------------------------------------------------------------
// Layout shift (Req 27.5)
// ---------------------------------------------------------------------------------------------------------------------

/** Installs the observers before the result arrives. `window.__cls()` resolves with the shift between arrival and the last develop. */
async function installShiftProbe(page: Page, fromStart = false): Promise<void> {
  await page.evaluate((fromNavigationStart) => {
    const w = window as unknown as Record<string, unknown>;
    const shifts: { t: number; v: number; src: string }[] = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { startTime: number; value: number; hadRecentInput: boolean; sources?: { node?: Element; previousRect: DOMRect; currentRect: DOMRect }[] }[]) {
        const src = (e.sources ?? []).map((x) => `${x.node?.tagName ?? "?"}.${String((x.node as HTMLElement | undefined)?.className ?? "").slice(0, 40)} ${Math.round(x.previousRect.y)}->${Math.round(x.currentRect.y)} h${Math.round(x.previousRect.height)}->${Math.round(x.currentRect.height)}`).join(" | ");
        if (!e.hadRecentInput) shifts.push({ t: e.startTime, v: e.value, src });
      }
    }).observe({ type: "layout-shift", buffered: true });

    let arrival = -1;
    let animations: Animation[] = [];
    const collect = () => {
      const named = document.getAnimations().filter((a) => /develop/.test((a as CSSAnimation).animationName ?? ""));
      for (const a of named) if (!animations.includes(a)) animations.push(a);
    };
    const mo = new MutationObserver(() => {
      if (arrival < 0 && document.querySelector("[data-person]")) arrival = performance.now();
      if (arrival >= 0) collect();
    });
    if (fromNavigationStart) arrival = 0;
    else if (document.querySelector("[data-person]")) arrival = performance.now();
    mo.observe(document.documentElement, { childList: true, subtree: true });

    w.__cls = async (): Promise<{ shift: number; developed: number; windowMs: number; entries: number; sources: string[] }> => {
      if (arrival < 0) throw new Error("no [data-person] ever arrived");
      // The last name has developed when no new develop animation shows up for a while and all have finished.
      for (let quiet = 0; quiet < 3; ) {
        const before = animations.length;
        collect();
        await Promise.all(animations.map((a) => a.finished.catch(() => undefined)));
        await new Promise((r) => setTimeout(r, 150));
        collect();
        quiet = animations.length === before ? quiet + 1 : 0;
      }
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      const end = performance.now();
      mo.disconnect();
      const inside = shifts.filter((s) => s.t >= arrival && s.t <= end);
      return { shift: inside.reduce((n, s) => n + s.v, 0), developed: animations.length, windowMs: end - arrival, entries: inside.length, sources: inside.map((x) => x.src) };
    };
  }, fromStart);
}

const shiftOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { __cls: () => Promise<{ shift: number; developed: number; windowMs: number; entries: number; sources: string[] }> }).__cls());

test("layout shift from the arrival of the found result to the last develop animation is under 0.01", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/", { waitUntil: "load" });
  await page.locator('input[name="address"]').focus();
  await page.keyboard.type("74 E 7th St");
  await page.locator('input[name="city"]').focus();
  await page.keyboard.type("Manhattan");
  await installShiftProbe(page);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-person]").first()).toBeVisible({ timeout: 30_000 });
  const m = await shiftOf(page);
  expect(m.developed, "develop animations seen").toBeGreaterThan(0);
  await record("layout_shift_search", { ...m, shift: +m.shift.toFixed(5), windowMs: Math.round(m.windowMs) });
  expect(m.shift, "layout shift").toBeLessThan(0.01);
});

for (const width of [390, 1440]) {
  test(`a direct load of the found Record_URL at ${width} px is the server-rendered record, with under 0.01 layout shift`, { tag: "@world-main" }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const requests: string[] = [];
    page.on("request", (r) => requests.push(new URL(r.url()).pathname));
    await page.goto("/record/manhattan/74-E-7th-St", { waitUntil: "commit" });
    await page.waitForLoadState("domcontentloaded");
    await installShiftProbe(page, true); // buffered observer: every shift since navigation start counts
    await expect(page.locator("[data-person]").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('img[src*="/api/reader/line/"]').first()).toBeVisible();
    expect(await page.locator("[data-reel]").count(), "no Reel in a Server_Rendered_Record").toBe(0);
    expect(await page.locator('[data-record][data-rendering="server"]').count(), "rendered on the server").toBe(1);
    const m = await shiftOf(page);
    // The reader chain (resolve, lookup, scan, read) is never called; the evidence images are plain GETs of the same API.
    expect(requests.filter((p) => p === "/api/resolve" || /^\/api\/reader\/(lookup|scan|read)$/.test(p)), "chain requests").toEqual([]);
    await record(`layout_shift_record_direct_${width}`, { ...m, shift: +m.shift.toFixed(5), windowMs: Math.round(m.windowMs) });
    expect(m.shift, "layout shift from navigation start to the last develop animation").toBeLessThan(0.01);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Name_Side_Limit and Share_Crop_Limit in `found` (Req 23.4)
// ---------------------------------------------------------------------------------------------------------------------

const pageFileOf = async (name: string): Promise<{ W: number; H: number }> => {
  const files = await readdir(PAGES_DIR);
  const hit = files.find((f) => f === name);
  if (!hit) throw new Error(`no fixture page ${name}`);
  const meta = await sharp(path.join(PAGES_DIR, hit)).metadata();
  return { W: meta.width!, H: meta.height! };
};

test("Strip_Image and Name_Side_Thumbnail widths stay within the Name_Side_Limit in found", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(120_000);
  const seen: { kind: "strip" | "thumb"; url: string; body: Buffer }[] = [];
  page.on("response", async (r) => {
    const u = new URL(r.url());
    const kind = u.pathname.startsWith("/api/reader/strip/") ? "strip" : u.pathname.startsWith("/api/reader/page/") && u.searchParams.get("size") === "thumb" ? "thumb" : null;
    if (kind && r.status() === 200) seen.push({ kind, url: r.url(), body: await r.body().catch(() => Buffer.alloc(0)) });
  });
  // The Search (strips on the reading screen), then the record (thumbnails).
  await page.goto("/", { waitUntil: "load" });
  await page.locator('input[name="address"]').focus();
  await page.keyboard.type("74 E 7th St");
  await page.locator('input[name="city"]').focus();
  await page.keyboard.type("Manhattan");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-person]").first()).toBeVisible({ timeout: 30_000 });
  // Lazy images start only near the viewport; on Map_Home the record scrolls inside the Panel, so each is scrolled to.
  await page.evaluate(async () => {
    for (const i of [...document.images]) {
      if (i.complete) continue;
      i.scrollIntoView({ block: "center" });
      await i.decode().catch(() => 0);
    }
  });
  await page.goto("/record/manhattan/74-E-7th-St", { waitUntil: "load" });
  await expect(page.locator("[data-person]").first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);

  const strips = seen.filter((s) => s.kind === "strip");
  const thumbs = seen.filter((s) => s.kind === "thumb");
  expect(strips.length, "strip responses seen").toBeGreaterThan(0);
  // The found record shows line crops, not thumbnails (the Evidence_Figure picks the thumbnail only without detected
  // geometry), so the thumbnail route is also asked directly for every page the strips came from.
  for (const s of strips) {
    const u = new URL(s.url);
    const res = await page.request.get(`/api/reader/page/${u.pathname.split("/").slice(-2).join("/")}?size=thumb`);
    expect(res.status(), `thumbnail of ${u.pathname}`).toBe(200);
    thumbs.push({ kind: "thumb", url: `${u.origin}/api/reader/page/${u.pathname.split("/").slice(-2).join("/")}?size=thumb`, body: await res.body() });
  }
  expect(thumbs.length, "thumbnail responses").toBeGreaterThan(0);

  const report: Record<string, number> = {};
  for (const s of [...strips, ...thumbs]) {
    const file = decodeURIComponent(new URL(s.url).pathname.split("/").pop()!);
    const { W, H } = await pageFileOf(file);
    const img = await sharp(s.body).metadata();
    const iw = img.width!;
    const ih = img.height!;
    if (s.kind === "strip") {
      const box = (await probe("strip", String(W), String(H))) as Box;
      // The right edge of the strip's source box, rebuilt from the delivered image (half a pixel of rounding allowed).
      const right = box.left + ((iw - 0.5) / ih) * (box.bottom - box.top);
      expect(Math.floor(right), `strip ${file}`).toBeLessThanOrEqual(Math.floor(W * NAME_SIDE_LIMIT));
      expect(box.right, `strip box ${file}`).toBeLessThanOrEqual(Math.floor(W * NAME_SIDE_LIMIT));
      report[`strip_${file}`] = +(right / W).toFixed(4);
    } else {
      // The thumbnail is x 0 to floor(W x 0.525) over the full height.
      const widthRatio = ((iw - 0.5) / ih) * (H / W);
      expect(widthRatio, `thumbnail ${file}`).toBeLessThanOrEqual(Math.floor(W * NAME_SIDE_LIMIT) / W + 1e-9);
      report[`thumb_${file}`] = +(((iw / ih) * H) / W).toFixed(4);
    }
  }
  await record("name_side_widths", { limit: NAME_SIDE_LIMIT, strips: strips.length, thumbs: thumbs.length, ratios: report });
});

test("the Share_Card crop of found stays within the Share_Crop_Limit", { tag: "@world-main" }, async () => {
  const c = (await probe("share")) as { file: string; W: number; H: number; box: Box; width: number; height: number };
  expect(c.box.right, "source box right edge").toBeLessThanOrEqual(Math.floor(c.W * SHARE_CROP_LIMIT));
  // The delivered crop image, scaled back to page pixels, ends at its box's right edge (half a pixel of rounding allowed).
  const scale = (c.box.bottom - c.box.top) / c.height;
  const right = c.box.left + c.width * scale;
  const rounding = c.width === c.box.right - c.box.left ? 0 : 0.5 * scale;
  expect(right, "crop right edge in page pixels").toBeLessThanOrEqual(Math.floor(c.W * SHARE_CROP_LIMIT) + rounding + 1e-6);
  await record("share_crop", { limit: SHARE_CROP_LIMIT, box_right_ratio: +(c.box.right / c.W).toFixed(4), crop_px: [c.width, c.height] });
});
