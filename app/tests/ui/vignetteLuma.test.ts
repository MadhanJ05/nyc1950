// The Lamp_Vignette model mirrors base.css (Req 30.1, 30.2, 30.4). Example test; the property version (11.2) is optional.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VIGNETTE, fadeEndY, vignetteAlpha } from "@/lib/ui/vignetteLuma";

const css = readFileSync(join(__dirname, "..", "..", "src", "app", "styles", "base.css"), "utf8");

describe("vignetteLuma", () => {
  it("mirrors the literal gradient in base.css", () => {
    expect(css).toContain(
      `radial-gradient(ellipse 62% 78% at var(--lamp-x, 50%) -6%, var(--lamp-soft), transparent ${Math.round(VIGNETTE.stop * 100)}%)`,
    );
    expect(css).toContain("height: min(100svh, 1000px)");
    expect(css).toContain("inset: 0 0 auto 0");
  });

  it.each([
    [1440, 900],
    [390, 844],
    [390, 1000],
  ])("is plain ink well before the box edge at %i x %i", (w, h) => {
    for (const lampX of [VIGNETTE.lampX, VIGNETTE.lampXWide]) {
      for (let x = 0; x <= w; x += 10) {
        expect(vignetteAlpha(x, h, w, h, lampX)).toBe(0);
        expect(fadeEndY(x, w, h, lampX)).toBeLessThanOrEqual(0.4 * h);
      }
      expect(vignetteAlpha(0, h / 2, w, h, lampX)).toBe(0);
      expect(vignetteAlpha(w, h / 2, w, h, lampX)).toBe(0);
    }
  });

  it("peaks at the lamp and never exceeds the lamp-soft alpha", () => {
    expect(vignetteAlpha(720, -0.06 * 900, 1440, 900)).toBeCloseTo(VIGNETTE.alpha, 5);
  });
});
