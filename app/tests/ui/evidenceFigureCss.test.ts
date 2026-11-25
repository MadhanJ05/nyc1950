// Phone layout of the Line_Crop (Req 10.10): about 52 px high in a sideways-scrolling frame. jsdom has no layout, so
// this checks the stylesheet rules that produce it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "..", "..", "src", "components", "EvidenceFigure", "EvidenceFigure.module.css"), "utf8");
const phone = css.slice(css.indexOf("@media (max-width: 599.98px)"));

describe("Evidence_Figure on phones", () => {
  it("scrolls sideways, snaps to the left edge, fades at the right edge and shows the crop 52 px high", () => {
    expect(phone).toContain("overflow-x: auto");
    expect(phone).toContain("scroll-snap-type: x mandatory");
    expect(phone).toContain("scroll-snap-align: start");
    expect(phone).toMatch(/mask-image: linear-gradient\(to right, .*transparent\)/);
    expect(phone).toMatch(/height: 52px/);
  });

  it("keeps the focus ring inside the frame, and the desktop rules outside the media query", () => {
    expect(phone).toMatch(/\.open:focus-visible\s*{\s*outline-offset: -4px/);
    expect(css.slice(0, css.indexOf("@media (max-width: 599.98px)"))).toContain("aspect-ratio: 40 / 3");
  });
});
