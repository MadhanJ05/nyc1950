// Truth table of the Fixture_Mode switch (experience task 3.3).
// Validates: Requirements 24.1, 24.2.
import { describe, expect, it } from "vitest";
import { fixtureMode, fixtureWorld } from "../../src/lib/fixtures/mode";

describe("fixtureMode", () => {
  const cases: [Record<string, string | undefined>, "off" | "on" | "refused"][] = [
    [{}, "off"],
    [{ READER_FIXTURES: "0" }, "off"],
    [{ READER_FIXTURES: "true" }, "off"],
    [{ READER_FIXTURES: " 1" }, "off"],
    [{ READER_FIXTURES: "" }, "off"],
    [{ VERCEL_ENV: "production" }, "off"],
    [{ READER_FIXTURES: "1" }, "on"],
    [{ READER_FIXTURES: "1", VERCEL_ENV: "preview" }, "on"],
    [{ READER_FIXTURES: "1", VERCEL_ENV: "development" }, "on"],
    [{ READER_FIXTURES: "1", NODE_ENV: "production" }, "on"],
    [{ READER_FIXTURES: "1", VERCEL_ENV: "production" }, "refused"],
    [{ READER_FIXTURES: "1", VERCEL_ENV: "Production" }, "on"],
  ];
  it.each(cases)("%j -> %s", (env, expected) => {
    expect(fixtureMode(env)).toBe(expected);
  });
});

describe("fixtureWorld", () => {
  it("is main unless the variable names calibrated or withheld", () => {
    expect(fixtureWorld({})).toBe("main");
    expect(fixtureWorld({ READER_FIXTURE_WORLD: "main" })).toBe("main");
    expect(fixtureWorld({ READER_FIXTURE_WORLD: "calibrated" })).toBe("calibrated");
    expect(fixtureWorld({ READER_FIXTURE_WORLD: "withheld" })).toBe("withheld");
    expect(fixtureWorld({ READER_FIXTURE_WORLD: "other" })).toBe("main");
  });
});
