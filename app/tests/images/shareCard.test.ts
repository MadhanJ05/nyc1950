// The Share_Card (experience task 8.1; Requirements 17.2 to 17.7, 23.1): the crop rules, the cache-only bindings in
// Fixture_Mode (no network, no model call) and the rendered 1200 x 630 PNG of a found and a text-only card.
// Writes the PNGs to tests/results/tmp/share/ (scratch, gitignored). Reads no answer key and no reader baseline.
// **Validates: Requirements 17.3, 17.4, 17.5, 17.6, 17.7**
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { suppressionKey } from "../../src/lib/reader/evidence";
import { BOX_HEADER } from "../../src/lib/reader/images";
import { NAME_SIDE_LIMIT, calibratedGeometry, gridBands, type PageGeometry } from "../../src/lib/reader/lineGeometry";
import { FONT_FILE, SHARE_CARD_CACHE_CONTROL, renderShareCard } from "../../src/lib/images/shareCardResponse";
import { SHARE_CROP_LIMIT, SHARE_MAX_LINES, cropBlocked, cropLines, shareCrop, shareCropBox, type ShareCropDeps } from "../../src/lib/images/shareCard";
import { bindShareDeps } from "../../src/lib/images/shareDeps";
import { AVG_ADVANCE_EM, CARD_COLORS, NBSP, TITLE_WIDTH, cardDisplayTitle, cardTitle, displayTitle, plateCaption, titleSize } from "../../src/lib/images/shareCardView";


const APP = join(__dirname, "..", "..");
const OUT = join(APP, "..", "tests", "results", "tmp", "share");
const PAGE = { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" };
const ADDRESS = "74 E 7th St";

const env = (world: "main" | "calibrated" | "withheld") => ({ READER_FIXTURES: "1", READER_FIXTURE_WORLD: world });

/** The fixture deps with a counter on the page-image fetch. */
function counted(world: "main" | "calibrated" | "withheld", sup?: Set<string>): { deps: ShareCropDeps; fetches: () => number } {
  const deps = bindShareDeps(env(world));
  if (deps === null) throw new Error("fixture deps");
  let n = 0;
  const fetch: ShareCropDeps["fetch"] = (url, init) => {
    n += 1;
    return deps.fetch(url, init);
  };
  return { deps: { ...deps, fetch, ...(sup ? { suppressions: async () => sup } : {}) }, fetches: () => n };
}

const detected = (): PageGeometry => ({ v: 1, version: "t", source: "detected", bands: gridBands(0.2, 0.03, 0.013) });

describe("crop geometry", () => {
  it("covers at most six lines and keeps the right edge within the strict Share_Crop_Limit (0.36)", () => {
    expect(cropLines({ first_line: 3, last_line: 4 })).toEqual({ first: 3, last: 4 });
    expect(cropLines({ first_line: 3, last_line: 20 })).toEqual({ first: 3, last: 3 + SHARE_MAX_LINES - 1 });
    fc.assert(
      fc.property(fc.integer({ min: 400, max: 7000 }), fc.integer({ min: 400, max: 7000 }), fc.integer({ min: 1, max: 30 }), fc.integer({ min: 1, max: 30 }), (W, H, a, b) => {
        const first = Math.min(a, b);
        const last = Math.min(Math.max(a, b), first + SHARE_MAX_LINES - 1);
        const box = shareCropBox(detected(), first, last, W, H);
        if (box === null) return true;
        return box.right <= Math.floor(W * SHARE_CROP_LIMIT) && box.right <= Math.floor(W * NAME_SIDE_LIMIT) && box.left === Math.floor(W * 0.06) && box.left < box.right;
      }),
      { numRuns: 100 },
    );
  });

  it("blocks on a suppressed line in range, an overlapping suppressed band or an overlapping suppressed header", () => {
    const geo = detected();
    const W = 2000;
    const H = 3000;
    const box = shareCropBox(geo, 2, 4, W, H)!;
    const none = new Set<string>();
    expect(cropBlocked(PAGE, none, geo, 2, 4, box, W, H)).toBe(false);
    expect(cropBlocked(PAGE, new Set([suppressionKey(PAGE.ed, PAGE.file, 3)]), geo, 2, 4, box, W, H)).toBe(true);
    expect(cropBlocked(PAGE, new Set([suppressionKey(PAGE.ed, PAGE.file, 20)]), geo, 2, 4, box, W, H)).toBe(false);
    const header = new Set([`${PAGE.ed}|${PAGE.file}|header`]);
    expect(cropBlocked(PAGE, header, geo, 2, 4, box, W, H)).toBe(false); // the header sits right of the limit
    const wide = { ...box, right: Math.floor(W * (BOX_HEADER[0] / 100)) + 50, top: 0, bottom: H };
    expect(cropBlocked(PAGE, header, geo, 2, 4, wide, W, H)).toBe(true);
  });

  it("returns no box for a geometry without the band", () => {
    expect(shareCropBox({ ...detected(), bands: [] }, 1, 2, 1000, 1000)).toBeNull();
  });
});

describe("shareCrop in Fixture_Mode", () => {
  it("cuts a crop of the first lines of sheet 7 with one page fetch", async () => {
    const { deps, fetches } = counted("main");
    const crop = await shareCrop("manhattan", ADDRESS, deps);
    expect(crop).not.toBeNull();
    expect(crop!.ed).toBe(PAGE.ed);
    expect(crop!.file).toBe(PAGE.file);
    expect(crop!.firstLine).toBe(1);
    expect(crop!.lastLine).toBeLessThanOrEqual(SHARE_MAX_LINES);
    expect(fetches()).toBe(1);
    const meta = await sharp(crop!.jpeg).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBeLessThanOrEqual(1200);
  });

  it("gives no crop for a calibrated-only page and for a withheld page, with no page fetch", async () => {
    for (const world of ["calibrated", "withheld"] as const) {
      const { deps, fetches } = counted(world);
      expect(await shareCrop("manhattan", ADDRESS, deps)).toBeNull();
      expect(fetches()).toBe(0);
    }
  });

  it("gives no crop, and no S3 request, when a line in the crop range is suppressed", async () => {
    const { deps, fetches } = counted("main", new Set([suppressionKey(PAGE.ed, PAGE.file, 2)]));
    expect(await shareCrop("manhattan", ADDRESS, deps)).toBeNull();
    expect(fetches()).toBe(0);
  });

  it("gives no crop for an address that is not in the geocode cache (the geocoder is never called)", async () => {
    const { deps, fetches } = counted("main");
    expect(await shareCrop("manhattan", "99999 Nowhere Blvd", deps)).toBeNull();
    expect(await shareCrop("manhattan", "no house number here", deps)).toBeNull();
    expect(fetches()).toBe(0);
  });

  it("is refused in production Fixture_Mode (text-only deps are null)", () => {
    expect(bindShareDeps({ READER_FIXTURES: "1", VERCEL_ENV: "production" })).toBeNull();
  });
});

describe("renderShareCard", () => {
  const png = async (res: Response): Promise<{ w: number; h: number; type: string | null; cc: string | null; bytes: Buffer }> => {
    const bytes = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(bytes).metadata();
    return { w: meta.width ?? 0, h: meta.height ?? 0, type: res.headers.get("content-type"), cc: res.headers.get("cache-control"), bytes };
  };

  it("renders the found card and the text-only cards as 1200 x 630 PNGs with max-age=86400", async () => {
    mkdirSync(OUT, { recursive: true });
    const found = await png(await renderShareCard("manhattan", "74-E-7th-St", bindShareDeps(env("main"))));
    const withheld = await png(await renderShareCard("manhattan", "74-E-7th-St", bindShareDeps(env("withheld"))));
    const calibrated = await png(await renderShareCard("manhattan", "74-E-7th-St", bindShareDeps(env("calibrated"))));
    const unplaced = await png(await renderShareCard("boston", "200-Bremen-St-East-Boston-with-a-very-long-address-that-goes-on-and-on-and-on-and-on-and-on", null));
    writeFileSync(join(OUT, "share-found.png"), found.bytes);
    writeFileSync(join(OUT, "share-withheld.png"), withheld.bytes);
    writeFileSync(join(OUT, "share-calibrated.png"), calibrated.bytes);
    writeFileSync(join(OUT, "share-long.png"), unplaced.bytes);
    for (const r of [found, withheld, calibrated, unplaced]) {
      expect([r.w, r.h]).toEqual([1200, 630]);
      expect(r.type).toBe("image/png");
      expect(r.cc).toBe(SHARE_CARD_CACHE_CONTROL);
    }
    expect(SHARE_CARD_CACHE_CONTROL).toBe("public, max-age=86400");
    // A crop adds page pixels: the found card carries far more detail than the type-only ones.
    expect(found.bytes.length).toBeGreaterThan(withheld.bytes.length);
    expect(withheld.bytes.equals(calibrated.bytes)).toBe(true);
  });
});

describe("card copy and assets", () => {
  it("keeps the title form, the plate caption without a person, and cuts only very long titles", () => {
    expect(cardTitle(ADDRESS)).toBe("Who lived at 74 E 7th St in 1950?");
    expect(displayTitle(cardTitle(ADDRESS))).toBe(cardTitle(ADDRESS));
    expect(Array.from(displayTitle("x".repeat(300))).length).toBe(84);
    expect(plateCaption("31-533", 1, 6)).toEqual(["1950 census, enumeration district 31-533", "Lines 1\u20136, as written"]);
    expect(plateCaption("31-533", 4, 4)[1]).toBe("Line 4, as written");
  });

  it("never breaks the address inside itself: no-break spaces, and a smaller font for a long address", () => {
    const shown = cardDisplayTitle(ADDRESS);
    expect(shown).toBe(`Who lived at 74${NBSP}E${NBSP}7th${NBSP}St${NBSP}in${NBSP}1950?`);
    expect(shown.replaceAll(NBSP, " ")).toBe(cardTitle(ADDRESS));
    // The only ordinary spaces are those of "Who lived at": the line can break there and nowhere else.
    expect(shown.split(" ")).toHaveLength(4); // "Who", "lived", "at", then the address and "in 1950?" as one run
    const long = cardDisplayTitle("1234 West 125th Street Apartment Building");
    for (const narrow of [false, true]) {
      expect(titleSize(long, narrow)).toBeLessThan(titleSize(shown, narrow));
      const run = Math.max(...long.split(" ").map((w) => Array.from(w).length));
      const size = titleSize(long, narrow);
      expect(size === 24 || size * AVG_ADVANCE_EM * run <= (narrow ? TITLE_WIDTH.narrow : TITLE_WIDTH.wide)).toBe(true);
    }
  });

  it("copies the palette tokens exactly from tokens.css", () => {
    const css = readFileSync(join(APP, "src", "app", "styles", "tokens.css"), "utf8");
    const token = (name: string): string => new RegExp(`--${name}:\\s*([^;]+);`).exec(css)![1].trim();
    expect(CARD_COLORS.ink).toBe(token("ink"));
    expect(CARD_COLORS.paper).toBe(token("paper"));
    expect(CARD_COLORS.paper2).toBe(token("paper-2"));
    expect(CARD_COLORS.sepia).toBe(token("sepia"));
    expect(CARD_COLORS.smoke).toBe(token("smoke"));
    expect(CARD_COLORS.lamp).toBe(token("lamp"));
    expect(CARD_COLORS.lampSoft).toBe(token("lamp-soft"));
  });

  it("ships the font and its licence together, and calibrated geometry is never `detected`", () => {
    const dir = join(APP, ...FONT_FILE.slice(0, -1));
    expect(readFileSync(join(dir, "InstrumentSerif-Regular.ttf")).length).toBeGreaterThan(10_000);
    expect(readFileSync(join(dir, "OFL.txt"), "utf8")).toContain("SIL Open Font License");
    expect(calibratedGeometry().source).toBe("calibrated");
  });
});
