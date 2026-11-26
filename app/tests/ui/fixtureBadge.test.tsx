// @vitest-environment jsdom
// The "Fixture data" badge (experience task 3.3): shown by the Shell exactly when the server sees Fixture_Mode.
// `serverFixtureMode` (the request-time environment read) is replaced; everything else is the real Shell.
// Validates: Requirements 24.7.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FixtureBadge } from "../../src/components/FixtureBadge/FixtureBadge";
import { Shell } from "../../src/components/Shell/Shell";
import type { FixtureMode } from "../../src/lib/fixtures/mode";

const hoisted = vi.hoisted(() => ({ mode: "off" as FixtureMode }));
vi.mock("@/lib/fixtures/serverMode", async (original) => ({
  ...(await original<typeof import("../../src/lib/fixtures/serverMode")>()),
  serverFixtureMode: async () => hoisted.mode,
}));

afterEach(cleanup);

async function renderShell(mode: FixtureMode, surface: "room" | "paper" = "room") {
  hoisted.mode = mode;
  render(await Shell({ surface, children: <h1>Page</h1> }));
}

describe("FixtureBadge", () => {
  it("says Fixture data in a status region", () => {
    render(<FixtureBadge />);
    const badge = screen.getByRole("status");
    expect(badge.textContent).toContain("Fixture data");
  });
});

describe("Shell and the badge", () => {
  it.each(["room", "paper"] as const)("shows the badge when Fixture_Mode is on (%s surface)", async (surface) => {
    await renderShell("on", surface);
    expect(screen.getByText("Fixture data")).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
  });

  it("puts the badge before the header, so it is on every screen the Shell frames", async () => {
    await renderShell("on");
    const badge = screen.getByText("Fixture data");
    const header = screen.getByRole("banner");
    expect(badge.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows no badge when Fixture_Mode is off", async () => {
    await renderShell("off");
    expect(screen.queryByText("Fixture data")).toBeNull();
    expect(screen.getByRole("main")).toBeTruthy();
  });

  it("shows no badge when Fixture_Mode is refused (nothing is served from fixtures)", async () => {
    await renderShell("refused");
    expect(screen.queryByText("Fixture data")).toBeNull();
  });
});

describe("Shell with modeAt=build (Home and How it works stay static)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("decides from the environment it is built in, not from the request-time read", async () => {
    hoisted.mode = "off"; // the request-time read would say off
    vi.stubEnv("READER_FIXTURES", "1");
    vi.stubEnv("VERCEL_ENV", "development");
    render(await Shell({ surface: "room", modeAt: "build", children: <h1>Page</h1> }));
    expect(screen.getByText("Fixture data")).toBeTruthy();
    cleanup();
    vi.stubEnv("READER_FIXTURES", "");
    render(await Shell({ surface: "room", modeAt: "build", children: <h1>Page</h1> }));
    expect(screen.queryByText("Fixture data")).toBeNull();
  });

  it("is what How it works asks for, and Map_Home's (map) layout decides the badge at build time too", () => {
    const app = (...p: string[]) =>
      readFileSync(join(__dirname, "..", "..", "src", "app", ...p), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(app("how-it-works", "page.tsx")).toContain('modeAt="build"');
    // Map_Home (nyc-map Req 15.5) has no Shell: MapShell shows the badge from the build-time read, with no connection().
    expect(app("(map)", "layout.tsx")).toContain('fixtures={buildTimeFixtureMode() === "on"}');
    expect(app("(map)", "layout.tsx") + app("(map)", "page.tsx")).not.toMatch(/serverFixtureMode|connection\(/);
  });
});

describe("FixtureBadge styles", () => {
  it("use design tokens only", () => {
    const css = readFileSync(join(__dirname, "..", "..", "src", "components", "FixtureBadge", "FixtureBadge.module.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).toContain("var(--surface-");
  });
});
