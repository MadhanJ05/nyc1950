// census-mcp Fixture_Mode seeding (amendment B): offline, no model, no network.
import { describe, expect, it } from "vitest";
import { buildDeps } from "../../mcp/server";

const PAGE = { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" };

describe("buildDeps in Fixture_Mode", () => {
  it("seeds the fixture reading, header and detected geometry of ED 31-533 sheet 7", async () => {
    const deps = await buildDeps({ READER_FIXTURES: "1" });
    expect(deps.fixtureMode).toBe(true);
    expect((await deps.cache.getReading(PAGE))?.persons.length).toBeGreaterThan(5);
    expect(await deps.cache.getHeader(PAGE)).not.toBeNull();
    expect((await deps.cache.getGeometry(PAGE))?.source).toBe("detected");
  });

  it("has no network: its fetch rejects", async () => {
    const deps = await buildDeps({ READER_FIXTURES: "1" });
    await expect(deps.fetch("https://example.invalid/", { signal: new AbortController().signal })).rejects.toThrow();
  });

  it("is refused in production", async () => {
    await expect(buildDeps({ READER_FIXTURES: "1", VERCEL_ENV: "production" })).rejects.toThrow(/refused/);
  });

  it("outside Fixture_Mode seeds nothing", async () => {
    const deps = await buildDeps({});
    expect(deps.fixtureMode).toBe(false);
    expect(await deps.cache.getReading(PAGE)).toBeNull();
  });
});
