// Lot_Route example tests (nyc-map task 2.15; Req 20.1, 34.3).
//
// Two layers: `handleLotRequest` bound to the committed files (`data/ref/lot_index.json`, `data/ref/aliases.json`)
// through the real loaders, and the route's `GET` export, which reads the copies under `<cwd>/data/` (vitest runs
// from `app/`). The 503 path uses a loader that rejects. The global fetch is spied on in every test and must never
// be called: the Lot_Route makes no network request and no model call.
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { GET } from "@/app/api/lot/route";
import { createLotIndexLoader, LotIndexUnavailableError } from "@/lib/lot/loadLotIndex";
import {
  handleLotRequest,
  LOT_CACHE_HEADERS,
  LOT_HOUSE_MAX,
  LOT_STREET_MAX,
  type LotRouteDeps,
} from "@/lib/lot/lotRoute";
import { createAliasLoader } from "@/lib/reader/aliases";

const REF = path.join(__dirname, "..", "..", "..", "data", "ref");
const committed: LotRouteDeps = {
  lotIndex: createLotIndexLoader({ path: path.join(REF, "lot_index.json") }),
  aliases: createAliasLoader({ path: path.join(REF, "aliases.json") }),
};

const req = (params: Record<string, string>) =>
  new Request(`http://localhost/api/lot?${new URLSearchParams(params).toString()}`);

let globalFetch: MockInstance<typeof fetch>;
beforeEach(() => {
  globalFetch = vi.spyOn(globalThis, "fetch");
});
afterEach(() => {
  expect(globalFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function expectCached(res: Response) {
  expect(res.headers.get("Cache-Control")).toBe("public, max-age=86400, s-maxage=86400");
  expect(res.headers.get("Cache-Control")).toContain("s-maxage=86400");
  expect(res.headers.get("CDN-Cache-Control")).toBe("public, max-age=86400");
  expect(LOT_CACHE_HEADERS["Cache-Control"]).toContain("s-maxage");
}

const routes: [string, (r: Request) => Promise<Response>][] = [
  ["handleLotRequest with the committed files", (r) => handleLotRequest(r, committed)],
  ["GET export of app/api/lot/route.ts", (r) => GET(r)],
];

describe.each(routes)("Lot_Route: %s", (_name, call) => {
  it("74 E 7th St → 200 { year: 1897, approximate, conflict, bbl }, cached a day", async () => {
    const res = await call(req({ house: "74", street: "E 7th St" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.year).toBe(1897);
    expect(typeof body.approximate).toBe("boolean");
    expect(typeof body.conflict).toBe("boolean");
    // Exactly the four fields: no centroid, no person value (Req 30.6). The BBL is the lot's public tax number, for its
    // Lot_Photo (nyc-map Req 62.4, 30 Nov 2026).
    expect(Object.keys(body).sort()).toEqual(["approximate", "bbl", "conflict", "year"]);
    expect(body.bbl).toBe("1004480021");
    for (const k of ["lat", "lon", "name", "person", "people"]) expect(body).not.toHaveProperty(k);
    expectCached(res);
  });

  it("331 E 6th St → 200 { year: 2012, approximate: false }", async () => {
    const res = await call(req({ house: "331", street: "E 6th St" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ year: 2012, approximate: false, conflict: expect.any(Boolean), bbl: "1004480040" });
  });

  it('an address with no lot (200 W 63rd St) → 200 { "lot": null }, cached a day', async () => {
    const res = await call(req({ house: "200", street: "W 63rd St" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"lot":null}');
    expectCached(res);
  });

  it.each([
    ["house absent", { street: "E 7th St" }],
    ["street absent", { house: "74" }],
    ["both absent", {}],
    ["house blank", { house: "  ", street: "E 7th St" }],
    ["street empty", { house: "74", street: "" }],
    ["house overlong", { house: "7".repeat(LOT_HOUSE_MAX + 1), street: "E 7th St" }],
    ["street overlong", { house: "74", street: "E".repeat(LOT_STREET_MAX + 1) }],
  ])("400 bad_request, no-store: %s", async (_label, params) => {
    const res = await call(req(params as Record<string, string>));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_request" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("CDN-Cache-Control")).toBeNull();
  });

  it("accepts parameters exactly at the length limits", async () => {
    const res = await call(req({ house: "7".repeat(LOT_HOUSE_MAX), street: "E".repeat(LOT_STREET_MAX) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lot: null });
  });
});

describe("Lot_Route: 503 when a data file cannot be loaded", () => {
  it.each([
    ["Lot_Index", { lotIndex: () => Promise.reject(new LotIndexUnavailableError("gone")), aliases: committed.aliases }],
    ["Alias_Table", { lotIndex: committed.lotIndex, aliases: () => Promise.reject(new Error("gone")) }],
    [
      "missing Lot_Index file",
      { lotIndex: createLotIndexLoader({ path: path.join(REF, "no_such_lot_index.json") }), aliases: committed.aliases },
    ],
  ])("%s → 503 unavailable, no-store, logs only lot_error", async (_label, deps) => {
    const log = vi.fn<(line: string) => void>();
    const res = await handleLotRequest(req({ house: "74", street: "E 7th St" }), { ...deps, log });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe('{"event":"lot_error"}');
  });

  it("checks the parameters before loading any data", async () => {
    const lotIndex = vi.fn(() => Promise.reject(new Error("must not load")));
    const res = await handleLotRequest(req({ house: "74" }), { lotIndex, aliases: committed.aliases });
    expect(res.status).toBe(400);
    expect(lotIndex).not.toHaveBeenCalled();
  });
});
