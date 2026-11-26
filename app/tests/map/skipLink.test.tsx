// @vitest-environment jsdom
// The skip link (nyc-map task 16.1; Requirement 27.4).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SkipLink } from "@/components/map/SkipLink";

afterEach(cleanup);

describe("SkipLink", () => {
  it("moves focus to the Panel heading, and is a plain link to #main", () => {
    const host = document.createElement("div");
    host.innerHTML = '<main id="main"><h1>Ten people lived at 74 East 7th Street.</h1></main>';
    document.body.append(host);
    render(<SkipLink />);
    const link = screen.getByRole("link", { name: "Skip to the panel" });
    expect(link.getAttribute("href")).toBe("#main");
    fireEvent.click(link);
    expect(document.activeElement?.tagName).toBe("H1");
    host.remove();
  });
});
