// The Block_Route (nyc-map task 30.3, 30.6; Req 67.1, 67.2): a block's 1939–41 photos in lot order, from the portal's
// block search, read until a short page (at most 12), only the block's own identifiers, one per lot; the same admission as
// the Photo_Route; the listing stored unsigned for 30 days and signed on every answer; each lot's record seeded; caps,
// Gate, failures and Fixture_Mode. Search pages are built from the recorded page's own item markup; no network.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blockLots, blockSearchUrl, handleBlockRequest, listingKey, MAX_PAGES, PAGE_SIZE, parseBlockQuery, readListing, type BlockRouteDeps } from "@/lib/photos/blockRoute";
import { Gate, recordValue } from "@/lib/photos/photoRoute";
import type { ArchiveRecord } from "@/lib/photos/search";
import { MemoryPhotoStore } from "@/lib/photos/store";
import { photoToken, thumbToken } from "@/lib/photos/token";
import { makeTmpDir } from "../ui/tmpDir";

const SECRET = "block-route-test-key";
const RECORDED = readFileSync(path.join(__dirname, "data", "search-74-e-7th.html"), "utf8");
const ITEM = RECORDED.slice(RECORDED.indexOf('<div class="one_sixth'), RECORDED.indexOf('<div class="pagination"'));
const IO_OF = (n: number): string => `IO_00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** One result item as the portal writes it, for `identifier`, with its own record and title. */
function item(identifier: string, n: number, title: string | null): string {
  return ITEM.replaceAll("IO_eba6192b-412f-4a5d-83bc-8d1351c9e435", IO_OF(n))
    .replaceAll("nynyma_rec0040_1_00448_0021", identifier)
    .replaceAll("74 East 7 Street", title ?? "");
}
const page = (items: string[]): string => `<html><body><div class="results">${items.join("")}</div><div class="pagination"></div></body></html>`;
const id = (block: number, lot: number, suffix = ""): string => `nynyma_rec0040_1_${String(block).padStart(5, "0")}_${String(lot).padStart(4, "0")}${suffix}`;

function archive(pages: Record<string, { status: number; body: string }>) {
  const calls: string[] = [];
  const fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    const p = pages[u];
    return p ? new Response(p.body, { status: p.status }) : new Response("missing", { status: 500 });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const req = (q: string, method = "GET") => new Request(`https://example.test/api/block${q}`, { method });
function deps(over: Partial<BlockRouteDeps> = {}): BlockRouteDeps & { store: MemoryPhotoStore } {
  return { env: { PHOTO_TOKEN_SECRET: SECRET }, fetch: archive({}).fetch, lotBbls: async () => new Set(["1010160036"]), store: new MemoryPhotoStore(), gate: new Gate(), log: () => undefined, ...over } as BlockRouteDeps & {
    store: MemoryPhotoStore;
  };
}

const rec = (identifier: string, n: number, title: string | null = null): ArchiveRecord => ({ io: IO_OF(n), identifier, title });

describe("blockLots: the block's own lots", () => {
  it("keeps the block's identifiers only, one per lot (the plain file, else the first letter), in lot order", () => {
    const lots = blockLots(
      [
        rec(id(1016, 44), 1, "218 West 45 Street"),
        rec(id(1016, 15, "b"), 2, "221 West 44 Street"),
        rec(id(1016, 15, "a"), 3, "221 West 44 Street"),
        rec(id(1016, 36, "a"), 4),
        rec(id(1016, 36), 5, "1515 Broadway"),
        rec(id(1017, 1), 6), // another block
        rec("nynyma_rec0040_3_01016_0001", 7), // another borough
        rec(`${id(1016, 1)}x1`, 8), // a near name
        rec(id(1016, 5), 9, "245 West 44 Street"),
        { io: "not-an-io", identifier: id(1016, 7), title: null },
      ],
      1,
      1016,
    );
    expect(lots).toEqual([
      { lot: 5, io: IO_OF(9), title: "245 West 44 Street" },
      { lot: 15, io: IO_OF(2), title: "221 West 44 Street" },
      { lot: 36, io: IO_OF(5), title: "1515 Broadway" },
      { lot: 44, io: IO_OF(1), title: "218 West 45 Street" },
    ]);
  });

  it("asks the portal for the block's pages, and reads only bbl then t", () => {
    expect(blockSearchUrl(1, 1134, 1)).toBe("https://nycrecords.access.preservica.com/?s=nynyma_rec0040_1_01134_%2A");
    expect(blockSearchUrl(1, 1134, 3)).toBe("https://nycrecords.access.preservica.com/?pg=3&s=nynyma_rec0040_1_01134_%2A");
    expect(parseBlockQuery(new URLSearchParams("bbl=1010160036"))).toEqual({ bbl: "1010160036", token: null });
    expect(parseBlockQuery(new URLSearchParams("bbl=3012020041&t=0123456789abcdef"))).toEqual({ bbl: "3012020041", token: "0123456789abcdef" });
    for (const bad of ["", "t=0123456789abcdef&bbl=1010160036", "bbl=101016003", "bbl=6010160036", "bbl=1010160036&t=XYZ", "bbl=1010160036&x=1", "bbl=1010160036&t=0123456789abcdef&t=0123456789abcdef"])
      expect(parseBlockQuery(new URLSearchParams(bad)), bad).toBeNull();
  });
});

describe("the Block_Route", () => {
  const one = page([item(id(1016, 36), 36, "1515 Broadway"), item(id(1016, 1), 1, "700-718 8 Avenue"), item(id(1016, 44), 44, null)]);

  it("lists the block in lot order, each lot signed with this environment's key, cached 30 days at the CDN", async () => {
    const a = archive({ [blockSearchUrl(1, 1016, 1)]: { status: 200, body: one } });
    const d = deps({ fetch: a.fetch });
    const res = await handleBlockRequest(req("?bbl=1010160036"), d);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=2592000, s-maxage=2592000");
    expect(res.headers.get("cdn-cache-control")).toBe("public, max-age=2592000");
    const body = (await res.json()) as { boro: number; block: number; lots: { bbl: string; lot: number; title: string | null; t: string; thumb: string }[] };
    expect(body.boro).toBe(1);
    expect(body.block).toBe(1016);
    expect(body.lots.map((l) => [l.lot, l.title])).toEqual([
      [1, "700-718 8 Avenue"],
      [36, "1515 Broadway"],
      [44, null],
    ]);
    expect(body.lots[1]).toEqual({
      bbl: "1010160036",
      lot: 36,
      title: "1515 Broadway",
      t: photoToken("1010160036", SECRET),
      thumb: `/api/photo/thumb?io=${IO_OF(36)}&t=${thumbToken(IO_OF(36), SECRET)}`,
    });
    expect(a.calls).toEqual([blockSearchUrl(1, 1016, 1)]);
  });

  it("reads the next page after a full one, stops at a short one, and never reads more than 12", async () => {
    const full = (p: number) => page(Array.from({ length: PAGE_SIZE }, (_, i) => item(id(1016, p * 100 + i), p * 100 + i, null)));
    const a = archive({ [blockSearchUrl(1, 1016, 1)]: { status: 200, body: full(0) }, [blockSearchUrl(1, 1016, 2)]: { status: 200, body: page([item(id(1016, 9000), 9000, null)]) } });
    const res = await handleBlockRequest(req("?bbl=1010160036"), deps({ fetch: a.fetch }));
    expect(((await res.json()) as { lots: unknown[] }).lots).toHaveLength(PAGE_SIZE + 1);
    expect(a.calls).toEqual([blockSearchUrl(1, 1016, 1), blockSearchUrl(1, 1016, 2)]);

    const pages: Record<string, { status: number; body: string }> = {};
    for (let p = 1; p <= MAX_PAGES + 2; p++) pages[blockSearchUrl(1, 1016, p)] = { status: 200, body: full(p) };
    const all = archive(pages);
    expect((await handleBlockRequest(req("?bbl=1010160036"), deps({ fetch: all.fetch }))).status).toBe(200);
    expect(all.calls).toHaveLength(MAX_PAGES);
  });

  it("keeps the listing unsigned in the store for the next request, and seeds each lot's record for the Photo_Route", async () => {
    const a = archive({ [blockSearchUrl(1, 1016, 1)]: { status: 200, body: one } });
    const d = deps({ fetch: a.fetch });
    await handleBlockRequest(req("?bbl=1010160036"), d);
    const stored = await d.store.getValue(listingKey(1, 1016));
    expect(stored).not.toContain('"t"');
    expect(readListing(stored, 1, 1016)?.lots.map((l) => l.lot)).toEqual([1, 36, 44]);
    expect(await d.store.getRecord("1010160036")).toBe(recordValue(IO_OF(36), "1515 Broadway"));
    expect(await d.store.getRecord("1010160044")).toBe(recordValue(IO_OF(44), null));
    // Another lot of the block is answered from the store: no second search.
    const again = await handleBlockRequest(req(`?bbl=1010160044&t=${photoToken("1010160044", SECRET)}`), d);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { lots: { t: string }[] }).lots[0].t).toBe(photoToken("1010160001", SECRET));
    expect(a.calls).toHaveLength(1);
  });

  it("admits the Photo_Route's lots only: a Lot_Index or Landmark_Photo lot, or any lot with its Photo_Token", async () => {
    const a = archive({ [blockSearchUrl(1, 1134, 1)]: { status: 200, body: page([]) }, [blockSearchUrl(1, 1016, 1)]: { status: 200, body: one } });
    const d = deps({ fetch: a.fetch, lotBbls: async () => new Set(["1010160036"]) });
    expect((await handleBlockRequest(req("?bbl=1010160036"), d)).status).toBe(200);
    // A 1940 lot that no longer exists (in no index) with its Photo_Token: admitted.
    expect((await handleBlockRequest(req(`?bbl=1011349999&t=${photoToken("1011349999", SECRET)}`), d)).status).toBe(200);
    const calls = a.calls.length;
    for (const q of ["?bbl=1011340011", `?bbl=1011340011&t=${photoToken("1011340011", "another-key")}`, "?bbl=3012020041"]) {
      const res = await handleBlockRequest(req(q), d);
      expect(res.status, q).toBe(404);
      expect(res.headers.get("cache-control"), q).toBe("public, max-age=86400, s-maxage=86400");
    }
    expect(a.calls).toHaveLength(calls);
    // No key: no listing could be signed.
    expect((await handleBlockRequest(req("?bbl=1010160036"), deps({ env: {} }))).status).toBe(404);
    // The Lot_Index can't be read: 503, nothing looked up.
    expect((await handleBlockRequest(req("?bbl=1010160036"), deps({ lotBbls: () => Promise.reject(new Error("x")) }))).status).toBe(503);
    expect((await handleBlockRequest(req("?bbl=1010160036", "POST"), d)).status).toBe(405);
  });

  it("answers 503 at the shared daily cap or a full Gate, and 502 (an hour) when the portal fails", async () => {
    const ok = archive({ [blockSearchUrl(1, 1016, 1)]: { status: 200, body: one } });
    const capped = await handleBlockRequest(req("?bbl=1010160036"), deps({ fetch: ok.fetch, dailyCap: 0 }));
    expect(capped.status).toBe(503);
    expect(capped.headers.get("retry-after")).toBe("60");
    expect(ok.calls).toEqual([]);
    const busy = await handleBlockRequest(req("?bbl=1010160036"), deps({ fetch: ok.fetch, gate: new Gate(0, 0) }));
    expect(busy.status).toBe(503);
    expect(ok.calls).toEqual([]);
    const down = await handleBlockRequest(req("?bbl=1010160036"), deps({ fetch: archive({ [blockSearchUrl(1, 1016, 1)]: { status: 500, body: "" } }).fetch }));
    expect(down.status).toBe(502);
    expect(down.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=3600");
  });

  it("serves the recorded listing in Fixture_Mode, signed with the run's key, and refuses Fixture_Mode in production", async () => {
    const root = makeTmpDir("block-fixture");
    mkdirSync(path.join(root, "tests", "fixtures", "blocks"), { recursive: true });
    writeFileSync(path.join(root, "tests", "fixtures", "blocks", "1-01016.json"), JSON.stringify({ boro: 1, block: 1016, lots: [{ lot: 36, io: IO_OF(36), title: "1515 Broadway" }] }));
    const a = archive({});
    const env = { READER_FIXTURES: "1", REMOVAL_HASH_SECRET: "an-e2e-key" };
    const res = await handleBlockRequest(req("?bbl=1010160036"), deps({ env, fetch: a.fetch, fixtureRoot: root }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { lots: { t: string }[] }).lots[0].t).toBe(photoToken("1010160036", "an-e2e-key"));
    expect(a.calls).toEqual([]);
    expect((await handleBlockRequest(req("?bbl=1010170001&t=" + photoToken("1010170001", "an-e2e-key")), deps({ env, fixtureRoot: root }))).status).toBe(404);
    expect((await handleBlockRequest(req("?bbl=1010160036"), deps({ env: { ...env, VERCEL_ENV: "production" }, fixtureRoot: root }))).status).toBe(503);
  });

  it("has a committed fixture for the Hotel Astor's block, with the hotel's own lot", () => {
    const text = readFileSync(path.join(process.cwd(), "tests", "fixtures", "blocks", "1-01016.json"), "utf8");
    const listing = readListing(text, 1, 1016);
    expect(listing?.lots.length).toBeGreaterThan(1);
    expect(listing?.lots.find((l) => l.lot === 36)?.title).toBe("1515 Broadway");
    for (const l of listing?.lots ?? []) expect(readFileSync(path.join(process.cwd(), "tests", "fixtures", "thumbs", `${l.io}.png`)).subarray(1, 4).toString()).toBe("PNG");
  });
});
