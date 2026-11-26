// CSS and markup contract of the Home_Print (Req 32.9 to 32.12, 32.15). Example tests on the sources.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { HomePrint, PRINT_ALT, PRINT_CAPTION } from "@/components/HomePrint/HomePrint";

const read = (...p: string[]) => readFileSync(join(__dirname, "..", "..", "src", ...p), "utf8");
const printCss = read("components", "HomePrint", "HomePrint.module.css");

describe("HomePrint", () => {
  const html = renderToStaticMarkup(createElement(HomePrint));

  it("is a <picture> with AVIF and WebP sources for 1100 px and up and an img with no src or srcset", () => {
    expect(html).toContain('<source media="(min-width: 1100px)" type="image/avif" srcSet="/home/print.avif"');
    expect(html).toContain('<source media="(min-width: 1100px)" type="image/webp" srcSet="/home/print.webp"');
    const img = html.match(/<img[^>]*>/)![0];
    expect(img).not.toMatch(/\ssrc=|\ssrcSet=/i);
    expect(img).toMatch(/width="720"/);
    expect(img).toMatch(/height="\d+"/);
    expect(img).toContain(`alt="${PRINT_ALT}"`);
  });

  it("carries no person name and no race text", () => {
    for (const text of [PRINT_ALT, PRINT_CAPTION]) {
      expect(text).not.toMatch(/\b(race|white|negro|black|colou?red|asian|indian)\b/i);
      expect(text).not.toMatch(/Peostak|Fukman|Sylvia/);
    }
    expect(PRINT_ALT).toMatch(/31-533/);
    expect(PRINT_ALT).toMatch(/sheet 7/);
    expect(PRINT_ALT).toMatch(/April 27/);
  });

  it("develops once in 600 ms with the design easing and shows its final state under reduced motion", () => {
    expect(printCss).toMatch(/animation:\s*printDevelop 600ms var\(--ease\) forwards/);
    expect(printCss).toMatch(/@keyframes printDevelop[\s\S]*opacity: 0;[\s\S]*blur\(6px\)[\s\S]*opacity: 1;[\s\S]*blur\(0\)/);
    expect(printCss).toMatch(/prefers-reduced-motion: reduce\)\s*{\s*\.print\s*{\s*animation: none;/);
  });

  // Its placement on the old Home (hidden below 1100 px, bleeding off the right edge, fading with the hero collapse)
  // left with that page: Map_Home shows no Home_Print (nyc-map Req 15.6, task 5.8); task 8.9 deletes the component.
});
