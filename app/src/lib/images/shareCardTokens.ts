// The palette of the Share_Card. Satori takes no CSS variables, so the token values of `src/app/styles/tokens.css` are
// copied here, in a plain `.ts` module (the colour-literal guard scans stylesheets and components). A test compares
// every value with tokens.css, so a copy cannot drift. Shadows and the rule use a token colour with an alpha, never a
// colour of their own.
export const CARD_COLORS = {
  ink: "#0E0D0B",
  paper: "#F3EDE1",
  paper2: "#E9E1D2",
  sepia: "#2E241B",
  smoke: "#8C8478",
  lamp: "#E8B45A",
  lampSoft: "rgba(232,180,90,.14)",
  /** `--paper` at 22%: a hairline on the ink surface. */
  rule: "rgba(243,237,225,.22)",
  /** `--ink` at 0%: the transparent end of the lamp vignette. */
  inkClear: "rgba(14,13,11,0)",
  /** `--ink` at 60% and 45%: the soft, low shadow of the mounted print. */
  shadow: "0 28px 56px rgba(14,13,11,.6), 0 4px 10px rgba(14,13,11,.45)",
} as const;
