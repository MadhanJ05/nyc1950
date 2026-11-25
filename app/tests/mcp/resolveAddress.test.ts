// census-mcp task 2.1: resolve_address. Offline or cache-only; the geocoder is never really reached.
import { describe, expect, it } from "vitest";
import { DATA_DIR, FIXTURE_PAGES_DIR, PAGE_CACHE_DIR } from "../../mcp/paths";
import { resolveAddress, type McpDeps } from "../../mcp/tools";

function makeDeps(urls: string[]): McpDeps {
  return {
    pageIndex: () => Promise.reject(new Error("unused")),
    suppressions: () => Promise.reject(new Error("unused")),
    cache: {} as McpDeps["cache"],
    fetch: async (url) => {
      urls.push(url);
      throw new Error("no network in this test");
    },
    now: () => 0,
    fixtureMode: false,
    dirs: { pageCache: PAGE_CACHE_DIR, fixturePages: FIXTURE_PAGES_DIR, data: DATA_DIR },
  };
}

const parse = (r: Awaited<ReturnType<typeof resolveAddress>>) => JSON.parse(r.content[0].text) as { status: string; candidates: unknown[] };

describe("resolve_address", () => {
  it("returns the Resolver_Response as JSON for a cached address without any request", async () => {
    const urls: string[] = [];
    const r = await resolveAddress(makeDeps(urls), { address: "1 Arden St", city: "manhattan", offline: true });
    expect("isError" in r).toBe(false);
    const body = parse(r);
    expect(body.status).not.toBe("geocoder_unavailable");
    expect(body.candidates.length).toBeGreaterThan(0);
    expect(urls).toEqual([]);
  });

  it("offline with no cached geocode gives the geocoder_unavailable response and makes no request", async () => {
    const urls: string[] = [];
    const r = await resolveAddress(makeDeps(urls), { address: "99999 Nowhere Pl", city: "manhattan", offline: true });
    expect(parse(r).status).toBe("geocoder_unavailable");
    expect(urls).toEqual([]);
  });

  it("online, a cache miss calls only the Census geocoder", async () => {
    const urls: string[] = [];
    const r = await resolveAddress(makeDeps(urls), { address: "99998 Nowhere Pl", city: "manhattan" });
    expect(parse(r).status).toBe("geocoder_unavailable");
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(new URL(u).hostname).toBe("geocoding.geo.census.gov");
  });

  it("rejects an unknown field before doing anything", async () => {
    const urls: string[] = [];
    const r = await resolveAddress(makeDeps(urls), { address: "1 Arden St", bogus: 1 });
    expect("isError" in r && r.isError).toBe(true);
    expect(urls).toEqual([]);
  });
});
