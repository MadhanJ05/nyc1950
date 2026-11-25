// Strip route and strip render (experience Req 7) and the Header_Crop on a Withheld_Page (Req 7.7, 22.5).
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { handleHeaderCrop, handleStrip, STRIP_CACHE_CONTROL } from "../../src/lib/reader/handlers";
import { MASK_RGB, maskRects, renderStrip, suppressedLinesOf, withheld } from "../../src/lib/images/pageImage";
import { CURRENT, ED, FILE, PAGE, detectedGeometry, headerKey, lineKey, makeRig, splitPage } from "./helpers";

const req = new Request("https://example.test/api/reader/strip/x");
const params = (over: object = {}) => ({ ed: ED, file: FILE, g: CURRENT.g, s: CURRENT.s, current: CURRENT, ...over });

async function noisePage(W = 1400, H = 1800): Promise<Uint8Array> {
  const buf = await sharp({
    create: { width: W, height: H, channels: 3, background: { r: 128, g: 128, b: 128 }, noise: { type: "gaussian", mean: 128, sigma: 70 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
  return new Uint8Array(buf);
}

describe("Strip route", () => {
  it("answers 404 not_found with no S3 request for a page that is not in the Page_Index", async () => {
    const rig = await makeRig({ image: await splitPage(300, 400) });
    const res = await handleStrip(req, rig.deps, params({ file: "other.jpg" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("not_found");
    expect(rig.fetchUrls).toHaveLength(0);
  });

  it("answers 503 when the Suppression_List cannot be loaded, with no S3 request", async () => {
    const rig = await makeRig({ image: await splitPage(300, 400), suppressionsFail: true });
    const res = await handleStrip(req, rig.deps, params());
    expect(res.status).toBe(503);
    expect(rig.fetchUrls).toHaveLength(0);
  });

  it.each([
    ["no geometry", null],
    ["calibrated geometry", detectedGeometry("calibrated")],
  ] as const)("answers 410 withheld, no-store and no S3 request for a suppressed line on a page with %s", async (_name, geometry) => {
    const rig = await makeRig({ image: await splitPage(300, 400), suppress: [lineKey(4)], geometry });
    const res = await handleStrip(req, rig.deps, params());
    expect(res.status).toBe(410);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).error).toBe("withheld");
    expect(rig.fetchUrls).toHaveLength(0);
  });

  it("serves a page whose suppressed line has detected geometry, masked", async () => {
    const rig = await makeRig({ image: await splitPage(300, 400), suppress: [lineKey(4)], geometry: detectedGeometry() });
    expect((await handleStrip(req, rig.deps, params())).status).toBe(200);
  });

  it("answers 502 source_unavailable with no-store when the fetch fails", async () => {
    const rig = await makeRig({ image: new Uint8Array(), fetchStatus: 503 });
    const res = await handleStrip(req, rig.deps, params());
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).error).toBe("source_unavailable");
  });

  it("answers 502 when the bytes are not an image", async () => {
    const rig = await makeRig({ image: new Uint8Array([1, 2, 3, 4]) });
    expect((await handleStrip(req, rig.deps, params())).status).toBe(502);
  });

  it("caches forever only when g and s are current, and always sends nosniff", async () => {
    const rig = await makeRig({ image: await noisePage() });
    const ok = await handleStrip(req, rig.deps, params());
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(ok.headers.get("cache-control")).toBe(STRIP_CACHE_CONTROL);
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    for (const over of [{ s: "old00000" }, { g: "old" }, { g: null }, { s: null }]) {
      const res = await handleStrip(req, rig.deps, params(over));
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

describe("renderStrip", () => {
  it("returns a one-channel JPEG at most 700 px high and 20 KB, from the x 5% to 18% box", async () => {
    const out = await renderStrip(await noisePage(), null, []);
    expect(out.byteLength).toBeLessThanOrEqual(20 * 1024);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.channels).toBe(1);
    expect(meta.height).toBeLessThanOrEqual(700);
    // 13% x 52% of a 1400 x 1800 page is 182 x 936: the aspect ratio is kept.
    expect(Math.abs(meta.width! / meta.height! - 182 / 936)).toBeLessThan(0.01);
  });

  it("paints the paper-2 mask over a suppressed line's band when it is inside the box, and nowhere else", async () => {
    const W = 1000;
    const H = 1400;
    const geo = detectedGeometry();
    const img = new Uint8Array(await sharp({ create: { width: W, height: H, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer());
    const gray = Math.round(0.2126 * MASK_RGB.r + 0.7152 * MASK_RGB.g + 0.0722 * MASK_RGB.b);

    // Strip box y: 17% to 69% of H. Line 3 spans 14% to 16%: above the box, so nothing is painted.
    const outside = await sharp(await renderStrip(img, geo, [3])).raw().toBuffer();
    expect(outside.reduce((m, v) => Math.max(m, v), 0)).toBeLessThan(10);

    // Line 13 spans 34% to 36%: inside the box.
    const r = await sharp(await renderStrip(img, geo, [13])).raw().toBuffer({ resolveWithObject: true });
    const row = (y: number): number => r.data[(y * r.info.width + Math.floor(r.info.width / 2)) * r.info.channels]!;
    const yAt = (pct: number): number => Math.floor(((pct - 17) / 52) * r.info.height);
    expect(Math.abs(row(yAt(35)) - gray)).toBeLessThan(12);
    expect(row(yAt(25))).toBeLessThan(10);
    expect(row(yAt(55))).toBeLessThan(10);
  });

  it("makes no mask rectangle for a page that is not detected", () => {
    expect(maskRects(PAGE, new Set([lineKey(2)]), detectedGeometry("calibrated"), 1000, 1400)).toEqual([]);
    expect(maskRects(PAGE, new Set([lineKey(2)]), null, 1000, 1400)).toEqual([]);
  });
});

describe("withheld", () => {
  it("needs a suppressed line and geometry that is not detected", () => {
    const sup = new Set([lineKey(7)]);
    expect(withheld(PAGE, sup, null)).toBe(true);
    expect(withheld(PAGE, sup, detectedGeometry("calibrated"))).toBe(true);
    expect(withheld(PAGE, sup, detectedGeometry())).toBe(false);
    expect(withheld(PAGE, new Set(), null)).toBe(false);
    expect(withheld(PAGE, new Set([headerKey()]), null)).toBe(false); // a header alone does not withhold the page
    expect(suppressedLinesOf(PAGE, new Set([lineKey(7), lineKey(2), "x|y|3"]))).toEqual([2, 7]);
  });
});

describe("Header_Crop on a Withheld_Page", () => {
  const hreq = new Request("https://example.test/api/reader/header/x");
  it("answers 410 withheld with no-store and no S3 request", async () => {
    const rig = await makeRig({ image: await splitPage(300, 400), suppress: [lineKey(4)] });
    const res = await handleHeaderCrop(hreq, rig.deps, { ed: ED, file: FILE });
    expect(res.status).toBe(410);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(rig.fetchUrls).toHaveLength(0);
  });
  it("still serves the crop when the suppressed line's geometry is detected", async () => {
    const rig = await makeRig({ image: await noisePage(), suppress: [lineKey(4)], geometry: detectedGeometry() });
    expect((await handleHeaderCrop(hreq, rig.deps, { ed: ED, file: FILE })).status).toBe(200);
  });
});
