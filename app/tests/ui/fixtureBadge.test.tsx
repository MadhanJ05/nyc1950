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
vi.mock("@/lib/fixtures/serverMode", () => ({ serverFixtureMode: async () => hoisted.mode }));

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

describe("FixtureBadge styles", () => {
  it("use design tokens only", () => {
    const css = readFileSync(join(__dirname, "..", "..", "src", "components", "FixtureBadge", "FixtureBadge.module.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).toContain("var(--surface-");
  });
});
