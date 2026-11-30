// nyc-map Req 61.9: the search bar of a Map_Record and the Map_Exhibition sends the typed text to Map_Home as `?q=`.
import { describe, expect, it } from "vitest";
import { homeSearchHref } from "@/components/map/ShellSearch";

describe("ShellSearch (Req 61.9)", () => {
  it("builds the Map_Home URL with the trimmed, encoded text", () => {
    expect(homeSearchHref("  105 E 24th St ")).toBe("/?q=105%20E%2024th%20St");
    expect(homeSearchHref("74 E 7th St, Manhattan")).toBe("/?q=74%20E%207th%20St%2C%20Manhattan");
    expect(new URLSearchParams(homeSearchHref("1 Main St & Co").slice(2)).get("q")).toBe("1 Main St & Co");
  });
});
