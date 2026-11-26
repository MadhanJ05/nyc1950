// nyc-map Req 39.5: Map_Data and Map_Glyphs are served immutable from our own origin (task 6.1, design 15.5).
// Matches request paths with Next's own path matcher, so the `source` patterns are checked as Next reads them.
import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import cfg from "../../next.config";

const IMMUTABLE = "public, max-age=31536000, immutable";

async function cacheControlFor(path: string): Promise<string[]> {
  const rules = (await cfg.headers!()) ?? [];
  return rules
    .filter((r) => getPathMatch(r.source)(path) !== false)
    .flatMap((r) => r.headers.filter((h) => h.key === "Cache-Control").map((h) => h.value));
}

describe("Map_Data and Map_Glyphs caching headers", () => {
  it("marks hashed Map_Data files immutable", async () => {
    for (const p of ["/map-data/streets.0123abcd.json", "/map-data/landmarks_fixture.deadbeef.json"]) {
      expect(await cacheControlFor(p), p).toEqual([IMMUTABLE]);
    }
  });

  it("marks hashed glyph ranges immutable", async () => {
    expect(await cacheControlFor("/map-glyphs/plex-mono-500.3fa2c1d0/0-255.pbf")).toEqual([IMMUTABLE]);
  });

  it("gives no immutable header to unhashed or malformed names", async () => {
    // Next matches `source` case-insensitively, so letter case is not tested here.
    for (const p of [
      "/map-data/streets.json",
      "/map-data/streets.0123abc.json",
      "/map-data/streets.0123abcd.json.part",
      "/map-glyphs/plex-mono-500/0-255.pbf",
      "/map-glyphs/plex-mono-500.3fa2c1d0/256-511.pbf",
    ]) {
      expect(await cacheControlFor(p), p).toEqual([]);
    }
  });
});
