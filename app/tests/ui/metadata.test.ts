// Test that metadata.title and metadata.description are exactly as specified in Requirement 66.1 and 66.2.
import { describe, test, expect, vi } from "vitest";

// Mock next/font/google since it doesn't exist under vitest
vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({
    variable: "--font-data",
    className: "font-data",
    style: { fontFamily: "IBM Plex Mono" },
  }),
  Inter_Tight: () => ({
    variable: "--font-text",
    className: "font-text",
    style: { fontFamily: "Inter Tight" },
  }),
  Instrument_Serif: () => ({
    variable: "--font-display",
    className: "font-display",
    style: { fontFamily: "Instrument Serif" },
  }),
}));

describe("Site metadata (Req 66.1, 66.2)", () => {
  test("metadata.title default and template are exactly as specified", async () => {
    const layout = await import("@/app/layout");
    expect(layout.metadata.title).toEqual({
      default: "1950 New York",
      template: "%s · 1950 New York",
    });
  });

  test("metadata.description is exactly as specified", async () => {
    const layout = await import("@/app/layout");
    expect(layout.metadata.description).toBe(
      "New York City in 1950: every street under its 1950 name, the 1951 aerial survey, 1939–41 photographs of its buildings, its lost landmarks and, in Manhattan, the 1950 census."
    );
  });
});
